// Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { COSMETICS, isUnlocked, resolveCosmetics, validateChange, emoteFor } = require("../models/cosmetics");

test("items unlock by level", () => {
  const royal = COSMETICS.cardBack.find((i) => i.id === "royal");
  assert.equal(isUnlocked(royal, { level: royal.level - 1 }), false);
  assert.equal(isUnlocked(royal, { level: royal.level }), true);
});

test("weekly items need a good enough weekly finish", () => {
  const podium = COSMETICS.frame.find((i) => i.id === "podium");
  const champion = COSMETICS.frame.find((i) => i.id === "champion");
  assert.equal(isUnlocked(podium, { level: 99 }), false, "levels alone don't unlock them");
  assert.equal(isUnlocked(podium, { level: 1, bestWeekly: 3 }), true);
  assert.equal(isUnlocked(champion, { level: 1, bestWeekly: 2 }), false);
  assert.equal(isUnlocked(champion, { level: 1, bestWeekly: 1 }), true);
});

test("saved items that are no longer unlocked fall back to the default", () => {
  const out = resolveCosmetics({ cardBack: "obsidian", felt: "navy", frame: "bogus" }, { level: 5 });
  assert.deepEqual(out, { cardBack: "classic", felt: "navy", frame: "none" });
});

test("changes are validated", () => {
  assert.equal(validateChange({ frame: "gold" }, { level: 19 }).ok, false);
  assert.deepEqual(validateChange({ frame: "gold" }, { level: 20 }), { ok: true, value: { frame: "gold" } });
  assert.equal(validateChange({ hat: "top" }, { level: 50 }).ok, false);
  assert.equal(validateChange({}, { level: 50 }).ok, false);
  assert.equal(validateChange(null, { level: 50 }).ok, false);
});

test("emotes are gated by level", () => {
  assert.equal(emoteFor("thumbs", { level: 1 }).id, "thumbs");
  assert.equal(emoteFor("crown", { level: 9 }), null);
  assert.equal(emoteFor("crown", { level: 10 }).id, "crown");
  assert.equal(emoteFor("nope", { level: 99 }), null);
});
