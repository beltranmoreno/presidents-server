// models/rules.js
// Shared rule constants and helpers. See RULES.md for the full rule set.

// Lowest to highest. 2 is the highest rank.
const RANK_ORDER = [
  "3", "4", "5", "6", "7", "8", "9", "10",
  "Jack", "Queen", "King", "Ace", "2",
];

const SUITS = ["Clubs", "Diamonds", "Hearts", "Spades"];

function rankValue(rank) {
  return RANK_ORDER.indexOf(rank);
}

function compareCards(a, b) {
  const diff = rankValue(a.rank) - rankValue(b.rank);
  if (diff !== 0) return diff;
  return SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit);
}

function isTwoOfHearts(card) {
  return card.rank === "2" && card.suit === "Hearts";
}

function isThreeOfClubs(card) {
  return card.rank === "3" && card.suit === "Clubs";
}

// House rules the game creator can toggle.
const DEFAULT_OPTIONS = Object.freeze({
  // Can a player who passed play again later in the same trick?
  allowReentryAfterPass: false,
  // Playing the same rank as the last play skips the next player.
  matchSkips: true,
  // Between rounds: Scum gives 2 best cards to President (gets 2 lowest back),
  // Vice Scum gives 1 best card to Vice President (gets 1 lowest back).
  cardExchange: true,
  // In the exchange, the President / Vice President choose which cards to give back.
  // When false, their lowest cards are given automatically.
  chooseExchangeCards: false,
  // The 2 of Hearts, played alone, can be played on anything and clears the trick.
  twoOfHeartsClears: true,
  // A player who plays their last card clears the pile; the next player still
  // in the round leads.
  goingOutClears: false,
  // Match length: "endless" (play rounds until you leave), "rounds" (best total
  // after matchTarget rounds) or "points" (first to matchTarget title points).
  matchType: "endless",
  matchTarget: 0,
  // Seconds per human turn before the server acts for them. 0 disables the timer.
  turnSeconds: 30,
});

// Allowed matchTarget range per match type.
const MATCH_LIMITS = Object.freeze({ rounds: [2, 20], points: [3, 30] });

function sanitizeOptions(input = {}) {
  const opts = { ...DEFAULT_OPTIONS };
  if (!input || typeof input !== "object") return opts;
  for (const key of ["allowReentryAfterPass", "matchSkips", "cardExchange", "chooseExchangeCards", "twoOfHeartsClears", "goingOutClears"]) {
    if (typeof input[key] === "boolean") opts[key] = input[key];
  }
  if (MATCH_LIMITS[input.matchType]) {
    const [min, max] = MATCH_LIMITS[input.matchType];
    const target = Math.round(Number(input.matchTarget));
    if (Number.isFinite(target)) {
      opts.matchType = input.matchType;
      opts.matchTarget = Math.min(max, Math.max(min, target));
    }
  }
  const secs = Number(input.turnSeconds);
  if (Number.isFinite(secs)) {
    opts.turnSeconds = secs <= 0 ? 0 : Math.min(120, Math.max(10, Math.round(secs)));
  }
  return opts;
}

// Title for a finishing position (1-based) in a game of n players.
function titleFor(position, n) {
  if (position === 1) return "President";
  if (position === n) return "Scum";
  if (n >= 4 && position === 2) return "Vice President";
  if (n >= 4 && position === n - 1) return "Vice Scum";
  return "Neutral";
}

// Points per title, used for stats and leaderboards.
const TITLE_POINTS = Object.freeze({
  President: 2,
  "Vice President": 1,
  Neutral: 0,
  "Vice Scum": -1,
  Scum: -2,
});

module.exports = {
  TITLE_POINTS,
  RANK_ORDER,
  SUITS,
  rankValue,
  compareCards,
  isTwoOfHearts,
  isThreeOfClubs,
  DEFAULT_OPTIONS,
  sanitizeOptions,
  titleFor,
};
