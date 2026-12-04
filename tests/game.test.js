// Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const Game = require("../models/Game");
const Player = require("../models/Player");
const BotPlayer = require("../models/BotPlayer");
const Trick = require("../models/Trick");
const Card = require("../models/Card");
const { titleFor } = require("../models/rules");
const controller = require("../controllers/gameController");

const C = (rank, suit = "Clubs") => new Card(rank, suit);

// Build a game with fixed hands. The leader is seat 0 unless given.
function setup(hands, options = {}, leaderSeat = 0) {
  const game = new Game("TEST", hands.length, options);
  hands.forEach((hand, i) => {
    const p = new Player(`p${i}`, `P${i}`);
    p.hand = hand.map(([r, s]) => C(r, s));
    p.sortHand();
    game.players.push(p);
  });
  game.phase = "playing";
  game.round = 1;
  game.trick = new Trick(game, leaderSeat);
  const [a, b, c, d] = game.players;
  return { game, t: game.trick, a, b, c, d };
}

const filler = (n, rank = "King") =>
  ["Clubs", "Diamonds", "Spades", "Hearts"].slice(0, n).map((s) => [rank, s]);

test("rejects duplicate or missing cards", () => {
  const { t, a } = setup([[["5"], ["9"]], [["6"], ["7"]]]);
  assert.equal(t.playCards(a, [C("5"), C("5")]).action, "error");
  assert.equal(t.playCards(a, [C("Ace")]).action, "error");
  assert.equal(a.hand.length, 2);
});

test("leader cannot pass", () => {
  const { t, a } = setup([[["5"], ["9"]], [["6"], ["7"]]]);
  assert.equal(t.passTurn(a).action, "error");
});

test("trick ends when everyone else passes; winner leads", () => {
  const { t, a, b, c } = setup([
    [["5"], ["9"]],
    [["6"], ["7"]],
    [["8"], ["10"]],
  ]);
  t.playCards(a, [C("9")]);
  assert.equal(t.getCurrentPlayer(), b);
  t.passTurn(b);
  assert.equal(t.getCurrentPlayer(), c);
  const r = t.passTurn(c);
  assert.equal(r.action, "trick_won");
  assert.equal(t.getCurrentPlayer(), a);
  assert.ok(t.isLeading());
});

test("must match set size and play same-or-higher rank", () => {
  const { t, a, b } = setup([
    [["5", "Clubs"], ["5", "Hearts"], ["Ace"]],
    [["4", "Clubs"], ["4", "Hearts"], ["6", "Clubs"], ["King"]],
  ]);
  t.playCards(a, [C("5", "Clubs"), C("5", "Hearts")]);
  assert.equal(t.playCards(b, [C("King")]).action, "error");
  assert.equal(t.playCards(b, [C("4", "Clubs"), C("4", "Hearts")]).action, "error");
});

test("matching rank skips the next player", () => {
  const { t, a, b, c, d } = setup([
    [["7", "Clubs"], ["Ace"]],
    [["7", "Hearts"], ["King"]],
    [["8"], ["Queen"]],
    [["9"], ["Jack"]],
  ]);
  t.playCards(a, [C("7", "Clubs")]);
  const r = t.playCards(b, [C("7", "Hearts")]);
  assert.equal(r.skippedPlayer, c);
  assert.equal(t.getCurrentPlayer(), d);
});

test("match-skip back to the only other player wins the trick", () => {
  const { t, a, b } = setup([
    [["7", "Clubs"], ["Ace"]],
    [["7", "Hearts"], ["King"]],
  ]);
  t.playCards(a, [C("7", "Clubs")]);
  const r = t.playCards(b, [C("7", "Hearts")]);
  assert.equal(r.trickWinner, b);
  assert.equal(t.getCurrentPlayer(), b);
  assert.ok(t.isLeading());
});

test("with matchSkips off, equal rank is rejected", () => {
  const { t, a, b } = setup(
    [[["7", "Clubs"], ["Ace"]], [["7", "Hearts"], ["King"]]],
    { matchSkips: false }
  );
  t.playCards(a, [C("7", "Clubs")]);
  assert.equal(t.playCards(b, [C("7", "Hearts")]).action, "error");
});

test("by default a player who passed is out until the trick ends", () => {
  const { t, a, b, c } = setup([
    [["5"], ["9"], ["Ace"]],
    [["6"], ["7"], ["2"]],
    [["8"], ["10"], ["King"]],
  ]);
  t.playCards(a, [C("5")]);
  t.passTurn(b);
  t.playCards(c, [C("8")]);
  assert.equal(t.getCurrentPlayer(), a); // b is skipped
  t.playCards(a, [C("9")]);
  assert.equal(t.getCurrentPlayer(), c); // b still out
});

test("with re-entry on, a passed player gets another turn", () => {
  const { t, a, b, c } = setup(
    [
      [["5"], ["9"], ["Ace"]],
      [["6"], ["7"], ["2"]],
      [["8"], ["10"], ["King"]],
    ],
    { allowReentryAfterPass: true }
  );
  t.playCards(a, [C("5")]);
  t.passTurn(b);
  t.playCards(c, [C("8")]);
  t.playCards(a, [C("9")]);
  assert.equal(t.getCurrentPlayer(), b);
});

test("2 of Hearts beats a pair and clears the trick", () => {
  const { t, a, b, c } = setup([
    [["Ace", "Clubs"], ["Ace", "Spades"], ["3"]],
    [["2", "Hearts"], ["4"], ["5"]],
    [["8"], ["10"], ["King"]],
  ]);
  t.playCards(a, [C("Ace", "Clubs"), C("Ace", "Spades")]);
  const r = t.playCards(b, [C("2", "Hearts")]);
  assert.equal(r.cleared, true);
  assert.equal(t.getCurrentPlayer(), b);
  assert.ok(t.isLeading());
  assert.equal(c.hand.length, 3);
});

test("2 of Hearts has no special power when the option is off", () => {
  const { t, a, b } = setup(
    [
      [["Ace", "Clubs"], ["Ace", "Spades"], ["3"]],
      [["2", "Hearts"], ["4"], ["5"]],
    ],
    { twoOfHeartsClears: false }
  );
  t.playCards(a, [C("Ace", "Clubs"), C("Ace", "Spades")]);
  assert.equal(t.playCards(b, [C("2", "Hearts")]).action, "error");
});

test("when the trick winner has gone out, the next player clockwise leads", () => {
  const { t, a, b, c } = setup([
    [["Ace"]],
    [["6"], ["7"]],
    [["8"], ["10"]],
  ]);
  const r = t.playCards(a, [C("Ace")]);
  assert.equal(r.finishedPlayers[0].title, "President");
  assert.equal(t.getCurrentPlayer(), b);
  t.passTurn(b);
  const r2 = t.passTurn(c);
  assert.equal(r2.action, "trick_won");
  assert.equal(t.getCurrentPlayer(), b);
  assert.ok(t.isLeading());
});

test("round ends when one player is left, with correct titles", () => {
  const { game, t, a, b } = setup([[["Ace"]], [["6"], ["7"]]]);
  const r = t.playCards(a, [C("Ace")]);
  assert.equal(r.action, "round_end");
  assert.deepEqual(
    game.finishedPlayers.map((f) => [f.id, f.title]),
    [["p0", "President"], ["p1", "Scum"]]
  );
  assert.equal(game.phase, "round_over");
  assert.deepEqual(game.leaderboard.p1.results, ["Scum"]);
});

test("titles by table size", () => {
  const titles = (n) => Array.from({ length: n }, (_, i) => titleFor(i + 1, n));
  assert.deepEqual(titles(2), ["President", "Scum"]);
  assert.deepEqual(titles(3), ["President", "Neutral", "Scum"]);
  assert.deepEqual(titles(4), ["President", "Vice President", "Vice Scum", "Scum"]);
  assert.deepEqual(titles(5), ["President", "Vice President", "Neutral", "Vice Scum", "Scum"]);
});

test("3 of Clubs leads round 1; Scum leads later with card exchange", () => {
  const game = new Game("X", 4, {});
  for (let i = 0; i < 4; i++) game.players.push(new Player(`p${i}`, `P${i}`));
  game.startRound();
  const leader = game.trick.getCurrentPlayer();
  assert.ok(leader.hand.some((c) => c.rank === "3" && c.suit === "Clubs"));

  game.previousTitles = { p0: "President", p1: "Vice President", p2: "Vice Scum", p3: "Scum" };
  game.startRound();
  assert.equal(game.trick.getCurrentPlayer().id, "p3");
  assert.equal(game.exchanges.length, 2);
  const [main, vice] = game.exchanges;
  assert.equal(main.given.length, 2);
  assert.equal(vice.given.length, 1);
  // President ends up with the best cards Scum had.
  const p0 = game.getPlayer("p0");
  main.given.forEach((c) => assert.ok(p0.hasCard(c)));
  assert.equal(game.players.reduce((n, p) => n + p.hand.length, 0), 52);
  // Other players don't see which cards were exchanged.
  assert.equal(game.stateFor("p1").exchanges[0].given, 2);
  assert.equal(game.stateFor("p1").exchanges[0].returned, 2);
  assert.equal(game.phase, "playing");
  assert.ok(Array.isArray(game.stateFor("p0").exchanges[0].given));
});

test("manual exchange: President and VP choose cards to give back", () => {
  const game = new Game("X", 4, { chooseExchangeCards: true, turnSeconds: 0 });
  for (let i = 0; i < 4; i++) game.players.push(new Player(`p${i}`, `P${i}`));
  game.previousTitles = { p0: "President", p1: "Vice President", p2: "Vice Scum", p3: "Scum" };
  game.startRound();
  assert.equal(game.phase, "exchange");
  assert.equal(game.trick, null);

  const [pres, vp, vscum, scum] = game.players;
  // Scum and Vice Scum's best cards moved automatically.
  assert.equal(pres.hand.length, 15);
  assert.equal(scum.hand.length, 11);
  assert.equal(vp.hand.length, 14);
  assert.deepEqual(game.stateFor("p0").pendingExchange, { count: 2, to: game.exchanges[0].from });
  assert.equal(game.stateFor("p3").pendingExchange, null);

  // Wrong count / someone else's turn to choose.
  assert.equal(game.chooseExchangeCards(pres, [pres.hand[0]]).success, false);
  assert.equal(game.chooseExchangeCards(scum, scum.hand.slice(0, 2)).success, false);

  // President gives away their two highest cards (any cards are allowed).
  const gift = pres.hand.slice(-2).map((c) => ({ rank: c.rank, suit: c.suit }));
  assert.equal(game.chooseExchangeCards(pres, gift).done, false);
  gift.forEach((c) => assert.ok(scum.hasCard(c)));
  assert.equal(game.phase, "exchange");

  assert.equal(game.chooseExchangeCards(vp, [vp.hand[3]]).done, true);
  assert.equal(game.phase, "playing");
  assert.equal(game.trick.getCurrentPlayer(), scum);
  assert.ok(game.players.every((p) => p.hand.length === 13));
});

test("manual exchange times out to the lowest cards; bots choose instantly", () => {
  const game = new Game("X", 4, { chooseExchangeCards: true });
  game.players.push(new BotPlayer("p0", "B0"));
  for (let i = 1; i < 4; i++) game.players.push(new Player(`p${i}`, `P${i}`));
  game.previousTitles = { p0: "President", p1: "Vice President", p2: "Vice Scum", p3: "Scum" };
  game.startRound();
  assert.equal(game.pendingExchanges().length, 1); // only the human VP is left
  game.autoCompleteExchange();
  assert.equal(game.phase, "playing");
});

test("state only exposes the viewer's hand", () => {
  const { game } = setup([[["5"], ["9"]], [["6"], ["7"]]]);
  const s = game.stateFor("p0");
  assert.equal(s.myHand.length, 2);
  assert.ok(s.players.every((p) => !("hand" in p)));
  assert.equal(s.players[1].cardCount, 2);
});

test("controller: bots cannot fill every seat; duplicate names get a suffix", () => {
  assert.equal(controller.createGame({ numPlayers: 3, numBots: 3 }).success, false);
  const { game } = controller.createGame({ numPlayers: 3, numBots: 0 });
  controller.joinGame(game.code, "Sam");
  const r = controller.joinGame(game.code, "sam");
  assert.equal(r.player.name, "sam 2");
  controller.joinGame(game.code, "Kim");
  // Full: the round is dealt after a short countdown, not straight away.
  assert.equal(game.phase, "waiting");
  assert.ok(game.stateFor(game.players[0].id).startsIn > 0);
  assert.equal(controller.joinGame(game.code, "Late").success, false);
  assert.equal(controller.startIfReady(game), true);
  assert.equal(game.phase, "playing");
  assert.equal(game.stateFor(game.players[0].id).startsIn, null);
  assert.equal(controller.startIfReady(game), false);
  controller.deleteGame(game.code);
});

test("going out clears the pile when the house rule is on; the next player still in leads", () => {
  const { t, a, b, c } = setup(
    [
      [["6"], ["9"]],
      [["Ace"]],
      [["King"], ["3"]],
    ],
    { goingOutClears: true }
  );
  t.playCards(a, [C("9")]);
  const r = t.playCards(b, [C("Ace")]);
  assert.equal(r.outCleared, true);
  assert.equal(r.finishedPlayers[0].title, "President");
  assert.equal(r.trickWinner, b);
  assert.ok(t.isLeading(), "the pile is cleared");
  assert.equal(t.getCurrentPlayer(), c, "next player still in leads");
  assert.equal(c.hand.length, 2, "nobody got to answer the last card");
});

test("going out does not clear the pile by default", () => {
  const { t, a, b, c } = setup([
    [["6"], ["9"]],
    [["Ace"]],
    [["King"], ["3"]],
  ]);
  t.playCards(a, [C("9")]);
  const r = t.playCards(b, [C("Ace")]);
  assert.ok(!r.outCleared);
  assert.equal(t.isLeading(), false);
  assert.equal(t.getCurrentPlayer(), c, "the others still answer");
});

test("with going out clears, a matching last card does not skip anyone first", () => {
  const { t, a, b, c } = setup(
    [
      [["9", "Spades"], ["4"]],
      [["9", "Hearts"]],
      [["King"], ["3"]],
    ],
    { goingOutClears: true }
  );
  t.playCards(a, [C("9", "Spades")]);
  const r = t.playCards(b, [C("9", "Hearts")]);
  assert.equal(r.skippedPlayer, null);
  assert.equal(t.getCurrentPlayer(), c);
  assert.ok(t.isLeading());
});

test("going out with the 2 of Hearts reports a 2-of-Hearts clear, not a going-out clear", () => {
  const { t, a, b, c } = setup(
    [
      [["Ace", "Clubs"], ["4"]],
      [["2", "Hearts"]],
      [["King"], ["3"]],
    ],
    { goingOutClears: true }
  );
  t.playCards(a, [C("Ace", "Clubs")]);
  const r = t.playCards(b, [C("2", "Hearts")]);
  assert.equal(r.cleared, true);
  assert.equal(r.outCleared, false);
  assert.equal(t.getCurrentPlayer(), c);
});

test("sanitizeOptions keeps goingOutClears only as a boolean", () => {
  const { sanitizeOptions } = require("../models/rules");
  assert.equal(sanitizeOptions({}).goingOutClears, false);
  assert.equal(sanitizeOptions({ goingOutClears: true }).goingOutClears, true);
  assert.equal(sanitizeOptions({ goingOutClears: "yes" }).goingOutClears, false);
});

// Play a whole round with bots taking every turn.
function playRoundWithBots(game) {
  game.startRound();
  let steps = 0;
  while (game.phase === "playing") {
    assert.ok(controller.actForCurrentPlayer(game).success);
    assert.ok(++steps < 2000);
  }
}

function botTable(n, options) {
  const game = new Game("MATCH", n, options);
  for (let i = 0; i < n; i++) game.players.push(new BotPlayer(`b${i}`, `B${i}`, "easy"));
  return game;
}

test("a rounds match ends after the chosen number of rounds, with a winner on top", () => {
  const game = botTable(3, { matchType: "rounds", matchTarget: 3 });
  playRoundWithBots(game);
  playRoundWithBots(game);
  assert.equal(game.matchResult, null);
  assert.equal(game.stateFor("b0").match.over, false);
  playRoundWithBots(game);
  const m = game.matchResult;
  assert.ok(m);
  assert.equal(m.rounds, 3);
  assert.equal(m.standings[0].id, m.winnerId);
  for (let i = 1; i < m.standings.length; i++) {
    assert.ok(m.standings[i - 1].points >= m.standings[i].points, "sorted by points");
  }
  const state = game.stateFor("b0");
  assert.equal(state.match.over, true);
  assert.equal(state.match.winnerId, m.winnerId);
});

test("a points match ends as soon as someone reaches the target", () => {
  const game = botTable(2, { matchType: "points", matchTarget: 4 });
  // Two players: President +2, Scum -2, so someone gets to 4 within a few rounds.
  let rounds = 0;
  while (!game.matchResult) {
    playRoundWithBots(game);
    assert.ok(++rounds < 100);
  }
  const [first, second] = game.matchResult.standings;
  assert.ok(first.points >= 4, "the winner reached the target");
  assert.ok(second.points < 4, "with two players only one can reach it (+2 / -2 per round)");
  assert.equal(game.matchResult.rounds, rounds);
});

test("voting after a match starts a rematch from zero", () => {
  const game = botTable(2, { matchType: "rounds", matchTarget: 2 });
  game.players.push(Object.assign(new Player("h", "Human"), { connected: true }));
  game.numPlayers = 3;
  playRoundWithBots(game);
  // The human's turns are played by the server too (timeouts) in this helper.
  playRoundWithBots(game);
  assert.ok(game.matchResult);
  assert.equal(controller.votePlayAgain(game, game.getPlayer("h")), true);
  assert.equal(game.matchResult, null);
  assert.equal(game.matchNumber, 2);
  assert.equal(game.round, 1);
  assert.deepEqual(game.leaderboard, {});
  assert.equal(game.phase, "playing", "no card exchange in a new match's first round");
});

test("endless games never end a match", () => {
  const game = botTable(2, {});
  for (let i = 0; i < 4; i++) playRoundWithBots(game);
  assert.equal(game.matchResult, null);
  assert.equal(game.stateFor("b0").match, null);
});

test("sanitizeOptions keeps match settings within limits", () => {
  const { sanitizeOptions } = require("../models/rules");
  assert.deepEqual(
    [sanitizeOptions({ matchType: "rounds", matchTarget: 5 }).matchType, sanitizeOptions({ matchType: "rounds", matchTarget: 5 }).matchTarget],
    ["rounds", 5]
  );
  assert.equal(sanitizeOptions({ matchType: "rounds", matchTarget: 999 }).matchTarget, 20);
  assert.equal(sanitizeOptions({ matchType: "points", matchTarget: 1 }).matchTarget, 3);
  assert.equal(sanitizeOptions({ matchType: "forever", matchTarget: 5 }).matchType, "endless");
});

// Play many full rounds with bots only, using every rule combination, and check
// the game always finishes and no cards are lost or duplicated.
test("simulated bot games always finish cleanly", () => {
  // Keep the hard bot's look-ahead light here; this test is about correctness.
  const saved = { ...BotPlayer.SEARCH };
  Object.assign(BotPlayer.SEARCH, { samples: 3 });
  const difficulties = ["easy", "medium", "hard"];
  let rounds = 0;
  for (let players = 2; players <= 8; players++) {
    for (const reentry of [false, true]) {
      for (const matchSkips of [false, true]) {
        for (const two of [false, true]) {
          const game = new Game("SIM", players, {
            allowReentryAfterPass: reentry,
            matchSkips,
            twoOfHeartsClears: two,
            // Alternate the going-out rule so both paths get played.
            goingOutClears: (players + Number(reentry) + Number(matchSkips) + Number(two)) % 2 === 0,
          });
          for (let i = 0; i < players; i++) {
            game.players.push(new BotPlayer(`b${i}`, `B${i}`, difficulties[i % 3]));
          }
          for (let round = 0; round < 6; round++) {
            game.startRound();
            let steps = 0;
            while (game.phase === "playing") {
              const r = controller.actForCurrentPlayer(game);
              assert.ok(r.success, r.error);
              const inHands = game.players.reduce((n, p) => n + p.hand.length, 0);
              const played = game.trick.playedCards.reduce((n, p) => n + p.cards.length, 0);
              assert.equal(inHands + played, 52);
              assert.ok(++steps < 2000, "round did not finish");
            }
            assert.equal(game.finishedPlayers.length, players);
            assert.equal(new Set(game.finishedPlayers.map((f) => f.id)).size, players);
            rounds++;
          }
        }
      }
    }
  }
  assert.ok(rounds > 300);
  Object.assign(BotPlayer.SEARCH, saved);
});

// Put a bot in seat 0 of a fixed deal.
function withBot(hands, difficulty, options) {
  const ctx = setup(hands, options);
  const bot = new BotPlayer("p0", "Bot", difficulty);
  bot.hand = ctx.a.hand;
  ctx.game.players[0] = bot;
  return { ...ctx, bot };
}

test("hard bot cashes an unbeatable card before going out with its last one", () => {
  // The 2 of Hearts clears and wins the lead back; then the 5 goes out.
  const { t, bot } = withBot([[["5"], ["2", "Hearts"]], filler(4), filler(4, "Queen")], "hard");
  const move = bot.makeMove(t);
  assert.equal(move.action, "play");
  assert.deepEqual(move.cards.map((c) => `${c.rank}|${c.suit}`), ["2|Hearts"]);
});

test("hard bot leads a pair against an opponent holding one card", () => {
  const { t, bot } = withBot(
    [[["4"], ["4", "Spades"], ["9"], ["Jack"]], [["Ace", "Hearts"]], filler(4, "Queen")],
    "hard",
    { twoOfHeartsClears: false }
  );
  const move = bot.makeMove(t);
  assert.equal(move.action, "play");
  assert.equal(move.cards.length, 2);
});

test("bots take longer to think when they have choices", () => {
  const { t, bot } = withBot([[["5"], ["7"], ["9"], ["Jack"]], filler(4)], "hard");
  const many = bot.thinkTime(t);
  assert.ok(many >= 1000 && many < 2400, `got ${many}`);
});

test("after the round ends, the final play and leftover cards stay visible", () => {
  const { game, t, a } = setup([[["5"]], [["King"], ["Ace"]]]);
  t.playCards(a, [C("5")]);
  assert.equal(game.phase, "round_over");
  const state = game.stateFor("p0");
  assert.deepEqual(state.lastPlayedCards, [{ rank: "5", suit: "Clubs" }]);
  assert.equal(state.lastPlayedBy.id, "p0");
  assert.deepEqual(state.revealedHands, [
    { id: "p1", cards: [{ rank: "King", suit: "Clubs" }, { rank: "Ace", suit: "Clubs" }] },
  ]);
  assert.equal(state.currentPlayerId, null);
});

// ---------- Leaving mid-game ----------

test("leaving before the game starts frees the seat (and stops the countdown)", () => {
  const { game } = controller.createGame({ numPlayers: 2, numBots: 0 });
  const a = controller.joinGame(game.code, "Ana").player;
  controller.joinGame(game.code, "Ben");
  assert.ok(game.startsAt, "full: counting down");
  const r = controller.leave(game, a);
  assert.deepEqual(r, { removed: true });
  assert.equal(game.players.length, 1);
  assert.equal(game.startsAt, null);
  assert.equal(controller.startIfReady(game), false);
  controller.deleteGame(game.code);
});

test("leaving mid-round: a bot plays the seat, the round is marked, back from the next round", () => {
  const game = botTable(2, { matchType: "endless" });
  const h = Object.assign(new Player("h", "Human"), { connected: true });
  game.players.push(h);
  game.numPlayers = 3;
  game.startRound();
  const r = controller.leave(game, h);
  assert.equal(r.midRound, true);
  assert.equal(r.matchForfeit, false, "no match in endless games");
  assert.equal(h.standIn, true);
  assert.equal(h.leftRound, 1);
  assert.ok(h.leaveUnrecorded);
  assert.equal(game.stateFor("b0").players.find((p) => p.id === "h").standIn, true);
  // The bot finishes the round for them (with real moves, not timeouts).
  let steps = 0;
  while (game.phase === "playing") {
    const res = controller.actForCurrentPlayer(game);
    assert.ok(res.success);
    if (res.actor === h) assert.ok(res.standIn && !res.timedOut);
    assert.ok(++steps < 2000);
  }
  assert.equal(controller.leave(game, h).already, true, "leaving twice changes nothing");
  // Still away: the bot keeps the seat. Back: they take it at the next deal.
  game.startRound();
  assert.equal(h.standIn, true);
  h.connected = true;
  game.startRound();
  assert.equal(h.standIn, false);
});

test("leaving between rounds of an endless game costs nothing", () => {
  const game = botTable(2, { matchType: "endless" });
  const h = Object.assign(new Player("h", "Human"), { connected: true });
  game.players.push(h);
  game.numPlayers = 3;
  playRoundWithBots(game);
  assert.equal(game.phase, "round_over");
  const r = controller.leave(game, h);
  assert.equal(r.midRound, false);
  assert.equal(r.matchForfeit, false);
  assert.ok(!h.leaveUnrecorded);
  assert.equal(h.leftRound, null);
});

test("leaving a match forfeits it: listed last, can't win, even between rounds", () => {
  const game = botTable(2, { matchType: "rounds", matchTarget: 2 });
  const h = Object.assign(new Player("h", "Human"), { connected: true });
  game.players.push(h);
  game.numPlayers = 3;
  playRoundWithBots(game);
  // Give the human a commanding lead, then they leave between rounds.
  game.leaderboard.h.results = ["President", "President", "President"];
  const r = controller.leave(game, h);
  assert.equal(r.matchForfeit, true);
  assert.equal(r.midRound, false);
  assert.ok(h.leaveUnrecorded, "a forfeited match counts as a game left");
  const s = game.matchStandings();
  assert.equal(s[s.length - 1].id, "h");
  assert.equal(s[s.length - 1].forfeited, true);
  playRoundWithBots(game);
  assert.ok(game.matchResult);
  assert.notEqual(game.matchResult.winnerId, "h");
  // A rematch is a new match: the forfeit doesn't carry over.
  h.connected = true;
  game.startRematch();
  assert.equal(game.hasForfeited("h"), false);
});

test("a President who leaves during the card exchange gives back their lowest cards", () => {
  const game = botTable(2, { cardExchange: true, chooseExchangeCards: true });
  const h = Object.assign(new Player("h", "Human"), { connected: true });
  game.players.push(h);
  game.numPlayers = 3;
  playRoundWithBots(game);
  game.previousTitles = { h: "President", b0: "Neutral", b1: "Scum" };
  game.startRound();
  assert.equal(game.phase, "exchange");
  const r = controller.leave(game, h);
  assert.equal(r.exchangeDone, true);
  assert.equal(game.phase, "playing");
});
