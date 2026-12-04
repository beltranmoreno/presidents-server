// models/cosmetics.js
// Things players unlock by levelling up (and by finishing in a weekly top 3).
// The client mirrors this list (utils/cosmetics.js) with how each one looks.
//
// An item is unlocked by `level` (reach that level) or `weekly` (finish a week
// at that rank or better: 1 = champion, 3 = podium).
//   cardBack: shown to everyone, on your card-count badge at the table
//   frame:    shown to everyone, around your avatar
//   felt:     the table colour you see
//   emote:    quick reactions you can send at the table

const COSMETICS = Object.freeze({
  cardBack: [
    { id: "classic", level: 1 },
    { id: "crimson", level: 3 },
    { id: "emerald", level: 6 },
    { id: "royal", level: 12 },
    { id: "obsidian", level: 25 },
    { id: "champion", weekly: 1 },
  ],
  felt: [
    { id: "green", level: 1 },
    { id: "navy", level: 4 },
    { id: "crimson", level: 8 },
    { id: "purple", level: 15 },
    { id: "midnight", level: 30 },
    { id: "gold", weekly: 3 },
  ],
  frame: [
    { id: "none", level: 1 },
    { id: "bronze", level: 5 },
    { id: "silver", level: 10 },
    { id: "gold", level: 20 },
    { id: "royal", level: 40 },
    { id: "podium", weekly: 3 },
    { id: "champion", weekly: 1 },
  ],
  // Drawn as icons by the client.
  emote: [
    { id: "thumbs", level: 1 },
    { id: "laugh", level: 1 },
    { id: "heart", level: 2 },
    { id: "meh", level: 3 },
    { id: "fire", level: 5 },
    { id: "frown", level: 7 },
    { id: "crown", level: 10 },
    { id: "broom", level: 12 },
    { id: "party", level: 15 },
    { id: "handshake", level: 20 },
  ],
});

const DEFAULT_COSMETICS = Object.freeze({ cardBack: "classic", felt: "green", frame: "none" });
const SLOTS = ["cardBack", "felt", "frame"];

// ctx: { level, bestWeekly } (bestWeekly: best weekly rank ever, or null).
function isUnlocked(item, { level = 1, bestWeekly = null } = {}) {
  if (!item) return false;
  if (item.weekly) return bestWeekly != null && bestWeekly <= item.weekly;
  return level >= (item.level || 1);
}

const find = (slot, id) => (COSMETICS[slot] || []).find((i) => i.id === id) || null;

// A player's saved choice, falling back to the default when it's no longer unlocked.
function resolveCosmetics(saved = {}, ctx) {
  const out = { ...DEFAULT_COSMETICS };
  for (const slot of SLOTS) {
    const item = find(slot, saved && saved[slot]);
    if (item && isUnlocked(item, ctx)) out[slot] = item.id;
  }
  return out;
}

// Validate a change: { slot: id, ... }. Returns { ok, error, value }.
function validateChange(change, ctx) {
  if (!change || typeof change !== "object") return { ok: false, error: "Nothing to change." };
  const value = {};
  for (const [slot, id] of Object.entries(change)) {
    if (!SLOTS.includes(slot)) return { ok: false, error: `Unknown item type "${slot}".` };
    const item = find(slot, id);
    if (!item) return { ok: false, error: "That item doesn't exist." };
    if (!isUnlocked(item, ctx)) return { ok: false, error: "You haven't unlocked that yet." };
    value[slot] = item.id;
  }
  if (!Object.keys(value).length) return { ok: false, error: "Nothing to change." };
  return { ok: true, value };
}

const emoteFor = (id, ctx) => {
  const item = find("emote", id);
  return item && isUnlocked(item, ctx) ? item : null;
};

module.exports = { COSMETICS, DEFAULT_COSMETICS, SLOTS, isUnlocked, resolveCosmetics, validateChange, emoteFor };
