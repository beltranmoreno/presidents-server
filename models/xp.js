// models/xp.js
// Experience points and levels. Every finished round earns XP; XP adds up to levels.
//
// Per round, for each player with an account (guests included):
//   +10  for finishing the round
//   + per opponent who finished below you: hard bot 12, human 10, medium bot 6, easy bot 3
//   +15  for becoming President, +8 for Vice President, +4 for Neutral
//   +5   per President round in a row after the first (up to +25)
//   +25  for your first round of the day (UTC)
//   +5   when a friend is at the table
//   +8   per round of the match for winning a match (rounds / points modes), up to +100
//   +15  for staying to the end of a match
// Leaving in the middle of a round earns nothing for it (see db/stats.js).
// So beating stronger opponents pays most, and easy bots can't be farmed for much.

const XP = {
  round: 10,
  beat: { hard: 12, human: 10, medium: 6, easy: 3 },
  president: 15,
  placement: { "Vice President": 8, Neutral: 4 },
  streakStep: 5,
  streakMax: 25,
  firstOfDay: 25,
  friend: 5,
  matchWinPerRound: 8,
  matchWinMax: 100,
  matchFinish: 15,
};

const BEAT_LABEL = {
  hard: ["Hard bot", "Hard bots"],
  human: ["player", "players"],
  medium: ["Medium bot", "Medium bots"],
  easy: ["Easy bot", "Easy bots"],
};

// What kind of opponent a player is, for the "beat" bonus.
const opponentKind = (p) => (p && p.isBot ? (XP.beat[p.difficulty] ? p.difficulty : "medium") : "human");

/*
  XP for one player in one round.
    position: 1 = first out (President); title: the title earned ("Vice President"…)
    below: the opponents who finished below this player (player objects)
    presidentStreak: President rounds in a row including this one (0 if not President)
    firstOfDay, withFriend: booleans
    matchWonAfter: rounds in the match this round won (0 if it didn't end a match they won)
    matchFinished: this round ended a match they stayed in to the end
  Returns { xp, breakdown: [{ label, xp }] }.
*/
function roundXp({
  position,
  title,
  below,
  presidentStreak = 0,
  firstOfDay = false,
  withFriend = false,
  matchWonAfter = 0,
  matchFinished = false,
}) {
  const breakdown = [{ label: "Round played", xp: XP.round }];

  const counts = {};
  for (const p of below) {
    const k = opponentKind(p);
    counts[k] = (counts[k] || 0) + 1;
  }
  for (const k of ["hard", "human", "medium", "easy"]) {
    if (!counts[k]) continue;
    const [one, many] = BEAT_LABEL[k];
    breakdown.push({ label: `Beat ${counts[k]} ${counts[k] === 1 ? one : many}`, xp: counts[k] * XP.beat[k] });
  }

  if (position === 1) {
    breakdown.push({ label: "President", xp: XP.president });
    if (presidentStreak > 1) {
      const bonus = Math.min((presidentStreak - 1) * XP.streakStep, XP.streakMax);
      breakdown.push({ label: `President ${presidentStreak} in a row`, xp: bonus });
    }
  }
  if (XP.placement[title]) breakdown.push({ label: title, xp: XP.placement[title] });
  if (firstOfDay) breakdown.push({ label: "First round today", xp: XP.firstOfDay });
  if (withFriend) breakdown.push({ label: "Played with a friend", xp: XP.friend });
  if (matchFinished) breakdown.push({ label: "Finished the match", xp: XP.matchFinish });
  if (matchWonAfter > 0) {
    breakdown.push({ label: "Won the match", xp: Math.min(XP.matchWinMax, matchWonAfter * XP.matchWinPerRound) });
  }

  return { xp: breakdown.reduce((n, b) => n + b.xp, 0), breakdown };
}

// Total XP needed to reach a level: 0 for level 1, then each level costs 50 more
// than the last (100, 150, 200, …).
const xpForLevel = (level) => 100 * (level - 1) + 25 * (level - 1) * (level - 2);

// { xp, level, into, needed }: into = XP earned inside the current level,
// needed = XP the current level takes in total.
function levelInfo(xp) {
  const total = Math.max(0, Math.floor(xp || 0));
  let level = 1;
  while (xpForLevel(level + 1) <= total) level++;
  const start = xpForLevel(level);
  return { xp: total, level, into: total - start, needed: xpForLevel(level + 1) - start };
}

module.exports = { XP, roundXp, xpForLevel, levelInfo };
