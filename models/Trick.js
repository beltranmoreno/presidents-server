// models/Trick.js
// Turn engine for one round (hand) of Presidents. A round is made of several
// tricks; this class tracks the trick currently on the table and whose turn it is.
// Seats are indices into game.players (clockwise order).
const { rankValue, isTwoOfHearts } = require("./rules");

class Trick {
  constructor(game, leaderSeat) {
    this.game = game;
    this.players = game.players;
    this.active = new Set(
      this.players.filter((p) => p.hand.length > 0).map((p) => p.id)
    );
    this.currentSeat = leaderSeat;
    this.playedCards = []; // History for this round: [{ playerId, cards }]
    this.trickNumber = 1;
    this.resetTrickState();
  }

  resetTrickState() {
    this.lastPlayedCards = null;
    this.lastPlayedPlayer = null;
    this.lastPlayedSeat = null;
    this.cardsToPlay = null;
    // Players who passed and may not play again this trick (re-entry disabled).
    this.passedOut = new Set();
    // Players who passed or were skipped since the last play.
    this.respondedSinceLastPlay = new Set();
  }

  get options() {
    return this.game.options;
  }

  get activePlayers() {
    return this.players.filter((p) => this.active.has(p.id));
  }

  isActive(player) {
    return !!player && this.active.has(player.id);
  }

  isLeading() {
    return this.lastPlayedCards === null;
  }

  getCurrentPlayer() {
    return this.currentSeat === null ? null : this.players[this.currentSeat];
  }

  seatOf(player) {
    return this.players.findIndex((p) => p.id === player.id);
  }

  // Next seat clockwise (after fromSeat) whose player still has cards.
  nextActiveSeat(fromSeat) {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) {
      const s = (fromSeat + k) % n;
      if (this.isActive(this.players[s])) return s;
    }
    return null;
  }

  // Next seat clockwise that may act in the current trick.
  nextEligibleSeat(fromSeat) {
    const n = this.players.length;
    for (let k = 1; k <= n; k++) {
      const s = (fromSeat + k) % n;
      const p = this.players[s];
      if (this.isActive(p) && !this.passedOut.has(p.id)) return s;
    }
    return null;
  }

  // The trick is won once every other active player has passed or been skipped
  // since the last play.
  isTrickOver() {
    if (this.isLeading()) return false;
    return this.activePlayers
      .filter((p) => p !== this.lastPlayedPlayer)
      .every(
        (p) => this.respondedSinceLastPlay.has(p.id) || this.passedOut.has(p.id)
      );
  }

  // Close the trick. The last player to play leads the next one; if they have
  // gone out, the next active player clockwise from them leads.
  endTrick() {
    const winner = this.lastPlayedPlayer;
    const leaderSeat = this.isActive(winner)
      ? this.lastPlayedSeat
      : this.nextActiveSeat(this.lastPlayedSeat);
    this.resetTrickState();
    this.trickNumber += 1;
    this.currentSeat = leaderSeat;
    return { winner, leader: this.players[leaderSeat] };
  }

  validateMove(player, cards) {
    if (!Array.isArray(cards) || cards.length === 0) {
      return { valid: false, message: "Select at least one card to play." };
    }
    if (cards.length > 4) {
      return { valid: false, message: "You can play at most four cards." };
    }

    const keys = new Set(cards.map((c) => `${c.rank}|${c.suit}`));
    if (keys.size !== cards.length) {
      return { valid: false, message: "You selected the same card twice." };
    }
    if (!cards.every((c) => player.hasCard(c))) {
      return { valid: false, message: "You don't have those cards." };
    }

    // 2 of Hearts played alone beats anything and clears the trick.
    if (
      this.options.twoOfHeartsClears &&
      cards.length === 1 &&
      isTwoOfHearts(cards[0])
    ) {
      return { valid: true, clears: true };
    }

    const rank = cards[0].rank;
    if (!cards.every((c) => c.rank === rank)) {
      return { valid: false, message: "All cards played must have the same rank." };
    }

    if (this.isLeading()) return { valid: true };

    if (cards.length !== this.cardsToPlay) {
      return {
        valid: false,
        message: `You must play ${this.cardsToPlay} card${this.cardsToPlay > 1 ? "s" : ""}.`,
      };
    }

    const lastValue = rankValue(this.lastPlayedCards[0].rank);
    const value = rankValue(rank);
    if (this.options.matchSkips) {
      if (value < lastValue) {
        return { valid: false, message: "You must play the same or a higher rank." };
      }
      return { valid: true, matches: value === lastValue };
    }
    if (value <= lastValue) {
      return { valid: false, message: "You must play a higher rank." };
    }
    return { valid: true };
  }

  playCards(player, cards) {
    if (player !== this.getCurrentPlayer()) {
      return { action: "error", message: "It's not your turn." };
    }

    const check = this.validateMove(player, cards);
    if (!check.valid) return { action: "error", message: check.message };

    // Normalise to the player's own card objects.
    const played = cards.map((c) =>
      player.hand.find((h) => h.rank === c.rank && h.suit === c.suit)
    );
    const seat = this.currentSeat;
    const wasLeading = this.isLeading();

    player.removeCards(played);
    this.playedCards.push({ playerId: player.id, cards: played });

    this.lastPlayedCards = played;
    this.lastPlayedPlayer = player;
    this.lastPlayedSeat = seat;
    if (wasLeading) this.cardsToPlay = played.length;
    this.respondedSinceLastPlay = new Set();

    const result = {
      action: "next",
      played,
      skippedPlayer: null,
      finishedPlayers: [],
      trickWinner: null,
      cleared: !!check.clears,
    };

    if (player.hand.length === 0) {
      result.finishedPlayers.push(this.finish(player));
      if (this.active.size <= 1) return this.endRound(result);
    }

    // House rule: going out clears the pile, and the next player still in leads.
    const outClears = !check.clears && this.options.goingOutClears && player.hand.length === 0;
    if (check.clears || outClears) {
      const { winner } = this.endTrick();
      result.outCleared = outClears;
      result.trickWinner = winner;
      return result;
    }

    let fromSeat = seat;
    if (check.matches) {
      const skippedSeat = this.nextEligibleSeat(seat);
      const skipped = skippedSeat === null ? null : this.players[skippedSeat];
      if (skipped && skipped !== player) {
        this.respondedSinceLastPlay.add(skipped.id);
        result.skippedPlayer = skipped;
        fromSeat = skippedSeat;
      }
    }

    if (this.isTrickOver()) {
      const { winner } = this.endTrick();
      result.trickWinner = winner;
    } else {
      this.currentSeat = this.nextEligibleSeat(fromSeat);
    }
    return result;
  }

  passTurn(player) {
    if (player !== this.getCurrentPlayer()) {
      return { action: "error", message: "It's not your turn." };
    }
    if (this.isLeading()) {
      return { action: "error", message: "You're leading this trick, so you must play." };
    }

    this.respondedSinceLastPlay.add(player.id);
    if (!this.options.allowReentryAfterPass) this.passedOut.add(player.id);

    if (this.isTrickOver()) {
      const { winner, leader } = this.endTrick();
      return { action: "trick_won", trickWinner: winner, leader };
    }
    this.currentSeat = this.nextEligibleSeat(this.currentSeat);
    return { action: "next" };
  }

  // What the server does when a player's turn timer runs out.
  autoMove(player) {
    if (this.isLeading()) {
      const lowest = player.hand[0];
      return this.playCards(player, [lowest]);
    }
    return this.passTurn(player);
  }

  finish(player) {
    this.active.delete(player.id);
    return this.game.recordFinish(player);
  }

  endRound(result) {
    for (const p of this.activePlayers) {
      result.finishedPlayers.push(this.finish(p));
    }
    this.currentSeat = null;
    this.game.endRound();
    result.action = "round_end";
    return result;
  }
}

module.exports = Trick;
