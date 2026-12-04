// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { toNodeHandler } = require("better-auth/node");
const GameController = require("./controllers/gameController");
const { getPool } = require("./db/pool");
const { migrate } = require("./db/schema");
const { recordRound, recordLeave } = require("./db/stats");
const { profilesFor } = require("./db/cosmetics");
const { settleWeeks } = require("./db/weekly");
const { emoteFor } = require("./models/cosmetics");
const friendsDb = require("./db/friends");
const { authOptions, authFeatures, createAuth, userFromToken } = require("./auth");
const { createApi } = require("./api");
const Presence = require("./presence");

const ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "https://presidents-client-next.vercel.app",
  ...(process.env.CLIENT_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
];

const DISCONNECTED_TURN_MS = 2000; // Auto-act quickly for players who dropped
const STAND_IN_ERROR = "A bot is playing for you this round. You'll take your seat back next round.";
const GRACE_MS = 60 * 1000; // A dropped player has this long to come back before a bot takes their seat
const ABANDONED_GAME_MS = 10 * 60 * 1000; // Delete games with no humans connected
const EMOTE_COOLDOWN_MS = 1500; // per player
const SETTLE_WEEKS_MS = 60 * 60 * 1000; // award last week's medals (idempotent)

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: ALLOWED_ORIGINS, methods: ["GET", "POST"] },
});

app.use(
  cors({
    origin: ALLOWED_ORIGINS,
    methods: ["GET", "POST", "DELETE"],
    // The bearer plugin returns the session token in this header after sign-in.
    exposedHeaders: ["set-auth-token"],
  })
);
app.use(express.static("public"));
app.get("/health", (_req, res) =>
  res.json({ ok: true, accounts: !!auth, ...(auth ? authFeatures() : { google: false, passwordReset: false }) })
);

// ---------- Accounts (only when DATABASE_URL is set) ----------

const pool = getPool();
const authConfig = pool ? authOptions({ pool, trustedOrigins: ALLOWED_ORIGINS }) : null;
const auth = authConfig ? createAuth(authConfig) : null;
const presence = new Presence();

// After an account is deleted: unlink it from running games (so its seat keeps
// playing, uncredited) and from open sockets, and drop it from presence.
function forgetUser(userId) {
  for (const game of GameController.games.values()) {
    for (const p of game.players) {
      if (p.userId !== userId) continue;
      p.userId = null;
      p.cosmetics = null;
      p.unlocks = null;
      p.lastWeekRank = null;
    }
  }
  for (const id of presence.socketsOf(userId)) {
    const s = io.sockets.sockets.get(id);
    if (s) s.data.user = null;
    presence.remove(userId, id);
  }
}

// Load what the table shows about a seat's account: level, frame, card back and
// last week's medal. Rebroadcasts the game once loaded.
function loadSeatProfile(game, player) {
  const userId = player.userId;
  if (!pool || !userId) return;
  profilesFor(pool, [userId])
    .then((profiles) => {
      const prof = profiles[userId];
      if (player.userId !== userId || !prof) return;
      player.level = prof.level;
      player.cosmetics = { cardBack: prof.cosmetics.cardBack, frame: prof.cosmetics.frame };
      player.lastWeekRank = prof.badges.lastWeekRank;
      player.completion = prof.completion;
      player.unlocks = prof.ctx; // { level, bestWeekly }, for emotes
      broadcastState(game);
    })
    .catch((err) => console.error("loading a seat's profile failed:", err));
}

// A user changed what they have equipped: update their seats in running games.
function refreshUser(userId) {
  for (const game of GameController.games.values()) {
    for (const p of game.players) if (p.userId === userId) loadSeatProfile(game, p);
  }
}

// Send an event to every open socket of a user.
function notify(userId, event, payload) {
  for (const id of presence.socketsOf(userId)) io.to(id).emit(event, payload);
}

if (auth) {
  // Better Auth parses its own bodies, so it's mounted before any JSON parser.
  app.all("/api/auth/*", toNodeHandler(auth));
  app.use("/api", createApi({ pool, auth, presence, notify, onUserDeleted: forgetUser, onProfileChanged: refreshUser }));
} else {
  app.use("/api", (_req, res) => res.status(503).json({ error: "Accounts are not enabled on this server." }));
}

const turnTimers = new Map(); // gameCode -> timeout handle
const graceTimers = new Map(); // playerId -> timeout handle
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
  // Only for players at the table: a dropped player's quick moves aren't news.
  if (result.timedOut && actor && actor.connected) {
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
      cards: result.played.map((c) => ({ rank: c.rank, suit: c.suit })),
      message: `${who ? who.name : "Someone"} played the 2♥ and cleared the trick!`,
    });
  }
  if (result.outCleared && result.trickWinner) {
    const out = result.trickWinner; // the player who went out
    const leader = game.trick && game.trick.getCurrentPlayer();
    events.push({
      type: "clear",
      playerId: out.id,
      cards: (result.played || []).map((c) => ({ rank: c.rank, suit: c.suit })),
      message: `${out.name} went out and cleared the pile.${leader ? ` ${leader.name} leads.` : ""}`,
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
  if (result.trickWinner && !result.cleared && !result.outCleared && result.action !== "round_end") {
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
    const m = game.matchResult;
    events.push(
      m
        ? { type: "match_end", playerId: m.winnerId, message: `${m.winnerName} wins the match after ${m.rounds} rounds!` }
        : { type: "round_end", message: "The round is over!" }
    );
  }
  return events;
}

// Call after any change to the game: reschedules the turn, then broadcasts.
function afterChange(game, result) {
  scheduleTurn(game);
  broadcastState(game);
  if (result) eventsFor(game, result).forEach((e) => emitEvent(game, e));
  if (pool && result && result.action === "round_end") {
    recordRound(pool, game)
      .then((awards) => {
        // Tell each player what they earned (the results screen shows it, and levels up).
        for (const a of awards) {
          const p = game.getPlayer(a.playerId);
          if (!p) continue;
          p.level = a.after.level;
          if (p.unlocks) p.unlocks = { ...p.unlocks, level: a.after.level };
          if (p.socketId) {
            io.to(p.socketId).emit("xpAwarded", { xp: a.xp, breakdown: a.breakdown, before: a.before, after: a.after });
          }
          if (a.after.level > a.before.level) {
            emitEvent(game, { type: "level_up", message: `${p.name} reached level ${a.after.level}!`, playerId: p.id });
          }
        }
        if (awards.length) broadcastState(game);
      })
      .catch((err) => console.error(`[${game.code}] saving round failed:`, err));
  }
}

// "Round 3", "Round 3 of 5", or "Match 2 · Round 1".
function roundLabel(game) {
  const { matchType, matchTarget } = game.options;
  const round = matchType === "rounds" ? `Round ${game.round} of ${matchTarget}` : `Round ${game.round}`;
  return game.matchNumber > 1 ? `Match ${game.matchNumber} · ${round}` : round;
}

function announceRoundStart(game) {
  if (game.phase === "exchange") {
    const choosers = game.pendingExchanges().map((e) => `${e.to.name} (${e.to.title})`);
    emitEvent(game, {
      type: "exchange_start",
      message: `${roundLabel(game)}: card exchange. Waiting for ${choosers.join(" and ")} to choose cards to give back.`,
    });
    return;
  }
  const leader = game.trick.getCurrentPlayer();
  const reason = game.round === 1 ? "has the 3♣" : "is the Scum";
  emitEvent(game, {
    type: "round_start",
    message: `${roundLabel(game)}: ${leader.name} ${reason} and leads.`,
  });
}

// A full table: deal the first round once the countdown is over.
function scheduleStart(game) {
  if (!game.startsAt || game.phase !== "waiting") return;
  setTimeout(() => {
    if (!GameController.startIfReady(game)) return;
    announceRoundStart(game);
    afterChange(game);
  }, Math.max(0, game.startsAt - Date.now()));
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
    delay = current.thinkTime(game.trick);
  } else if (current.standIn) {
    delay = GameController.standInBrain(current).thinkTime(game.trick);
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

// ---------- Leaving mid-game ----------

const midGame = (game) => game.phase !== "waiting";

function clearGrace(player) {
  const t = graceTimers.get(player.id);
  if (t) clearTimeout(t);
  graceTimers.delete(player.id);
  player.graceUntil = null;
}

// A player dropped mid-game: hold their seat for GRACE_MS, then a bot takes it.
function startGrace(game, player) {
  if (!midGame(game) || player.standIn || graceTimers.has(player.id)) return;
  player.graceUntil = Date.now() + GRACE_MS;
  graceTimers.set(
    player.id,
    setTimeout(() => {
      graceTimers.delete(player.id);
      player.graceUntil = null;
      if (GameController.getGame(game.code) !== game || player.connected) return;
      leave(game, player, "dropped");
    }, GRACE_MS)
  );
}

// A player leaves (how: "left" pressed Leave, "dropped" didn't come back in time).
function leave(game, player, how) {
  clearGrace(player);
  const result = GameController.leave(game, player);
  if (result.already) return;
  if (result.removed) {
    broadcastState(game);
    return;
  }
  if (pool) recordLeave(pool, game, player).catch((err) => console.error(`[${game.code}] saving a leave failed:`, err));
  const why = how === "dropped" ? "lost connection" : "left";
  emitEvent(game, {
    type: "player_left",
    playerId: player.id,
    message: `${player.name} ${why}. A bot took their seat${result.matchForfeit ? " and they forfeit the match" : ""}.`,
  });
  if (result.exchangeDone) announceRoundStart(game);
  afterChange(game);
  checkAbandoned(game);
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
      old.data = { user: old.data.user };
      old.leave(game.code);
    }
  }
  player.socketId = socket.id;
  player.connected = true;
  // Results of this seat count towards the signed-in user's stats.
  if (!player.userId && socket.data.user) player.userId = socket.data.user.id;
  // Show the player's level, frame and card back at the table.
  if (player.userId && !player.level) loadSeatProfile(game, player);
  socket.data = { user: socket.data.user, gameCode: game.code, playerId: player.id };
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

// Who is behind this socket (null for clients without a session).
io.use(async (socket, next) => {
  socket.data = { user: await userFromToken(auth, socket.handshake.auth && socket.handshake.auth.token) };
  next();
});

// Tell a user's online friends when they come online or go offline.
async function announcePresence(userId, online) {
  try {
    for (const id of await friendsDb.friendIds(pool, userId)) notify(id, "presence", { userId, online });
  } catch (err) {
    console.error("presence update failed:", err);
  }
}

io.on("connection", (socket) => {
  const user = socket.data.user;
  if (user && presence.add(user.id, socket.id) && !user.isGuest) announcePresence(user.id, true);
  socket.on("disconnect", () => {
    if (user && presence.remove(user.id, socket.id) && !user.isGuest) announcePresence(user.id, false);
  });

  // Invite an online friend to the game this socket is waiting in.
  socket.on("inviteFriend", async ({ userId } = {}, cb) => {
    cb = reply(cb);
    try {
      const s = seat(socket);
      const user = socket.data.user; // cleared if the account was deleted
      if (!user || user.isGuest) return cb({ error: "Create an account to invite friends." });
      if (!s) return cb({ error: "You are not in a game." });
      if (s.game.phase !== "waiting" || s.game.isFull) return cb({ error: "This game has no open seats." });
      if (!(await friendsDb.areFriends(pool, user.id, userId))) return cb({ error: "You can only invite friends." });
      if (!presence.isOnline(userId)) return cb({ error: "They're offline right now." });
      notify(userId, "gameInvite", {
        from: { id: user.id, name: user.name, username: user.username },
        gameCode: s.game.code,
        seatsLeft: s.game.numPlayers - s.game.players.length,
      });
      cb({ success: true });
    } catch (err) {
      console.error("inviteFriend failed:", err);
      cb({ error: "Could not send the invite." });
    }
  });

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
      afterChange(game);
      scheduleStart(game);
    } catch (err) {
      console.error("createGame failed:", err);
      cb({ error: "Could not create the game." });
    }
  });

  socket.on("joinGame", ({ name, gameCode } = {}, cb) => {
    cb = reply(cb);
    try {
      // Coming back to a game you left (same account, guests included): your old seat.
      const existing = GameController.getGame(gameCode);
      const me = socket.data.user;
      const old =
        existing && me && existing.phase !== "waiting"
          ? existing.players.find((p) => !p.isBot && p.userId === me.id && !p.connected)
          : null;
      if (old) {
        clearGrace(old);
        attach(socket, existing, old);
        cb({ success: true, gameCode: existing.code, playerId: old.id });
        if (old.standIn) {
          emitEvent(existing, {
            type: "player_back",
            playerId: old.id,
            message: `${old.name} is back and takes their seat from the next round.`,
          });
        }
        afterChange(existing);
        return;
      }
      const joined = GameController.joinGame(gameCode, name);
      if (!joined.success) return cb({ error: joined.error });
      const { game, player } = joined;
      attach(socket, game, player);
      cb({ success: true, gameCode: game.code, playerId: player.id });
      afterChange(game);
      scheduleStart(game);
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
    clearGrace(player);
    attach(socket, game, player);
    cb({ success: true });
    if (wasDisconnected && player.standIn) {
      emitEvent(game, {
        type: "player_back",
        playerId: player.id,
        message: `${player.name} is back and takes their seat from the next round.`,
      });
    }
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
    if (s.player.standIn) return cb({ error: STAND_IN_ERROR });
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
    if (s.player.standIn) return cb({ error: STAND_IN_ERROR });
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
    if (s.player.standIn) return cb({ error: STAND_IN_ERROR });
    const result = GameController.pass(s.game, s.player);
    if (!result.success) return cb({ error: result.error });
    cb({ success: true });
    afterChange(s.game, { ...result, actor: s.player });
  });

  // Quick reactions at the table. Which ones you can send depends on your level.
  socket.on("emote", ({ id } = {}, cb) => {
    cb = reply(cb);
    const s = seat(socket);
    if (!s) return cb({ error: "You are not in a game." });
    const emote = emoteFor(id, s.player.unlocks || { level: s.player.level || 1 });
    if (!emote) return cb({ error: "You haven't unlocked that one yet." });
    const now = Date.now();
    if (now - (s.player.lastEmoteAt || 0) < EMOTE_COOLDOWN_MS) return cb({ error: "Slow down a little." });
    s.player.lastEmoteAt = now;
    io.to(s.game.code).emit("emote", { playerId: s.player.id, id: emote.id });
    cb({ success: true });
  });

  // The Leave button. Before the game starts it frees the seat; after, a bot
  // takes over (and leaving a round or a match in progress counts against you).
  socket.on("leaveGame", (_payload, cb) => {
    cb = reply(cb);
    const s = seat(socket);
    if (!s) return cb({ success: true });
    socket.leave(s.game.code);
    socket.data = { user: socket.data.user };
    s.player.connected = false;
    s.player.socketId = null;
    leave(s.game, s.player, "left");
    cb({ success: true });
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
    startGrace(s.game, s.player);
    checkAbandoned(s.game);
    // If it's their turn, shorten the timer so the table isn't stuck.
    const current = s.game.trick && s.game.trick.getCurrentPlayer();
    const choosing = s.game.phase === "exchange" && s.game.pendingExchanges().some((e) => e.to.id === s.player.id);
    if ((s.game.phase === "playing" && current === s.player) || choosing) scheduleTurn(s.game);
    broadcastState(s.game);
  });
});

const PORT = process.env.PORT || 4000;

async function start() {
  if (pool) {
    await migrate(pool, authConfig);
    console.log("Accounts enabled (database ready).");
    const settle = () => settleWeeks(pool).catch((err) => console.error("settling weekly awards failed:", err));
    await settle();
    setInterval(settle, SETTLE_WEEKS_MS).unref();
  } else {
    console.log("DATABASE_URL not set: accounts, stats and friends are disabled.");
  }
  server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
