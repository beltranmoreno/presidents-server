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

test("rounds award XP: stronger opponents, President streak, daily bonus, friends", { skip }, async () => {
  await addUser("u4", "Dee");
  await addUser("u5", "Eve");
  await addUser("g2", null, { guest: true });
  await db.friends.requestFriend(pool, "u4", "Eve");
  await db.friends.acceptFriend(pool, "u5", "u4");

  // A hard bot between them; the guest last.
  const game = fakeGame([["p4", "u4", "President"], ["b9", null, "Vice President"], ["p5", "u5", "Vice Scum"], ["pg", "g2", "Scum"]]);
  game.code = "XP0001";
  const first = await db.stats.recordRound(pool, game);
  const dee = first.find((a) => a.userId === "u4");
  const eve = first.find((a) => a.userId === "u5");
  // 10 round + 12 hard bot + 2×10 players + 15 President + 25 first today + 5 friend
  assert.equal(dee.xp, 87);
  assert.deepEqual(dee.before, { xp: 0, level: 1, into: 0, needed: 100 });
  // 10 round + 10 beat the guest + 25 first today + 5 friend
  assert.equal(eve.xp, 50);
  assert.equal(first.length, 3); // no award for the bot

  game.round = 2;
  const second = await db.stats.recordRound(pool, game);
  const dee2 = second.find((a) => a.userId === "u4");
  assert.ok(dee2.breakdown.some((b) => b.label === "President 2 in a row" && b.xp === 5));
  assert.ok(!dee2.breakdown.some((b) => b.label === "First round today"));
  assert.equal(dee2.xp, 87 - 25 + 5);
  assert.equal(dee2.before.level, 1);
  assert.equal(dee2.after.level, 2); // 87 + 67 = 154 ≥ 100

  const board = await db.stats.leaderboard(pool, { period: "all", me: "u5" });
  assert.equal(board.entries[0].id, "u4");
  assert.equal(board.entries[0].rank, 1);
  assert.equal(board.entries[0].level, 2);
  assert.ok(!board.entries.some((e) => e.id === "g2"), "guests stay off the leaderboard");
  assert.equal(board.me.id, "u5");

  const week = await db.stats.leaderboard(pool, { period: "week", onlyIds: ["u5", "u4"], me: "u5" });
  assert.deepEqual(week.entries.map((e) => e.id), ["u4", "u5"]);

  const progress = await db.stats.progressFor(pool, ["u4"]);
  assert.equal(progress.u4.xp, 154);
});

test("Vice President and Neutral seats earn their placement XP", { skip }, async () => {
  const game = fakeGame([["b1", null, "President"], ["p2", "u2", "Vice President"], ["p3", "u3", "Neutral"], ["p1", "u1", "Scum"]]);
  game.code = "XP0003";
  const awards = await db.stats.recordRound(pool, game);
  const by = Object.fromEntries(awards.map((a) => [a.userId, a.breakdown]));
  assert.ok(by.u2.some((b) => b.label === "Vice President" && b.xp === 8));
  assert.ok(by.u3.some((b) => b.label === "Neutral" && b.xp === 4));
  assert.ok(!by.u1.some((b) => b.label === "Scum"));
});

test("no XP for an account deleted mid-game", { skip }, async () => {
  await addUser("u6", "Fay");
  const game = fakeGame([["p6", "u6", "President"], ["p7", "u1", "Scum"]]);
  game.code = "XP0002";
  await pool.query(`DELETE FROM "user" WHERE id = 'u6'`);
  const awards = await db.stats.recordRound(pool, game);
  assert.deepEqual(awards.map((a) => a.userId), ["u1"]);
  const { rows } = await pool.query(`SELECT user_id, xp FROM round_result r JOIN game_record g ON g.id = r.game_id WHERE g.code = 'XP0002' ORDER BY position`);
  assert.deepEqual(rows, [{ user_id: null, xp: 0 }, { user_id: "u1", xp: 10 }]);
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
