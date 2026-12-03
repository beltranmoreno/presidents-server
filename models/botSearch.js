// models/botSearch.js
// Look-ahead for the hard bot. For each legal move it deals the cards it can't
// see to the opponents at random (matching how many cards each one holds),
// plays the rest of the round out with simple bots, and keeps the move that
// finishes best on average. It never looks at anyone else's real hand.
const Trick = require("./Trick");
const Card = require("./Card");
const { RANK_ORDER, SUITS } = require("./rules");

const key = (c) => `${c.rank}|${c.suit}`;
const ALL_CARDS = RANK_ORDER.flatMap((rank) => SUITS.map((suit) => ({ rank, suit })));

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Cards the bot hasn't seen: not in its hand and not played this round.
function unseenCards(bot, trick) {
  const seen = new Set(bot.hand.map(key));
  trick.playedCards.forEach((p) => p.cards.forEach((c) => seen.add(key(c))));
  return ALL_CARDS.filter((c) => !seen.has(key(c)));
}

// A copy of the current round where opponents hold a random guess at their cards.
function sampleWorld(bot, trick, unseen, makeBot) {
  const pool = [...unseen]; // Already shuffled by the caller.
  const finished = [];
  const game = {
    options: trick.options,
    players: [],
    recordFinish(p) {
      finished.push(p.id);
      return { id: p.id, position: finished.length };
    },
    endRound() {},
  };
  for (const p of trick.players) {
    const clone = makeBot(p.id);
    if (p.id === bot.id) clone.hand = p.hand.map((c) => new Card(c.rank, c.suit));
    else clone.hand = pool.splice(0, p.hand.length).map((c) => new Card(c.rank, c.suit));
    clone.sortHand();
    game.players.push(clone);
  }

  const sim = Object.create(Trick.prototype);
  const seatOf = (player) => (player ? trick.players.indexOf(player) : -1);
  Object.assign(sim, {
    game,
    players: game.players,
    active: new Set(trick.active),
    currentSeat: trick.currentSeat,
    playedCards: [], // Played cards are already excluded from the deal.
    trickNumber: trick.trickNumber,
    lastPlayedCards: trick.lastPlayedCards,
    lastPlayedPlayer: trick.lastPlayedPlayer ? game.players[seatOf(trick.lastPlayedPlayer)] : null,
    lastPlayedSeat: trick.lastPlayedSeat,
    cardsToPlay: trick.cardsToPlay,
    passedOut: new Set(trick.passedOut),
    respondedSinceLastPlay: new Set(trick.respondedSinceLastPlay),
  });
  return { sim, finished, me: game.players[seatOf(bot)] };
}

function apply(sim, player, move) {
  return move === null ? sim.passTurn(player) : sim.playCards(player, move);
}

// Play the sampled round to the end (or until the bot goes out).
// Returns the bot's finishing position, 1 = first out.
function playout(sim, finished, me) {
  for (let steps = 0; steps < 500; steps++) {
    if (finished.includes(me.id)) return finished.indexOf(me.id) + 1;
    const current = sim.getCurrentPlayer();
    if (!current) break;
    const move = current.makeMove(sim);
    const result = apply(sim, current, move.action === "play" ? move.cards : null);
    if (result.action === "error") apply(sim, current, sim.isLeading() ? [current.hand[0]] : null);
    if (result.action === "round_end") break;
  }
  const pos = finished.indexOf(me.id);
  return pos === -1 ? sim.players.length : pos + 1;
}

/**
 * Pick the move with the best average finishing position.
 * @param candidates array of card arrays; null means pass
 * @param makeBot (id) => a bot used to play out the samples
 * @returns the chosen candidate
 */
function searchMove(bot, trick, candidates, makeBot, { samples = 40, budgetMs = 250 } = {}) {
  if (candidates.length <= 1) return candidates[0];
  const unseen = unseenCards(bot, trick);
  const totals = candidates.map(() => 0);
  const started = Date.now();

  for (let s = 0; s < samples; s++) {
    // The same deal for every candidate, so they're compared fairly.
    const seed = shuffle([...unseen]);
    candidates.forEach((move, i) => {
      const { sim, finished, me } = sampleWorld(bot, trick, seed, makeBot);
      const first = apply(sim, me, move && move.map((c) => me.hand.find((h) => key(h) === key(c))));
      totals[i] += first.action === "error" ? 99 : playout(sim, finished, me);
    });
    if (Date.now() - started > budgetMs) break;
  }

  let best = 0;
  for (let i = 1; i < candidates.length; i++) if (totals[i] < totals[best]) best = i;
  return candidates[best];
}

module.exports = { searchMove };
