// db/cosmetics.js
// What players have equipped, and everything needed to show them at a table.
const { resolveCosmetics } = require("../models/cosmetics");
const { completionFor, progressFor } = require("./stats");
const { badgesFor } = require("./weekly");

// Per user: { level, progress, badges, cosmetics }. cosmetics only holds items
// that are still unlocked (anything else falls back to the default).
async function profilesFor(pool, userIds) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return {};
  const [progress, badges, saved, completion] = await Promise.all([
    progressFor(pool, ids),
    badgesFor(pool, ids),
    pool.query("SELECT user_id, card_back, felt, frame FROM user_cosmetic WHERE user_id = ANY($1)", [ids]),
    completionFor(pool, ids),
  ]);
  const savedBy = Object.fromEntries(
    saved.rows.map((r) => [r.user_id, { cardBack: r.card_back, felt: r.felt, frame: r.frame }])
  );
  return Object.fromEntries(
    ids.map((id) => {
      const ctx = { level: progress[id].level, bestWeekly: badges[id].best };
      return [
        id,
        {
          level: progress[id].level,
          progress: progress[id],
          badges: badges[id],
          cosmetics: resolveCosmetics(savedBy[id], ctx),
          completion: completion[id],
          ctx,
        },
      ];
    })
  );
}

// Save a validated change ({ cardBack?, felt?, frame? }).
async function saveCosmetics(pool, userId, change) {
  await pool.query(
    `INSERT INTO user_cosmetic (user_id, card_back, felt, frame) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET
       card_back = coalesce($2, user_cosmetic.card_back),
       felt      = coalesce($3, user_cosmetic.felt),
       frame     = coalesce($4, user_cosmetic.frame),
       updated_at = now()`,
    [userId, change.cardBack || null, change.felt || null, change.frame || null]
  );
}

module.exports = { profilesFor, saveCosmetics };
