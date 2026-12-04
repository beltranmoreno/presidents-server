// models/Game.js
const Deck = require("./Deck");
const Trick = require("./Trick");
const {
  compareCards,
  isTwoOfHearts,
  isThreeOfClubs,
  sanitizeOptions,
  titleFor,
  TITLE_POINTS,
} = require("./rules");

const cardJSON = (c) => ({ rank: c.rank, suit: c.suit });

class Game {
  constructor(code, numPlayers, options) {
    this.code = code;
    this.numPlayers = numPlayers;
    this.options = sanitizeOptions(options);
    this.players = []; // Seat order
    this.phase = "waiting"; // waiting | exchange | playing | round_over
    this.round = 0;
    this.trick = null;
    this.finishedPlayers = [];
    this.previousTitles = null; // { playerId: title } from the last round
    this.exchanges = []; // Card exchanges made at the start of this round
    this.leaderboard = {}; // { playerId: { name, results: [title] } }
    this.playAgainVotes = new Set();
    this.turnDeadline = null; // ms timestamp, set by the server's turn scheduler
    this.matchNumber = 1; // goes up with every rematch
    this.matchResult = null; // set when a match (rounds / points) ends
    this.startsAt = null; // when the full table's first round is dealt (ms)
  }

  get isMatch() {
    return this.options.matchType !== "endless";
  }

  // Players by title points this match, best first. Ties: more Presidents, then
  // the better finish in the latest round.
  matchStandings() {
    const lastPos = Object.fromEntries(this.finishedPlayers.map((f) => [f.id, f.position]));
    return Object.entries(this.leaderboard)
      .map(([id, e]) => ({
        id,
        name: e.name,
        points: e.results.reduce((n, t) => n + (TITLE_POINTS[t] || 0), 0),
        presidents: e.results.filter((t) => t === "President").length,
        rounds: e.results.length,
        lastPosition: lastPos[id] || 99,
        // Left during this match: can't win it, listed last.
        forfeited: this.hasForfeited(id),
      }))
      .sort(
        (a, b) =>
          a.forfeited - b.forfeited ||
          b.points - a.points ||
          b.presidents - a.presidents ||
          a.lastPosition - b.lastPosition
      )
      .map((s, i) => ({ ...s, rank: i + 1 }));
  }

  hasForfeited(playerId) {
    const p = this.getPlayer(playerId);
    return !!p && this.isMatch && p.matchForfeit === this.matchNumber;
  }

  // After a round: has the match been decided?
  checkMatchEnd() {
    const { matchType, matchTarget } = this.options;
    if (matchType === "endless") return;
    const standings = this.matchStandings();
    const over =
      matchType === "rounds" ? this.round >= matchTarget : standings.some((s) => s.points >= matchTarget);
    if (!over || !standings.length) return;
    this.matchResult = { winnerId: standings[0].id, winnerName: standings[0].name, rounds: this.round, standings };
  }

  // A new match at the same table: scores, titles and round count start over.
  startRematch() {
    this.matchNumber += 1;
    this.matchResult = null;
    this.leaderboard = {};
    this.previousTitles = null;
    this.round = 0;
    this.dbId = null; // each match is its own game record
  }

  get isFull() {
    return this.players.length >= this.numPlayers;
  }

  addPlayer(player) {
    if (this.isFull || this.phase !== "waiting") return false;
    this.players.push(player);
    return true;
  }

  getPlayer(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  startRound() {
    for (const p of this.players) {
      p.hand = [];
      // Players who came back after leaving take their seat back from the bot.
      if (p.standIn && p.connected) p.standIn = false;
    }

    const deck = new Deck();
    deck.shuffle();
    // Deal from a random seat so leftover cards don't always go to the same people.
    let seat = Math.floor(Math.random() * this.players.length);
    while (deck.cards.length) {
      this.players[seat].receiveCard(deck.deal(1)[0]);
      seat = (seat + 1) % this.players.length;
    }
    this.players.forEach((p) => p.sortHand());

    this.round += 1;
    this.finishedPlayers = [];
    this.playAgainVotes.clear();
    this.trick = null;
    this.exchanges = [];

    if (this.options.cardExchange && this.previousTitles) {
      this.startExchange();
      // Bots (and the automatic mode) choose right away.
      for (const e of this.pendingExchanges()) {
        const high = this.getPlayer(e.to.id);
        if (!this.options.chooseExchangeCards || high.isBot || high.standIn) {
          this.chooseExchangeCards(high, this.lowestCards(high, e.count));
        }
      }
      if (this.pendingExchanges().length > 0) {
        this.phase = "exchange";
        return;
      }
    }
    this.beginPlay();
  }

  beginPlay() {
    this.phase = "playing";
    this.trick = new Trick(this, this.findLeaderSeat());
  }

  // First round: whoever holds the 3 of Clubs. Later rounds: the Scum.
  findLeaderSeat() {
    if (this.previousTitles) {
      const scumSeat = this.players.findIndex(
        (p) => this.previousTitles[p.id] === "Scum"
      );
      if (scumSeat !== -1) return scumSeat;
    }
    const seat = this.players.findIndex((p) => p.hand.some(isThreeOfClubs));
    return seat === -1 ? 0 : seat;
  }

  // Strength order for exchange purposes: the 2 of Hearts is the best card when
  // its special rule is on.
  cardStrength(card) {
    const base = compareCards(card, { rank: "3", suit: "Clubs" });
    return this.options.twoOfHeartsClears && isTwoOfHearts(card) ? 1000 : base;
  }

  byStrength(player) {
    return [...player.hand].sort((a, b) => this.cardStrength(a) - this.cardStrength(b));
  }

  lowestCards(player, count) {
    return this.byStrength(player).slice(0, count);
  }

  // Step 1 (always automatic): the Scum gives their 2 best cards to the President,
  // and with 4+ players the Vice Scum gives their best card to the Vice President.
  startExchange() {
    const byTitle = (title) =>
      this.players.find((p) => this.previousTitles[p.id] === title);
    const pairs = [["Scum", "President", 2]];
    if (this.players.length >= 4) pairs.push(["Vice Scum", "Vice President", 1]);

    for (const [lowTitle, highTitle, count] of pairs) {
      const low = byTitle(lowTitle);
      const high = byTitle(highTitle);
      if (!low || !high || low === high) continue;

      const best = this.byStrength(low).slice(-count);
      low.removeCards(best);
      best.forEach((c) => high.receiveCard(c));
      high.sortHand();

      this.exchanges.push({
        from: { id: low.id, name: low.name, title: lowTitle },
        to: { id: high.id, name: high.name, title: highTitle },
        count,
        given: best.map(cardJSON), // low -> high
        returned: null, // high -> low, filled in by chooseExchangeCards
      });
    }
  }

  pendingExchanges() {
    return this.exchanges.filter((e) => e.returned === null);
  }

  // Step 2: the President / Vice President gives cards back (chosen or automatic).
  chooseExchangeCards(player, cards) {
    const ex = this.exchanges.find((e) => e.to.id === player.id && e.returned === null);
    if (!ex) return { success: false, error: "You have no cards to give right now." };
    if (!Array.isArray(cards) || cards.length !== ex.count) {
      return { success: false, error: `Choose exactly ${ex.count} card${ex.count > 1 ? "s" : ""} to give.` };
    }
    const keys = new Set(cards.map((c) => `${c.rank}|${c.suit}`));
    if (keys.size !== cards.length || !cards.every((c) => player.hasCard(c))) {
      return { success: false, error: "You don't have those cards." };
    }

    const given = cards.map((c) =>
      player.hand.find((h) => h.rank === c.rank && h.suit === c.suit)
    );
    const low = this.getPlayer(ex.from.id);
    player.removeCards(given);
    given.forEach((c) => low.receiveCard(c));
    low.sortHand();
    ex.returned = given.map(cardJSON);

    const done = this.pendingExchanges().length === 0;
    if (done && this.phase === "exchange") this.beginPlay();
    return { success: true, done };
  }

  // Turn timer ran out during the exchange: give the lowest cards for anyone still choosing.
  autoCompleteExchange() {
    for (const e of this.pendingExchanges()) {
      const high = this.getPlayer(e.to.id);
      this.chooseExchangeCards(high, this.lowestCards(high, e.count));
    }
  }

  recordFinish(player) {
    const position = this.finishedPlayers.length + 1;
    const entry = {
      id: player.id,
      name: player.name,
      position,
      title: titleFor(position, this.players.length),
    };
    this.finishedPlayers.push(entry);
    return entry;
  }

  endRound() {
    this.phase = "round_over";
    this.turnDeadline = null;
    this.previousTitles = {};
    for (const f of this.finishedPlayers) {
      this.previousTitles[f.id] = f.title;
      if (!this.leaderboard[f.id]) {
        this.leaderboard[f.id] = { name: f.name, results: [] };
      }
      this.leaderboard[f.id].results.push(f.title);
    }
    this.checkMatchEnd();
  }

  // State as seen by one player: only their own hand is included.
  stateFor(viewerId) {
    const trick = this.trick;
    const playing = this.phase === "playing" && trick;
    // After the round ends the table stays visible: keep the final play on it.
    const showTable = (this.phase === "playing" || this.phase === "round_over") && trick;
    const current = playing ? trick.getCurrentPlayer() : null;
    const viewer = this.getPlayer(viewerId);
    const finishedById = Object.fromEntries(
      this.finishedPlayers.map((f) => [f.id, f])
    );

    return {
      gameCode: this.code,
      phase: this.phase,
      gameStarted: this.phase !== "waiting",
      // ms until the first round is dealt, once every seat is taken.
      startsIn: this.phase === "waiting" && this.startsAt ? Math.max(0, this.startsAt - Date.now()) : null,
      round: this.round,
      options: this.options,
      match: this.isMatch
        ? {
            type: this.options.matchType,
            target: this.options.matchTarget,
            number: this.matchNumber,
            over: !!this.matchResult,
            winnerId: this.matchResult ? this.matchResult.winnerId : null,
            standings: this.matchResult ? this.matchResult.standings : this.matchStandings(),
          }
        : null,
      numPlayersConnected: this.players.length,
      numPlayersExpected: this.numPlayers,
      myPlayerId: viewer ? viewer.id : null,
      myHand: viewer ? viewer.hand.map(cardJSON) : [],
      players: this.players.map((p) => ({
        ...p.toPublicJSON(),
        passed: playing ? trick.passedOut.has(p.id) : false,
        finished: finishedById[p.id] || null,
        previousTitle: this.previousTitles ? this.previousTitles[p.id] || null : null,
      })),
      currentPlayerId: current ? current.id : null,
      currentPlayer: current ? { id: current.id, name: current.name } : null,
      isLeading: playing ? trick.isLeading() : false,
      cardsToPlay: playing ? trick.cardsToPlay : null,
      lastPlayedCards:
        showTable && trick.lastPlayedCards ? trick.lastPlayedCards.map(cardJSON) : [],
      lastPlayedBy:
        showTable && trick.lastPlayedPlayer
          ? { id: trick.lastPlayedPlayer.id, name: trick.lastPlayedPlayer.name }
          : null,
      finishedPlayers: this.finishedPlayers,
      // Only the two players involved see which cards changed hands.
      exchanges: this.exchanges.map((e) =>
        e.from.id === viewerId || e.to.id === viewerId
          ? e
          : { ...e, given: e.count, returned: e.returned ? e.count : null }
      ),
      // Cards this viewer still has to choose to give away, if any.
      pendingExchange: (() => {
        const e = this.exchanges.find((x) => x.to.id === viewerId && x.returned === null);
        return e ? { count: e.count, to: e.from } : null;
      })(),
      // Once the round is over, the cards left in the last player's hand are shown.
      revealedHands:
        this.phase === "round_over"
          ? this.players
              .filter((p) => p.hand.length > 0)
              .map((p) => ({ id: p.id, cards: p.hand.map(cardJSON) }))
          : [],
      leaderboard: this.leaderboard,
      playAgainVotes: [...this.playAgainVotes],
      turnDeadline: this.turnDeadline,
    };
  }
}

module.exports = Game;
