const test = require("node:test");
const assert = require("node:assert/strict");
const { roundXp, xpForLevel, levelInfo } = require("../models/xp");

const bot = (difficulty) => ({ isBot: true, difficulty });
const human = { isBot: false };

test("levels: each level costs 50 more XP than the last", () => {
  assert.equal(xpForLevel(1), 0);
  assert.equal(xpForLevel(2), 100);
  assert.equal(xpForLevel(3), 250);
  assert.equal(xpForLevel(4), 450);
  assert.deepEqual(levelInfo(0), { xp: 0, level: 1, into: 0, needed: 100 });
  assert.deepEqual(levelInfo(99), { xp: 99, level: 1, into: 99, needed: 100 });
  assert.deepEqual(levelInfo(100), { xp: 100, level: 2, into: 0, needed: 150 });
  assert.deepEqual(levelInfo(300), { xp: 300, level: 3, into: 50, needed: 200 });
});

test("last place still earns the round XP", () => {
  assert.deepEqual(roundXp({ position: 4, below: [] }), { xp: 10, breakdown: [{ label: "Round played", xp: 10 }] });
});

test("beating harder opponents pays more", () => {
  const easy = roundXp({ position: 2, below: [bot("easy"), bot("easy")] }).xp;
  const hard = roundXp({ position: 2, below: [bot("hard"), bot("hard")] }).xp;
  assert.equal(easy, 10 + 6);
  assert.equal(hard, 10 + 24);
});

test("President with a streak, first round of the day and a friend", () => {
  const r = roundXp({
    position: 1,
    below: [human, bot("hard"), bot("medium")],
    presidentStreak: 3,
    firstOfDay: true,
    withFriend: true,
  });
  assert.deepEqual(r.breakdown, [
    { label: "Round played", xp: 10 },
    { label: "Beat 1 Hard bot", xp: 12 },
    { label: "Beat 1 player", xp: 10 },
    { label: "Beat 1 Medium bot", xp: 6 },
    { label: "President", xp: 15 },
    { label: "President 3 in a row", xp: 10 },
    { label: "First round today", xp: 25 },
    { label: "Played with a friend", xp: 5 },
  ]);
  assert.equal(r.xp, 93);
});

test("Vice President and Neutral earn placement XP, the Scums don't", () => {
  assert.deepEqual(roundXp({ position: 2, title: "Vice President", below: [] }).breakdown.at(-1), { label: "Vice President", xp: 8 });
  assert.deepEqual(roundXp({ position: 3, title: "Neutral", below: [] }).breakdown.at(-1), { label: "Neutral", xp: 4 });
  assert.equal(roundXp({ position: 4, title: "Vice Scum", below: [] }).xp, 10);
  assert.equal(roundXp({ position: 5, title: "Scum", below: [] }).xp, 10);
});

test("the streak bonus is capped", () => {
  const r = roundXp({ position: 1, below: [], presidentStreak: 20 });
  assert.equal(r.breakdown.at(-1).xp, 25);
});

test("winning a match pays per round played, capped", () => {
  const base = { position: 1, title: "President", below: [] };
  const won5 = roundXp({ ...base, matchWonAfter: 5 });
  assert.deepEqual(won5.breakdown.find((b) => b.label === "Won the match"), { label: "Won the match", xp: 40 });
  const won20 = roundXp({ ...base, matchWonAfter: 20 });
  assert.equal(won20.breakdown.find((b) => b.label === "Won the match").xp, 100);
  assert.ok(!roundXp(base).breakdown.some((b) => b.label === "Won the match"));
});
