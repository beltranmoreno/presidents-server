// db/weekly.js
// Weekly awards: once a week (Monday 00:00 UTC to the next) is over, its top 3
// players by XP get a medal. Settling is idempotent; the server runs it on start
// and every hour.

// Award every finished week that hasn't been settled yet. Returns the weeks settled.
async function settleWeeks(pool) {
  const { rows } = await pool.query(
    `WITH weeks AS (
       SELECT DISTINCT date_trunc('week', created_at) AS week_start
         FROM round_result
        WHERE created_at < date_trunc('week', now())
       EXCEPT SELECT week_start FROM weekly_settled
     ), totals AS (
       SELECT w.week_start, r.user_id, sum(r.xp)::int AS xp
         FROM weeks w
         JOIN round_result r ON r.created_at >= w.week_start AND r.created_at < w.week_start + interval '7 days'
         JOIN "user" u ON u.id = r.user_id
        WHERE u."isAnonymous" IS NOT TRUE AND u.username IS NOT NULL
        GROUP BY w.week_start, r.user_id
       HAVING sum(r.xp) > 0
     ), ranked AS (
       SELECT *, rank() OVER (PARTITION BY week_start ORDER BY xp DESC)::int AS rank FROM totals
     ), awarded AS (
       INSERT INTO weekly_award (week_start, user_id, rank, xp)
       SELECT week_start, user_id, rank, xp FROM ranked WHERE rank <= 3
       ON CONFLICT DO NOTHING
     )
     INSERT INTO weekly_settled (week_start) SELECT week_start FROM weeks
     ON CONFLICT DO NOTHING
     RETURNING week_start`
  );
  return rows.map((r) => r.week_start);
}

const emptyBadges = () => ({ gold: 0, silver: 0, bronze: 0, best: null, lastWeekRank: null });

// Medals per user: { gold, silver, bronze, best (best rank ever), lastWeekRank }.
async function badgesFor(pool, userIds) {
  const ids = [...new Set(userIds)].filter(Boolean);
  const out = Object.fromEntries(ids.map((id) => [id, emptyBadges()]));
  if (!ids.length) return out;
  const { rows } = await pool.query(
    `SELECT user_id, rank, week_start = date_trunc('week', now()) - interval '7 days' AS last_week
       FROM weekly_award WHERE user_id = ANY($1)`,
    [ids]
  );
  for (const r of rows) {
    const b = out[r.user_id];
    if (r.rank === 1) b.gold++;
    else if (r.rank === 2) b.silver++;
    else b.bronze++;
    b.best = b.best == null ? r.rank : Math.min(b.best, r.rank);
    if (r.last_week) b.lastWeekRank = r.rank;
  }
  return out;
}

// Last week's podium: [{ rank, id, username, xp }].
async function lastWeekWinners(pool) {
  const { rows } = await pool.query(
    `SELECT a.rank, a.user_id AS id, a.xp, coalesce(u."displayUsername", u.username) AS username
       FROM weekly_award a JOIN "user" u ON u.id = a.user_id
      WHERE a.week_start = date_trunc('week', now()) - interval '7 days'
      ORDER BY a.rank, username`
  );
  return rows;
}

module.exports = { settleWeeks, badgesFor, lastWeekWinners, emptyBadges };
