// models/Deck.js
const Card = require("./Card");
const { RANK_ORDER, SUITS } = require("./rules");

class Deck {
  constructor() {
    this.cards = [];
    for (const suit of SUITS) {
      for (const rank of RANK_ORDER) {
        this.cards.push(new Card(rank, suit));
      }
    }
  }

  shuffle() {
    for (let i = this.cards.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.cards[i], this.cards[j]] = [this.cards[j], this.cards[i]];
    }
  }

  deal(number) {
    return this.cards.splice(0, number);
  }
}

module.exports = Deck;
