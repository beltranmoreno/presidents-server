// models/Player.js
const { compareCards } = require("./rules");

class Player {
  constructor(id, name) {
    this.id = id; // Stable player id (survives reconnects)
    this.name = name;
    this.hand = [];
    this.isBot = false;
    this.socketId = null;
    this.connected = false;
    // Leaving mid-game (see GameController.leave):
    this.standIn = false; // a bot plays this seat until they come back (from the next round)
    this.graceUntil = null; // dropped mid-game: ms time their seat goes to a bot
    this.leftRound = null; // the round they left in the middle of (recorded as Scum, no XP)
    this.matchForfeit = null; // the match number they forfeited by leaving
  }

  receiveCard(card) {
    this.hand.push(card);
  }

  sortHand() {
    this.hand.sort(compareCards);
  }

  hasCard(card) {
    return this.hand.some((c) => c.rank === card.rank && c.suit === card.suit);
  }

  removeCards(cards) {
    for (const card of cards) {
      const idx = this.hand.findIndex(
        (c) => c.rank === card.rank && c.suit === card.suit
      );
      if (idx !== -1) this.hand.splice(idx, 1);
    }
  }

  // Public info everyone may see.
  toPublicJSON() {
    return {
      id: this.id,
      name: this.name,
      isBot: this.isBot,
      connected: this.isBot ? true : this.connected,
      cardCount: this.hand.length,
      level: this.level || null, // accounts only; loaded when they sit down
      cardBack: (this.cosmetics && this.cosmetics.cardBack) || null,
      frame: (this.cosmetics && this.cosmetics.frame) || null,
      lastWeekRank: this.lastWeekRank || null, // 1–3 if they made last week's podium
      standIn: !!this.standIn, // a bot is playing for them
      // ms until a bot takes the seat of a player who dropped mid-game.
      graceLeft: this.graceUntil ? Math.max(0, this.graceUntil - Date.now()) : null,
      // { rate: % of games finished, games } once they've played a few (accounts only).
      completion: this.completion || null,
    };
  }
}

module.exports = Player;
