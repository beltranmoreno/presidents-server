// db/stats.js
// Writing finished rounds and reading them back as per-player stats.
const { TITLE_POINTS } = require("../models/rules");
const { roundXp, levelInfo } = require("../models/xp");

// Save one finished round with the XP each player earned. The game row is created
// the first time a round of that game finishes, and its id kept on the game.
// Returns one award per player with an account:
//   { playerId, userId, xp, breakdown, before: levelInfo, after: levelInfo }
async function recordRound(pool, game) {
  if (!game.finishedPlayers.length) return [];
  const seats = game.finishedPlayers.map((f) => ({ f, p: game.getPlayer(f.id) }));
  const userIds = [...new Set(seats.map((s) => s.p && s.p.userId).filter(Boolean))];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (!game.dbId) {
      const { rows } = await client.query(
        "INSERT INTO game_record (code, num_players, options, match_type) VALUES ($1, $2, $3, $4) RETURNING id",
        [game.code, game.players.length, JSON.stringify(game.options), game.options.matchType || "endless"]
      );
      game.dbId = rows[0].id;
    }

    // Per account still in the database: XP so far, whether they've played today,
    // and their latest titles (for the President streak).
    const history = {};
    if (userIds.length) {
      const { rows } = await client.query(
        `SELECT u.id,
                (SELECT coalesce(sum(xp), 0)::int FROM round_result WHERE user_id = u.id) AS xp,
                EXISTS (SELECT 1 FROM round_result
                         WHERE user_id = u.id AND created_at >= date_trunc('day', now())) AS played_today,
                ARRAY(SELECT title FROM round_result
                       WHERE user_id = u.id ORDER BY created_at DESC LIMIT 10) AS recent
           FROM "user" u WHERE u.id = ANY($1)`,
        [userIds]
      );
      for (const r of rows) history[r.id] = r;
    }
    const withFriend = new Set();
    if (userIds.length > 1) {
      const { rows } = await client.query(
        `SELECT requester_id, addressee_id FROM friendship
          WHERE status = 'accepted' AND requester_id = ANY($1) AND addressee_id = ANY($1)`,
        [userIds]
      );
      for (const r of rows) withFriend.add(r.requester_id).add(r.addressee_id);
    }

    const match = game.matchResult; // set when this round decided a match
    const awards = [];
    for (const { f, p } of seats) {
      const userId = p && p.userId && history[p.userId] ? p.userId : null; // null if deleted meanwhile
      let earned = { xp: 0, breakdown: null };
      if (userId) {
        const h = history[userId];
        const leadingPresidents = h.recent.findIndex((t) => t !== "President");
        earned = roundXp({
          position: f.position,
          title: f.title,
          below: seats.filter((o) => o.f.position > f.position).map((o) => o.p),
          presidentStreak: f.position === 1 ? 1 + (leadingPresidents === -1 ? h.recent.length : leadingPresidents) : 0,
          firstOfDay: !h.played_today,
          withFriend: withFriend.has(userId),
          matchWonAfter: match && match.winnerId === f.id ? match.rounds : 0,
        });
        awards.push({
          playerId: f.id,
          userId,
          xp: earned.xp,
          breakdown: earned.breakdown,
          before: levelInfo(h.xp),
          after: levelInfo(h.xp + earned.xp),
        });
      }
      await client.query(
        `INSERT INTO round_result
           (game_id, round, user_id, player_name, is_bot, bot_level, position, title, points, xp, xp_detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          game.dbId,
          game.round,
          userId,
          f.name,
          !!(p && p.isBot),
          p && p.isBot ? p.difficulty : null,
          f.position,
          f.title,
          TITLE_POINTS[f.title] || 0,
          earned.xp,
          earned.breakdown && JSON.stringify(earned.breakdown),
        ]
      );
    }
    if (match) {
      const winner = game.getPlayer(match.winnerId);
      const winnerUser = winner && winner.userId && history[winner.userId] ? winner.userId : null;
      await client.query("UPDATE game_record SET winner_user_id = $2 WHERE id = $1", [game.dbId, winnerUser]);
    }
    await client.query("COMMIT");
    return awards;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Lifetime level info for each user id.
async function progressFor(pool, userIds) {
  const ids = [...new Set(userIds)].filter(Boolean);
  const out = Object.fromEntries(ids.map((id) => [id, levelInfo(0)]));
  if (!ids.length) return out;
  const { rows } = await pool.query(
    `SELECT user_id, coalesce(sum(xp), 0)::int AS xp FROM round_result WHERE user_id = ANY($1) GROUP BY user_id`,
    [ids]
  );
  for (const r of rows) out[r.user_id] = levelInfo(r.xp);
  return out;
}

const PERIOD_START = {
  all: null,
  week: "date_trunc('week', now())", // Monday, 00:00 UTC
};

/*
  XP leaderboard. Only real accounts with a username (no guests).
    period: "all" | "week"; onlyIds: limit to these users (friends board); me: always include.
  Returns { entries: [{ rank, id, username, xp, rounds, level }], me: entry | null }.
  "level" is always the lifetime level, also on the weekly board.
*/
async function leaderboard(pool, { period = "all", onlyIds = null, me = null, limit = 50 }) {
  const since = PERIOD_START[period] ?? null;
  const { rows } = await pool.query(
    `WITH totals AS (
       SELECT r.user_id, sum(r.xp)::int AS xp, count(*)::int AS rounds
         FROM round_result r
         JOIN "user" u ON u.id = r.user_id
        WHERE u."isAnonymous" IS NOT TRUE
          AND u.username IS NOT NULL
          ${since ? `AND r.created_at >= ${since}` : ""}
          AND ($1::text[] IS NULL OR r.user_id = ANY($1))
        GROUP BY r.user_id
       HAVING sum(r.xp) > 0
     ), ranked AS (
       SELECT *, rank() OVER (ORDER BY xp DESC)::int AS rank FROM totals
     )
     SELECT ranked.*, coalesce(u."displayUsername", u.username) AS username
       FROM ranked JOIN "user" u ON u.id = ranked.user_id
      WHERE ranked.rank <= $2 OR ranked.user_id = $3
      ORDER BY ranked.rank, username`,
    [onlyIds, limit, me]
  );
  const levels = await progressFor(pool, rows.map((r) => r.user_id));
  const entries = rows.map((r) => ({
    rank: r.rank,
    id: r.user_id,
    username: r.username,
    xp: r.xp,
    rounds: r.rounds,
    level: levels[r.user_id].level,
  }));
  return {
    entries: entries.filter((e) => e.rank <= limit),
    me: entries.find((e) => e.id === me) || null,
  };
}

const TITLES = ["President", "Vice President", "Neutral", "Vice Scum", "Scum"];

// Lifetime stats for each user id. Users with no rounds get zeroes.
async function statsFor(pool, userIds) {
  const ids = [...new Set(userIds)].filter(Boolean);
  const out = Object.fromEntries(ids.map((id) => [id, emptyStats()]));
  if (!ids.length) return out;

  const totals = await pool.query(
    `SELECT user_id,
            count(*)::int                 AS rounds,
            count(DISTINCT game_id)::int  AS games,
            coalesce(sum(points), 0)::int AS points,
            ${TITLES.map((t, i) => `count(*) FILTER (WHERE title = $${i + 2})::int AS t${i}`).join(",\n            ")}
       FROM round_result
      WHERE user_id = ANY($1)
      GROUP BY user_id`,
    [ids, ...TITLES]
  );
  for (const r of totals.rows) {
    const s = out[r.user_id];
    s.rounds = r.rounds;
    s.games = r.games;
    s.points = r.points;
    s.avgPoints = r.rounds ? Math.round((r.points / r.rounds) * 100) / 100 : 0;
    TITLES.forEach((t, i) => (s.titles[t] = r[`t${i}`]));
    s.presidentRate = r.rounds ? Math.round((s.titles.President / r.rounds) * 100) : 0;
  }

  // Last 10 rounds per user, newest first; the current streak comes from these.
  const recent = await pool.query(
    `SELECT user_id, title, position, created_at FROM (
       SELECT rr.*, row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS n
         FROM round_result rr WHERE user_id = ANY($1)
     ) x WHERE n <= 10 ORDER BY user_id, created_at DESC, id DESC`,
    [ids]
  );
  for (const r of recent.rows) {
    out[r.user_id].recent.push({ title: r.title, position: r.position, at: r.created_at });
  }
  const matches = await pool.query(
    `SELECT winner_user_id AS id, count(*)::int AS won FROM game_record
      WHERE winner_user_id = ANY($1) GROUP BY winner_user_id`,
    [ids]
  );
  for (const r of matches.rows) out[r.id].matchesWon = r.won;

  for (const s of Object.values(out)) {
    const first = s.recent[0];
    if (first) {
      let n = 0;
      while (n < s.recent.length && s.recent[n].title === first.title) n++;
      s.streak = { title: first.title, count: n };
    }
  }
  return out;
}

function emptyStats() {
  return {
    rounds: 0,
    games: 0,
    points: 0,
    avgPoints: 0,
    presidentRate: 0,
    titles: Object.fromEntries(TITLES.map((t) => [t, 0])),
    recent: [],
    streak: null,
    matchesWon: 0,
  };
}

// A guest who creates (or signs in to) a real account keeps their history.
async function moveStats(pool, fromUserId, toUserId) {
  await pool.query("UPDATE round_result SET user_id = $2 WHERE user_id = $1", [fromUserId, toUserId]);
  await pool.query("UPDATE game_record SET winner_user_id = $2 WHERE winner_user_id = $1", [fromUserId, toUserId]);
  // Keep what the guest had equipped, unless the account already chose something.
  await pool.query(
    `INSERT INTO user_cosmetic (user_id, card_back, felt, frame)
     SELECT $2, card_back, felt, frame FROM user_cosmetic WHERE user_id = $1
     ON CONFLICT (user_id) DO NOTHING`,
    [fromUserId, toUserId]
  );
}

module.exports = { recordRound, statsFor, progressFor, leaderboard, moveStats };
