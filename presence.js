// presence.js
// Which signed-in users have at least one socket open, so friends can see who's
// online and receive invites.
class Presence {
  constructor() {
    this.sockets = new Map(); // userId -> Set<socketId>
  }

  // Returns true if this made the user come online.
  add(userId, socketId) {
    let set = this.sockets.get(userId);
    const first = !set;
    if (!set) this.sockets.set(userId, (set = new Set()));
    set.add(socketId);
    return first;
  }

  // Returns true if this made the user go offline.
  remove(userId, socketId) {
    const set = this.sockets.get(userId);
    if (!set) return false;
    set.delete(socketId);
    if (set.size) return false;
    this.sockets.delete(userId);
    return true;
  }

  isOnline(userId) {
    return this.sockets.has(userId);
  }

  socketsOf(userId) {
    return [...(this.sockets.get(userId) || [])];
  }
}

module.exports = Presence;
