// api.js
// HTTP API for profiles, stats and friends. Every route needs a signed-in user
// (bearer token); friends need a real account, not a guest.
const express = require("express");
const { fromNodeHeaders } = require("better-auth/node");
const { publicUser, guestFromToken, deleteUser } = require("./auth");
const { statsFor, moveStats } = require("./db/stats");
const friends = require("./db/friends");

function createApi({ pool, auth, presence, notify }) {
  const router = express.Router();
  router.use(express.json());

  // Attach req.user or answer 401.
  router.use(async (req, res, next) => {
    try {
      const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
      if (!session) return res.status(401).json({ error: "Not signed in." });
      req.user = publicUser(session.user);
      next();
    } catch (err) {
      next(err);
    }
  });

  // Friends need a real account with a username (Google accounts pick one after signing in).
  const needAccount = (req, res, next) =>
    req.user.isGuest
      ? res.status(403).json({ error: "Create an account to add friends." })
      : !req.user.username
      ? res.status(403).json({ error: "Choose a username to add friends." })
      : next();

  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

  // After signing in some other way (Google popup), hand over the guest this browser
  // was playing as: its rounds move to the signed-in user and the guest is deleted.
  // Needs both tokens, so only that browser can do it.
  router.post(
    "/claim-guest",
    wrap(async (req, res) => {
      if (req.user.isGuest) return res.status(400).json({ error: "Sign in first." });
      const guest = await guestFromToken(auth, req.body?.guestToken);
      if (!guest || guest.id === req.user.id) return res.json({ moved: false });
      await moveStats(pool, guest.id, req.user.id);
      await deleteUser(auth, guest.id);
      res.json({ moved: true });
    })
  );

  router.get(
    "/me",
    wrap(async (req, res) => {
      const stats = await statsFor(pool, [req.user.id]);
      res.json({ user: req.user, stats: stats[req.user.id] });
    })
  );

  router.get(
    "/users/:username",
    wrap(async (req, res) => {
      const u = await friends.findByUsername(pool, req.params.username);
      if (!u || u.isAnonymous) return res.status(404).json({ error: "No player with that username." });
      const stats = await statsFor(pool, [u.id]);
      res.json({
        user: { id: u.id, name: u.name, username: u.displayUsername || u.username },
        stats: stats[u.id],
        friend: await friends.areFriends(pool, req.user.id, u.id),
      });
    })
  );

  // Friends with online status and stats, pending requests, and a leaderboard
  // of me + friends by average points.
  router.get(
    "/friends",
    needAccount,
    wrap(async (req, res) => {
      const list = await friends.listFriends(pool, req.user.id);
      const stats = await statsFor(pool, [req.user.id, ...list.friends.map((f) => f.id)]);
      const withStats = list.friends.map((f) => ({ ...f, online: presence.isOnline(f.id), stats: stats[f.id] }));
      const leaderboard = [{ ...req.user, me: true, stats: stats[req.user.id] }, ...withStats]
        .filter((p) => p.stats.rounds > 0)
        .sort((a, b) => b.stats.avgPoints - a.stats.avgPoints || b.stats.rounds - a.stats.rounds)
        .map((p) => ({ id: p.id, username: p.username, name: p.name, me: !!p.me, stats: p.stats }));
      res.json({ friends: withStats, incoming: list.incoming, outgoing: list.outgoing, leaderboard });
    })
  );

  router.post(
    "/friends/requests",
    needAccount,
    wrap(async (req, res) => {
      const result = await friends.requestFriend(pool, req.user.id, req.body?.username);
      if (!result.ok) return res.status(400).json({ error: result.error });
      notify(result.other.id, result.status === "accepted" ? "friendsChanged" : "friendRequest", {
        from: { id: req.user.id, name: req.user.name, username: req.user.username },
      });
      res.json({ status: result.status, friend: result.other });
    })
  );

  router.post(
    "/friends/:id/accept",
    needAccount,
    wrap(async (req, res) => {
      const ok = await friends.acceptFriend(pool, req.user.id, req.params.id);
      if (!ok) return res.status(404).json({ error: "No pending request from that player." });
      notify(req.params.id, "friendsChanged", { from: { id: req.user.id, name: req.user.name, username: req.user.username } });
      res.json({ status: "accepted" });
    })
  );

  router.delete(
    "/friends/:id",
    needAccount,
    wrap(async (req, res) => {
      const ok = await friends.removeFriend(pool, req.user.id, req.params.id);
      if (!ok) return res.status(404).json({ error: "Not found." });
      notify(req.params.id, "friendsChanged", {});
      res.json({ ok: true });
    })
  );

  router.use((err, _req, res, _next) => {
    console.error("API error:", err);
    res.status(500).json({ error: "Something went wrong." });
  });

  return router;
}

module.exports = { createApi };
