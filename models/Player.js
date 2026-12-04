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
    };
  }
}

module.exports = Player;
