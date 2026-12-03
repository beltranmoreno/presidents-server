// db/friends.js
// Friend requests and friendships. A pair has at most one row: 'pending' until
// the other person accepts, then 'accepted'.

const userFields = (alias) =>
  `${alias}.id, ${alias}.name, ${alias}.username, ${alias}."displayUsername" AS "displayUsername"`;

// Accepted friends plus pending requests either way.
async function listFriends(pool, userId) {
  const { rows } = await pool.query(
    `SELECT f.status, f.requester_id = $1 AS outgoing, f.created_at, ${userFields("u")}
       FROM friendship f
       JOIN "user" u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
      WHERE f.requester_id = $1 OR f.addressee_id = $1
      ORDER BY lower(coalesce(u."displayUsername", u.username, u.name))`,
    [userId]
  );
  const person = (r) => ({ id: r.id, name: r.name, username: r.displayUsername || r.username });
  return {
    friends: rows.filter((r) => r.status === "accepted").map(person),
    incoming: rows.filter((r) => r.status === "pending" && !r.outgoing).map(person),
    outgoing: rows.filter((r) => r.status === "pending" && r.outgoing).map(person),
  };
}

async function friendIds(pool, userId) {
  const { rows } = await pool.query(
    `SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS id
       FROM friendship
      WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)`,
    [userId]
  );
  return rows.map((r) => r.id);
}

async function areFriends(pool, a, b) {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM friendship
      WHERE status = 'accepted'
        AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))`,
    [a, b]
  );
  return rowCount > 0;
}

async function findByUsername(pool, username) {
  const { rows } = await pool.query(
    `SELECT ${userFields("u")}, u."isAnonymous" AS "isAnonymous" FROM "user" u WHERE u.username = lower($1)`,
    [String(username || "").trim()]
  );
  return rows[0] || null;
}

/**
 * Send a request to `username`. If they had already asked us, this accepts it.
 * @returns {{ ok: true, status: 'pending'|'accepted', other } | { ok: false, error }}
 */
async function requestFriend(pool, userId, username) {
  const other = await findByUsername(pool, username);
  if (!other || other.isAnonymous) return { ok: false, error: "No player with that username." };
  if (other.id === userId) return { ok: false, error: "That's you!" };

  const { rows } = await pool.query(
    `SELECT requester_id, status FROM friendship
      WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
    [userId, other.id]
  );
  const existing = rows[0];
  const summary = { id: other.id, name: other.name, username: other.displayUsername || other.username };
  if (existing?.status === "accepted") return { ok: false, error: "You're already friends." };
  if (existing && existing.requester_id === userId) return { ok: false, error: "Request already sent." };
  if (existing) {
    await acceptFriend(pool, userId, other.id);
    return { ok: true, status: "accepted", other: summary };
  }
  await pool.query(
    "INSERT INTO friendship (requester_id, addressee_id, status) VALUES ($1, $2, 'pending')",
    [userId, other.id]
  );
  return { ok: true, status: "pending", other: summary };
}

// Accept a request that `fromId` sent to `userId`.
async function acceptFriend(pool, userId, fromId) {
  const { rowCount } = await pool.query(
    `UPDATE friendship SET status = 'accepted'
      WHERE requester_id = $2 AND addressee_id = $1 AND status = 'pending'`,
    [userId, fromId]
  );
  return rowCount > 0;
}

// Unfriend, decline a request, or cancel one we sent.
async function removeFriend(pool, userId, otherId) {
  const { rowCount } = await pool.query(
    `DELETE FROM friendship
      WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
    [userId, otherId]
  );
  return rowCount > 0;
}

module.exports = { listFriends, friendIds, areFriends, findByUsername, requestFriend, acceptFriend, removeFriend };
