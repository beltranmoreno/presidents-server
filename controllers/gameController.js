// controllers/gameController.js
const crypto = require("crypto");
const BotPlayer = require("../models/BotPlayer");
const Game = require("../models/Game");
const Player = require("../models/Player");

const MAX_NAME_LENGTH = 20;
const BOT_DIFFICULTIES = ["easy", "medium", "hard"];

const fail = (error) => ({ success: false, error });

function cleanName(name) {
  if (typeof name !== "string") return "";
  return name.trim().replace(/\s+/g, " ").slice(0, MAX_NAME_LENGTH);
}

function isCard(c) {
  return c && typeof c.rank === "string" && typeof c.suit === "string";
}

class GameController {
  constructor() {
    this.games = new Map(); // code -> Game
  }

  newGameCode() {
    let code;
    do {
      code = crypto.randomBytes(3).toString("hex").toUpperCase();
    } while (this.games.has(code));
    return code;
  }

  getGame(code) {
    if (typeof code !== "string") return null;
    return this.games.get(code.trim().toUpperCase()) || null;
  }

  createGame({ numPlayers, numBots = 0, botDifficulty = "medium", options }) {
    numPlayers = Number(numPlayers);
    numBots = Number(numBots) || 0;
    if (!Number.isInteger(numPlayers) || numPlayers < 2 || numPlayers > 8) {
      return fail("Number of players must be between 2 and 8.");
    }
    // At least one seat must be left for the creator.
    if (!Number.isInteger(numBots) || numBots < 0 || numBots > numPlayers - 1) {
      return fail(`Number of bots must be between 0 and ${numPlayers - 1}.`);
    }
    if (!BOT_DIFFICULTIES.includes(botDifficulty)) botDifficulty = "medium";

    const code = this.newGameCode();
    const game = new Game(code, numPlayers, options);
    for (let i = 0; i < numBots; i++) {
      const bot = new BotPlayer(
        `bot-${code}-${i}`,
        BotPlayer.generateBotName(i),
        botDifficulty
      );
      game.addPlayer(bot);
    }
    this.games.set(code, game);
    return { success: true, game };
  }

  // Add a human player. Starts the round when the table is full.
  joinGame(code, name) {
    const game = this.getGame(code);
    if (!game) return fail("Game not found. Check the code and try again.");
    if (game.phase !== "waiting") return fail("This game has already started.");
    if (game.isFull) return fail("This game is full.");

    let displayName = cleanName(name);
    if (!displayName) return fail("Please enter a nickname.");
    const taken = new Set(game.players.map((p) => p.name.toLowerCase()));
    if (taken.has(displayName.toLowerCase())) {
      let n = 2;
      while (taken.has(`${displayName} ${n}`.toLowerCase())) n++;
      displayName = `${displayName} ${n}`;
    }

    const player = new Player(crypto.randomUUID(), displayName);
    game.addPlayer(player);
    if (game.isFull) game.startRound();
    return { success: true, game, player };
  }

  play(game, player, cards) {
    if (game.phase !== "playing") return fail("The round is not in progress.");
    if (!Array.isArray(cards) || !cards.every(isCard)) {
      return fail("Invalid cards.");
    }
    const result = game.trick.playCards(player, cards);
    if (result.action === "error") return fail(result.message);
    return { success: true, ...result };
  }

  pass(game, player) {
    if (game.phase !== "playing") return fail("The round is not in progress.");
    const result = game.trick.passTurn(player);
    if (result.action === "error") return fail(result.message);
    return { success: true, ...result };
  }

  // Server acts for the current player (bot move or turn timeout).
  actForCurrentPlayer(game) {
    if (game.phase !== "playing") return fail("The round is not in progress.");
    const player = game.trick.getCurrentPlayer();
    if (!player) return fail("No current player.");

    if (player.isBot) {
      const move = player.makeMove(game.trick);
      const result =
        move.action === "play"
          ? this.play(game, player, move.cards)
          : this.pass(game, player);
      if (result.success) return { ...result, actor: player };
      // A bot should never make an illegal move, but never stall the game.
      console.error(`Bot ${player.name} made an invalid move: ${result.error}`);
    }

    const result = game.trick.autoMove(player);
    if (result.action === "error") return fail(result.message);
    return { success: true, ...result, actor: player, timedOut: !player.isBot };
  }

  // Record a vote to play again (or for a rematch once a match is over); bots
  // always agree. Returns true if the next round started.
  votePlayAgain(game, player) {
    if (game.phase !== "round_over") return false;
    game.playAgainVotes.add(player.id);
    const ready = game.players.every(
      (p) => p.isBot || !p.connected || game.playAgainVotes.has(p.id)
    );
    if (ready) {
      if (game.matchResult) game.startRematch();
      game.startRound();
      return true;
    }
    return false;
  }

  deleteGame(code) {
    this.games.delete(code);
  }
}

module.exports = new GameController();
