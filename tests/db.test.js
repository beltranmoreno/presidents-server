// Database-backed tests for stats and friends.
// Run with a throwaway database: TEST_DATABASE_URL=postgres://... npm test
// Skipped when TEST_DATABASE_URL isn't set. The tables are emptied first.
const test = require("node:test");
const assert = require("node:assert/strict");
const Presence = require("../presence");

const url = process.env.TEST_DATABASE_URL;
const skip = !url && "TEST_DATABASE_URL not set";

let pool;
let db;

async function addUser(id, username, { guest = false } = {}) {
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", username, "displayUsername", "isAnonymous")
     VALUES ($1, $2, $3, false, now(), now(), $4, $5, $6)`,
    [id, username || id, `${id}@test.invalid`, username && username.toLowerCase(), username, guest]
  );
}

// A finished game as the stats code sees it.
function fakeGame(results, round = 1) {
  const players = results.map(([id, userId]) => ({ id, userId, isBot: !userId, difficulty: "hard" }));
  return {
    code: "TEST01",
    round,
    options: {},
    players,
    getPlayer: (id) => players.find((p) => p.id === id),
    finishedPlayers: results.map(([id, , title], i) => ({ id, name: id, position: i + 1, title })),
  };
}

test.before(async () => {
  if (skip) return;
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: url });
  const { authOptions } = require("../auth");
  const { migrate } = require("../db/schema");
  await migrate(pool, authOptions({ pool, trustedOrigins: [] }));
  await pool.query(`TRUNCATE round_result, game_record, friendship, session, account, verification, "user" CASCADE`);
  db = { stats: require("../db/stats"), friends: require("../db/friends") };
  await addUser("u1", "Ana");
  await addUser("u2", "Ben");
  await addUser("u3", "Cy");
  await addUser("g1", null, { guest: true });
});

test.after(async () => {
  if (pool) await pool.end();
});

test("rounds are saved and add up to stats", { skip }, async () => {
  const game = fakeGame([["p1", "u1", "President"], ["b1", null, "Neutral"], ["p2", "u2", "Scum"]]);
  await db.stats.recordRound(pool, game);
  game.round = 2;
  game.finishedPlayers = fakeGame([["p2", "u2", "President"], ["p1", "u1", "Neutral"], ["b1", null, "Scum"]]).finishedPlayers;
  await db.stats.recordRound(pool, game);

  const s = await db.stats.statsFor(pool, ["u1", "u2", "u3"]);
  assert.equal(s.u1.rounds, 2);
  assert.equal(s.u1.games, 1);
  assert.equal(s.u1.points, 2);
  assert.equal(s.u1.titles.President, 1);
  assert.equal(s.u1.presidentRate, 50);
  assert.deepEqual(s.u1.streak, { title: "Neutral", count: 1 });
  assert.equal(s.u2.points, 0);
  assert.equal(s.u3.rounds, 0);

  const bots = await pool.query("SELECT is_bot, bot_level FROM round_result WHERE user_id IS NULL");
  assert.ok(bots.rows.every((r) => r.is_bot && r.bot_level === "hard"));
});

test("a guest's rounds move to their new account", { skip }, async () => {
  await db.stats.recordRound(pool, fakeGame([["p9", "g1", "President"], ["p3", "u3", "Scum"]]));
  await db.stats.moveStats(pool, "g1", "u3");
  const s = await db.stats.statsFor(pool, ["u3", "g1"]);
  assert.equal(s.u3.rounds, 2);
  assert.equal(s.u3.titles.President, 1);
  assert.equal(s.g1.rounds, 0);
});

test("friend requests: send, accept, list, remove", { skip }, async () => {
  const sent = await db.friends.requestFriend(pool, "u1", "BEN");
  assert.equal(sent.ok, true);
  assert.equal(sent.status, "pending");
  assert.equal((await db.friends.requestFriend(pool, "u1", "ben")).error, "Request already sent.");
  assert.equal((await db.friends.requestFriend(pool, "u1", "ana")).error, "That's you!");
  assert.equal((await db.friends.requestFriend(pool, "u1", "nobody")).ok, false);

  let ben = await db.friends.listFriends(pool, "u2");
  assert.deepEqual(ben.incoming.map((p) => p.username), ["Ana"]);
  assert.equal(await db.friends.areFriends(pool, "u1", "u2"), false);

  assert.equal(await db.friends.acceptFriend(pool, "u2", "u1"), true);
  assert.equal(await db.friends.areFriends(pool, "u2", "u1"), true);
  assert.deepEqual(await db.friends.friendIds(pool, "u1"), ["u2"]);
  assert.equal((await db.friends.requestFriend(pool, "u2", "ana")).error, "You're already friends.");

  assert.equal(await db.friends.removeFriend(pool, "u2", "u1"), true);
  ben = await db.friends.listFriends(pool, "u2");
  assert.equal(ben.friends.length, 0);
});

test("asking someone who already asked you accepts their request", { skip }, async () => {
  await db.friends.requestFriend(pool, "u3", "ana");
  const r = await db.friends.requestFriend(pool, "u1", "cy");
  assert.equal(r.status, "accepted");
  assert.equal(await db.friends.areFriends(pool, "u1", "u3"), true);
});

test("guests can't be added as friends", { skip }, async () => {
  await pool.query(`UPDATE "user" SET username = 'ghost' WHERE id = 'g1'`);
  const r = await db.friends.requestFriend(pool, "u1", "ghost");
  assert.equal(r.ok, false);
});

test("presence tracks users across several sockets", () => {
  const p = new Presence();
  assert.equal(p.add("u1", "s1"), true);
  assert.equal(p.add("u1", "s2"), false);
  assert.equal(p.isOnline("u1"), true);
  assert.equal(p.remove("u1", "s1"), false);
  assert.deepEqual(p.socketsOf("u1"), ["s2"]);
  assert.equal(p.remove("u1", "s2"), true);
  assert.equal(p.isOnline("u1"), false);
});
