// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const GameController = require("./controllers/gameController");

const ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "https://presidents-client-next.vercel.app",
  ...(process.env.CLIENT_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
];

const BOT_DELAY_MIN_MS = 900;
const BOT_DELAY_MAX_MS = 1800;
const DISCONNECTED_TURN_MS = 5000; // Auto-act quickly for players who left
const ABANDONED_GAME_MS = 10 * 60 * 1000; // Delete games with no humans connected

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: ALLOWED_ORIGINS, methods: ["GET", "POST"] },
});

app.use(cors({ origin: ALLOWED_ORIGINS, methods: ["GET", "POST"] }));
app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true }));

const turnTimers = new Map(); // gameCode -> timeout handle
const cleanupTimers = new Map(); // gameCode -> timeout handle

const reply = (cb) => (typeof cb === "function" ? cb : () => {});

// ---------- Broadcasting ----------

function broadcastState(game) {
  for (const p of game.players) {
    if (!p.isBot && p.socketId) {
      io.to(p.socketId).emit("gameState", game.stateFor(p.id));
    }
  }
}

function emitEvent(game, event) {
  io.to(game.code).emit("gameEvent", event);
}

const cardLabel = (cards) => {
  const suit = { Hearts: "♥", Diamonds: "♦", Clubs: "♣", Spades: "♠" };
  const rank = { Ace: "A", King: "K", Queen: "Q", Jack: "J" };
  return cards.map((c) => `${rank[c.rank] || c.rank}${suit[c.suit]}`).join(" ");
};

// Turn an action result into the events players see.
function eventsFor(game, result) {
  const events = [];
  const actor = result.actor;
  if (result.timedOut && actor) {
    events.push({
      type: "timeout",
      playerId: actor.id,
      message: `${actor.name} ran out of time and ${result.played ? `played ${cardLabel(result.played)}` : "passed"}.`,
    });
  }
  if (result.cleared && result.played) {
    const who = actor || result.trickWinner;
    events.push({
      type: "clear",
      playerId: who && who.id,
      message: `${who ? who.name : "Someone"} played the 2♥ and cleared the trick!`,
    });
  }
  if (result.skippedPlayer) {
    events.push({
      type: "skip",
      playerId: result.skippedPlayer.id,
      message: `${result.skippedPlayer.name} was skipped!`,
    });
  }
  for (const f of result.finishedPlayers || []) {
    events.push({
      type: "finish",
      playerId: f.id,
      message: `${f.name} is out: ${f.title}!`,
    });
  }
  if (result.trickWinner && !result.cleared && result.action !== "round_end") {
    const leader = game.trick && game.trick.getCurrentPlayer();
    const winner = result.trickWinner;
    events.push({
      type: "trick",
      playerId: winner.id,
      message:
        leader && leader.id !== winner.id
          ? `Everyone passed on ${winner.name}. ${leader.name} leads next.`
          : `Everyone passed. ${winner.name} wins the trick and leads.`,
    });
  }
  if (result.action === "round_end") {
    events.push({ type: "round_end", message: "The round is over!" });
  }
  return events;
}

// Call after any change to the game: reschedules the turn, then broadcasts.
function afterChange(game, result) {
  scheduleTurn(game);
  broadcastState(game);
  if (result) eventsFor(game, result).forEach((e) => emitEvent(game, e));
}

function announceRoundStart(game) {
  if (game.phase === "exchange") {
    const choosers = game.pendingExchanges().map((e) => `${e.to.name} (${e.to.title})`);
    emitEvent(game, {
      type: "exchange_start",
      message: `Round ${game.round}: card exchange. Waiting for ${choosers.join(" and ")} to choose cards to give back.`,
    });
    return;
  }
  const leader = game.trick.getCurrentPlayer();
  const reason = game.round === 1 ? "has the 3♣" : "is the Scum";
  emitEvent(game, {
    type: "round_start",
    message: `Round ${game.round}: ${leader.name} ${reason} and leads.`,
  });
}

// ---------- Turn scheduling (bots + turn timer) ----------

function clearTurnTimer(game) {
  const t = turnTimers.get(game.code);
  if (t) clearTimeout(t);
  turnTimers.delete(game.code);
  game.turnDeadline = null;
}

function scheduleExchangeTimer(game) {
  const choosers = game.pendingExchanges().map((e) => game.getPlayer(e.to.id));
  if (choosers.length === 0) return;
  let delay;
  if (choosers.some((p) => !p.connected)) delay = DISCONNECTED_TURN_MS;
  else if (game.options.turnSeconds > 0) delay = game.options.turnSeconds * 1000;
  else return;
  game.turnDeadline = Date.now() + delay;
  const round = game.round;
  turnTimers.set(
    game.code,
    setTimeout(() => {
      turnTimers.delete(game.code);
      if (!GameController.getGame(game.code) || game.phase !== "exchange" || game.round !== round) return;
      game.autoCompleteExchange();
      emitEvent(game, { type: "timeout", message: "Time's up: the lowest cards were given back automatically." });
      announceRoundStart(game);
      afterChange(game);
    }, delay)
  );
}

function scheduleTurn(game) {
  clearTurnTimer(game);
  if (game.phase === "exchange") return scheduleExchangeTimer(game);
  if (game.phase !== "playing" || !game.trick) return;
  const current = game.trick.getCurrentPlayer();
  if (!current) return;

  let delay;
  if (current.isBot) {
    delay = BOT_DELAY_MIN_MS + Math.floor(Math.random() * (BOT_DELAY_MAX_MS - BOT_DELAY_MIN_MS));
  } else if (!current.connected) {
    delay = DISCONNECTED_TURN_MS;
    game.turnDeadline = Date.now() + delay;
  } else if (game.options.turnSeconds > 0) {
    delay = game.options.turnSeconds * 1000;
    game.turnDeadline = Date.now() + delay;
  } else {
    return; // No timer: wait for the player.
  }

  const expectedId = current.id;
  const handle = setTimeout(() => {
    turnTimers.delete(game.code);
    if (!GameController.getGame(game.code)) return;
    const now = game.trick && game.trick.getCurrentPlayer();
    if (game.phase !== "playing" || !now || now.id !== expectedId) return;
    try {
      const result = GameController.actForCurrentPlayer(game);
      if (!result.success) {
        console.error(`[${game.code}] auto move failed: ${result.error}`);
        return;
      }
      afterChange(game, result);
    } catch (err) {
      console.error(`[${game.code}] auto move crashed:`, err);
    }
  }, delay);
  turnTimers.set(game.code, handle);
}

// ---------- Cleanup of abandoned games ----------

function checkAbandoned(game) {
  const anyone = game.players.some((p) => !p.isBot && p.connected);
  const pending = cleanupTimers.get(game.code);
  if (anyone) {
    if (pending) clearTimeout(pending);
    cleanupTimers.delete(game.code);
    return;
  }
  if (pending) return;
  cleanupTimers.set(
    game.code,
    setTimeout(() => {
      cleanupTimers.delete(game.code);
      if (game.players.some((p) => !p.isBot && p.connected)) return;
      clearTurnTimer(game);
      GameController.deleteGame(game.code);
      console.log(`[${game.code}] deleted abandoned game`);
    }, ABANDONED_GAME_MS)
  );
}

// ---------- Socket handlers ----------

function attach(socket, game, player) {
  // If this player was connected on another socket (old tab), detach it.
  if (player.socketId && player.socketId !== socket.id) {
    const old = io.sockets.sockets.get(player.socketId);
    if (old) {
      old.data = {};
      old.leave(game.code);
    }
  }
  player.socketId = socket.id;
  player.connected = true;
  socket.data = { gameCode: game.code, playerId: player.id };
  socket.join(game.code);
  checkAbandoned(game);
}

// Resolve the game and player behind this socket.
function seat(socket) {
  const { gameCode, playerId } = socket.data || {};
  const game = gameCode && GameController.getGame(gameCode);
  const player = game && game.getPlayer(playerId);
  if (!game || !player) return null;
  return { game, player };
}

io.on("connection", (socket) => {
  socket.on("createGame", (payload = {}, cb) => {
    cb = reply(cb);
    try {
      const created = GameController.createGame(payload);
      if (!created.success) return cb({ error: created.error });
      const joined = GameController.joinGame(created.game.code, payload.name);
      if (!joined.success) {
        GameController.deleteGame(created.game.code);
        return cb({ error: joined.error });
      }
      const { game, player } = joined;
      attach(socket, game, player);
      cb({ success: true, gameCode: game.code, playerId: player.id });
      if (game.phase === "playing") announceRoundStart(game);
      afterChange(game);
    } catch (err) {
      console.error("createGame failed:", err);
      cb({ error: "Could not create the game." });
    }
  });

  socket.on("joinGame", ({ name, gameCode } = {}, cb) => {
    cb = reply(cb);
    try {
      const joined = GameController.joinGame(gameCode, name);
      if (!joined.success) return cb({ error: joined.error });
      const { game, player } = joined;
      attach(socket, game, player);
      cb({ success: true, gameCode: game.code, playerId: player.id });
      if (game.phase === "playing") announceRoundStart(game);
      afterChange(game);
    } catch (err) {
      console.error("joinGame failed:", err);
      cb({ error: "Could not join the game." });
    }
  });

  // Called by the game page on load and after reconnecting.
  socket.on("rejoinGame", ({ gameCode, playerId } = {}, cb) => {
    cb = reply(cb);
    const game = GameController.getGame(gameCode);
    if (!game) return cb({ error: "This game no longer exists." });
    const player = game.getPlayer(playerId);
    if (!player || player.isBot) return cb({ error: "You are not part of this game." });

    const wasDisconnected = !player.connected;
    attach(socket, game, player);
    cb({ success: true });
    // Restore the normal turn timer if it was this player's (shortened) turn.
    const current = game.trick && game.trick.getCurrentPlayer();
    const choosing = game.phase === "exchange" && game.pendingExchanges().some((e) => e.to.id === player.id);
    if (wasDisconnected && ((game.phase === "playing" && current === player) || choosing)) scheduleTurn(game);
    if (wasDisconnected) broadcastState(game);
    else socket.emit("gameState", game.stateFor(player.id));
  });

  socket.on("playCard", ({ cards } = {}, cb) => {
    cb = reply(cb);
    const s = seat(socket);
    if (!s) return cb({ error: "You are not in a game." });
    const result = GameController.play(s.game, s.player, cards);
    if (!result.success) return cb({ error: result.error });
    cb({ success: true });
    afterChange(s.game, { ...result, actor: s.player });
  });

  // President / Vice President choosing which cards to give back.
  socket.on("exchangeCards", ({ cards } = {}, cb) => {
    cb = reply(cb);
    const s = seat(socket);
    if (!s) return cb({ error: "You are not in a game." });
    if (s.game.phase !== "exchange") return cb({ error: "There is no card exchange right now." });
    const result = s.game.chooseExchangeCards(s.player, cards);
    if (!result.success) return cb({ error: result.error });
    cb({ success: true });
    if (result.done) announceRoundStart(s.game);
    afterChange(s.game);
  });

  socket.on("passTurn", (_payload, cb) => {
    cb = reply(cb);
    const s = seat(socket);
    if (!s) return cb({ error: "You are not in a game." });
    const result = GameController.pass(s.game, s.player);
    if (!result.success) return cb({ error: result.error });
    cb({ success: true });
    afterChange(s.game, { ...result, actor: s.player });
  });

  socket.on("playAgain", (_payload, cb) => {
    cb = reply(cb);
    const s = seat(socket);
    if (!s) return cb({ error: "You are not in a game." });
    if (s.game.phase !== "round_over") return cb({ error: "The round is still in progress." });
    const started = GameController.votePlayAgain(s.game, s.player);
    cb({ success: true });
    if (started) announceRoundStart(s.game);
    afterChange(s.game);
  });

  socket.on("disconnect", () => {
    const s = seat(socket);
    if (!s || s.player.socketId !== socket.id) return;
    s.player.connected = false;
    s.player.socketId = null;
    checkAbandoned(s.game);
    // If it's their turn, shorten the timer so the table isn't stuck.
    const current = s.game.trick && s.game.trick.getCurrentPlayer();
    const choosing = s.game.phase === "exchange" && s.game.pendingExchanges().some((e) => e.to.id === s.player.id);
    if ((s.game.phase === "playing" && current === s.player) || choosing) scheduleTurn(s.game);
    broadcastState(s.game);
  });
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
