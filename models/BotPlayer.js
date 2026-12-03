// models/BotPlayer.js
const Player = require("./Player");
const { RANK_ORDER, rankValue, isTwoOfHearts } = require("./rules");
const { searchMove } = require("./botSearch");

const BOT_NAMES = [
  "Alpha", "Beta", "Gamma", "Delta", "Epsilon",
  "Zeta", "Theta", "Sigma", "Omega", "Phoenix",
  "Nova", "Titan", "Atlas", "Orion", "Nebula",
];

// How often an easy bot makes a random legal move instead of a sensible one.
const EASY_RANDOM_RATE = 0.3;

/*
  Difficulty levels
  - easy:   plays its lowest cards, but 30% of the time makes a random legal move.
  - medium: plays low, keeps pairs/triples together, saves 2s for the end of the round.
  - hard:   looks ahead. For each legal move (including passing) it deals the
            cards it can't see to the opponents at random, plays the round out,
            and keeps the move that finishes best on average (models/botSearch.js).
            Its first guess, and the tie-breaker, is medium play plus: counting
            cards to spot sets nobody can beat, planning its way out with them,
            and blocking opponents who are about to go out.
            In simulation (1 hard vs 3 medium, 4 players) it is President about
            twice as often as chance.
  Bots only use what a player at the table could know: their own hand, the cards
  played so far this round, every player's card count, and who has passed.
*/
// Switches for the hard bot's strategies (tuned by simulation).
const HARD = { block: true, endgame: true, saveBoss: true };

// Look-ahead effort per move.
const SEARCH = { samples: 80, budgetMs: 150 };

class BotPlayer extends Player {
  static HARD = HARD;
  static SEARCH = SEARCH;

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
          choice =
            Math.random() < EASY_RANDOM_RATE
              ? options[Math.floor(Math.random() * options.length)]
              : this.lowest(options);
          break;
        case "hard":
          choice = this.searchHard(options, trick, leading);
          break;
        default:
          choice = this.chooseMedium(options, trick, leading);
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

  // How long to "think" before moving, in ms. Quick when there's nothing to
  // decide, slower when there are real choices.
  thinkTime(trick) {
    const choices = this.getPlayableSets(trick).length;
    const base = choices === 0 ? 500 : choices === 1 ? 800 : 1000 + Math.min(choices, 6) * 120;
    return base + Math.floor(Math.random() * 600);
  }

  // All legal plays, using the trick's own validation.
  getPlayableSets(trick) {
    const sets = [];
    for (const cards of Object.values(this.groups())) {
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

  // ---------- Shared helpers ----------

  groups() {
    const byRank = {};
    for (const card of this.hand) (byRank[card.rank] = byRank[card.rank] || []).push(card);
    return byRank;
  }

  isWild(set, trick) {
    return set.length === 1 && isTwoOfHearts(set[0]) && (!trick || trick.options.twoOfHeartsClears);
  }

  // How many cards of this rank the bot holds (to avoid breaking up sets).
  groupSize(rank) {
    return this.hand.filter((c) => c.rank === rank).length;
  }

  isIntact(set) {
    return set.length === this.groupSize(set[0].rank);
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

  // ---------- Medium ----------

  chooseMedium(sets, trick, leading) {
    const normal = sets.filter((s) => !this.isWild(s, trick));
    const wild = sets.find((s) => this.isWild(s, trick));

    const finishing = sets.find((s) => s.length === this.hand.length);
    if (finishing) return finishing;

    if (leading) {
      // Lead the largest low group to shed cards fast; keep 2s for later.
      const full = normal.filter((s) => this.isIntact(s));
      const pool = full.length ? full : normal;
      const nonTwos = pool.filter((s) => s[0].rank !== "2");
      const candidates = nonTwos.length ? nonTwos : pool;
      if (!candidates.length) return wild || null;
      return [...candidates].sort(
        (a, b) => b.length - a.length || rankValue(a[0].rank) - rankValue(b[0].rank)
      )[0];
    }

    // Matching skips the next player; take it with low/mid cards.
    const lastRank = trick.lastPlayedCards[0].rank;
    if (trick.options.matchSkips) {
      const match = normal.find(
        (s) => s[0].rank === lastRank && rankValue(lastRank) < rankValue("Ace")
      );
      if (match) return match;
    }

    const intact = normal.filter((s) => this.isIntact(s));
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

  // ---------- Hard ----------

  // Cards of each rank that are neither in this bot's hand nor played this round.
  unseenCounts(trick) {
    const counts = Object.fromEntries(RANK_ORDER.map((r) => [r, 4]));
    let twoHeartsOut = trick.options.twoOfHeartsClears;
    const remove = (c) => {
      counts[c.rank] -= 1;
      if (isTwoOfHearts(c)) twoHeartsOut = false;
    };
    this.hand.forEach(remove);
    trick.playedCards.forEach((p) => p.cards.forEach(remove));
    return { counts, twoHeartsOut };
  }

  // Can no opponent beat (or cover) this set? Cautious: assumes the unseen cards
  // could all be in one opponent's hand.
  isBoss(set, trick, unseen) {
    if (this.isWild(set, trick)) return true;
    if (unseen.twoHeartsOut) return false;
    const value = rankValue(set[0].rank);
    const from = trick.options.matchSkips ? value : value + 1;
    for (let v = from; v < RANK_ORDER.length; v++) {
      if (unseen.counts[RANK_ORDER[v]] >= set.length) return false;
    }
    return true;
  }

  // The fewest cards any opponent still holds.
  threat(trick) {
    const counts = trick.activePlayers.filter((p) => p.id !== this.id).map((p) => p.hand.length);
    return counts.length ? Math.min(...counts) : Infinity;
  }

  // The hand split into whole groups (one per rank), lowest first, with the
  // 2 of Hearts as its own group when it's wild.
  handGroups(trick) {
    const wild = trick.options.twoOfHeartsClears && this.hand.find(isTwoOfHearts);
    const out = [];
    for (const cards of Object.values(this.groups())) {
      const normal = cards.filter((c) => c !== wild);
      if (normal.length) out.push(normal);
    }
    if (wild) out.push([wild]);
    return this.sortByRank(out);
  }

  // Hard: try each legal move against random guesses of the opponents' hands and
  // keep the one that finishes best. The rule-based choice goes first so it wins ties.
  searchHard(sets, trick, leading) {
    const preferred = this.chooseHard(sets, trick, leading);
    const candidates = [preferred, ...sets.filter((s) => s !== preferred)];
    if (!leading && preferred !== null) candidates.push(null);
    return searchMove(this, trick, candidates, (id) => new BotPlayer(id, "", "medium"), SEARCH);
  }

  // Rule-based hard play: medium, with extra judgement layered on top.
  chooseHard(sets, trick, leading) {
    const unseen = this.unseenCounts(trick);
    const boss = (s) => this.isBoss(s, trick, unseen);
    const normal = sets.filter((s) => !this.isWild(s, trick));
    const wild = sets.find((s) => this.isWild(s, trick));
    const threat = this.threat(trick);
    const groups = this.handGroups(trick);
    const weakGroups = groups.filter((g) => !boss(g));
    const asPlay = (g) => sets.find((s) => s.length === g.length && s[0].rank === g[0].rank);

    // Go out if we can.
    const finishing = sets.find((s) => s.length === this.hand.length);
    if (finishing) return finishing;

    // Endgame plan: if at most one group in hand can be beaten, play the
    // unbeatable ones first (each wins the lead back), then go out with the last.
    if (HARD.endgame && weakGroups.length <= 1) {
      if (leading) {
        const cash = groups.find((g) => boss(g) && asPlay(g));
        if (cash) return asPlay(cash);
      } else {
        const take = this.sortByRank(normal.filter((s) => boss(s) && this.isIntact(s)))[0];
        if (take) return take;
        if (wild) return wild;
      }
    }

    // Someone is about to go out: stop them.
    if (HARD.block && threat <= 2) {
      if (leading) {
        // Lead a set bigger than their hand so they can't follow.
        const tooBig = normal.filter((s) => s.length > threat && this.isIntact(s));
        if (tooBig.length) return this.sortByRank(tooBig)[0];
      } else {
        // Win the trick with the cheapest sure winner.
        const winners = normal.filter(boss);
        if (winners.length) return this.sortByRank(winners)[0];
        if (wild) return wild;
      }
    }

    // Leading: keep unbeatable groups for control, shed a beatable one instead.
    if (HARD.saveBoss && leading && weakGroups.length > 1) {
      const pool = weakGroups.map(asPlay).filter(Boolean).filter((s) => s[0].rank !== "2");
      if (pool.length) {
        return [...pool].sort(
          (a, b) => b.length - a.length || rankValue(a[0].rank) - rankValue(b[0].rank)
        )[0];
      }
    }

    return this.chooseMedium(sets, trick, leading);
  }
}

module.exports = BotPlayer;
