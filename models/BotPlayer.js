// models/BotPlayer.js
const Player = require("./Player");
const { rankValue, isTwoOfHearts } = require("./rules");

const BOT_NAMES = [
  "Alpha", "Beta", "Gamma", "Delta", "Epsilon",
  "Zeta", "Theta", "Sigma", "Omega", "Phoenix",
  "Nova", "Titan", "Atlas", "Orion", "Nebula",
];

class BotPlayer extends Player {
  constructor(id, name, difficulty = "medium") {
    super(id, name);
    this.isBot = true;
    this.connected = true;
    this.difficulty = difficulty;
  }

  static generateBotName(index) {
    return BOT_NAMES[index % BOT_NAMES.length];
  }

  /**
   * Decide a move for the current trick.
   * @returns {{action: "play", cards: Array} | {action: "pass"}}
   */
  makeMove(trick) {
    try {
      const options = this.getPlayableSets(trick);
      const leading = trick.isLeading();

      if (options.length === 0) {
        // Leading always has an option, so this only happens when following.
        return { action: "pass" };
      }

      let choice;
      switch (this.difficulty) {
        case "easy":
          choice = this.lowest(options);
          break;
        case "hard":
          choice = this.chooseHard(options, trick, leading);
          break;
        default:
          choice = this.chooseMedium(options, leading);
      }

      if (!choice) return leading ? { action: "play", cards: [this.hand[0]] } : { action: "pass" };
      return { action: "play", cards: choice };
    } catch (error) {
      console.error(`Bot ${this.name} failed to choose a move:`, error);
      return trick.isLeading()
        ? { action: "play", cards: [this.hand[0]] }
        : { action: "pass" };
    }
  }

  // All legal plays, using the trick's own validation.
  getPlayableSets(trick) {
    const byRank = {};
    for (const card of this.hand) {
      (byRank[card.rank] = byRank[card.rank] || []).push(card);
    }

    const sets = [];
    for (const cards of Object.values(byRank)) {
      const sizes = trick.isLeading()
        ? Array.from({ length: cards.length }, (_, i) => i + 1)
        : [trick.cardsToPlay];
      for (const size of sizes) {
        if (cards.length < size) continue;
        // Keep the 2 of Hearts out of ordinary sets so it stays available.
        const ordered = [...cards].sort(
          (a, b) => Number(isTwoOfHearts(a)) - Number(isTwoOfHearts(b))
        );
        const combo = ordered.slice(0, size);
        if (trick.validateMove(this, combo).valid) sets.push(combo);
      }
    }

    const twoH = this.hand.find(isTwoOfHearts);
    if (twoH && !sets.some((s) => s.length === 1 && s[0] === twoH)) {
      if (trick.validateMove(this, [twoH]).valid) sets.push([twoH]);
    }
    return sets;
  }

  isWild(set) {
    return set.length === 1 && isTwoOfHearts(set[0]);
  }

  // How many cards of this rank the bot holds (to avoid breaking up sets).
  groupSize(rank) {
    return this.hand.filter((c) => c.rank === rank).length;
  }

  sortByRank(sets) {
    return [...sets].sort(
      (a, b) => rankValue(a[0].rank) - rankValue(b[0].rank) || b.length - a.length
    );
  }

  lowest(sets) {
    const normal = sets.filter((s) => !this.isWild(s));
    return this.sortByRank(normal.length ? normal : sets)[0];
  }

  chooseMedium(sets, leading) {
    const normal = sets.filter((s) => !this.isWild(s));
    if (leading) {
      // Lead with the lowest rank, playing the whole group.
      const full = normal.filter((s) => s.length === this.groupSize(s[0].rank));
      return this.sortByRank(full.length ? full : normal)[0];
    }
    // Following: prefer not to break up larger groups.
    const intact = normal.filter((s) => s.length === this.groupSize(s[0].rank));
    if (intact.length) return this.sortByRank(intact)[0];
    if (normal.length) return this.sortByRank(normal)[0];
    // Only the 2 of Hearts is playable: use it if the hand is getting small.
    return this.hand.length <= 4 ? sets[0] : null;
  }

  chooseHard(sets, trick, leading) {
    const normal = sets.filter((s) => !this.isWild(s));
    const wild = sets.find((s) => this.isWild(s));

    // Can finish right now? Do it.
    const finishing = sets.find((s) => s.length === this.hand.length);
    if (finishing) return finishing;

    if (leading) {
      // Lead the largest low group to shed cards fast; keep 2s for later.
      const full = normal.filter((s) => s.length === this.groupSize(s[0].rank));
      const pool = full.length ? full : normal;
      const nonTwos = pool.filter((s) => s[0].rank !== "2");
      const candidates = nonTwos.length ? nonTwos : pool;
      return [...candidates].sort(
        (a, b) => b.length - a.length || rankValue(a[0].rank) - rankValue(b[0].rank)
      )[0];
    }

    // Matching skips the next player; take it with low/mid cards.
    const lastRank = trick.lastPlayedCards[0].rank;
    const match = normal.find(
      (s) => s[0].rank === lastRank && rankValue(lastRank) < rankValue("Ace")
    );
    if (match) return match;

    const intact = normal.filter((s) => s.length === this.groupSize(s[0].rank));
    const pool = intact.length ? intact : normal;
    const cheap = pool.filter((s) => s[0].rank !== "2");
    if (cheap.length) return this.sortByRank(cheap)[0];

    // Only 2s or the 2 of Hearts left to play: spend them late in the round.
    if (this.hand.length <= 5) {
      if (pool.length) return this.sortByRank(pool)[0];
      if (wild) return wild;
    }
    return null;
  }
}

module.exports = BotPlayer;
