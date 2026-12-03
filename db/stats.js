// db/stats.js
// Writing finished rounds and reading them back as per-player stats.
const { TITLE_POINTS } = require("../models/rules");

// Save one finished round. The game row is created the first time a round of
// that game finishes, and its id kept on the game.
async function recordRound(pool, game) {
  if (!game.finishedPlayers.length) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (!game.dbId) {
      const { rows } = await client.query(
        "INSERT INTO game_record (code, num_players, options) VALUES ($1, $2, $3) RETURNING id",
        [game.code, game.players.length, JSON.stringify(game.options)]
      );
      game.dbId = rows[0].id;
    }
    for (const f of game.finishedPlayers) {
      const p = game.getPlayer(f.id);
      await client.query(
        `INSERT INTO round_result
           (game_id, round, user_id, player_name, is_bot, bot_level, position, title, points)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          game.dbId,
          game.round,
          (p && p.userId) || null,
          f.name,
          !!(p && p.isBot),
          p && p.isBot ? p.difficulty : null,
          f.position,
          f.title,
          TITLE_POINTS[f.title] || 0,
        ]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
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
  };
}

// A guest who creates (or signs in to) a real account keeps their history.
async function moveStats(pool, fromUserId, toUserId) {
  await pool.query("UPDATE round_result SET user_id = $2 WHERE user_id = $1", [fromUserId, toUserId]);
}

module.exports = { recordRound, statsFor, moveStats };
