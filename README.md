# Presidents Card Game | Server | Express, Node, Socket.IO

Game server for Presidents. The rules it enforces are in [RULES.md](./RULES.md).

## Scripts

- `npm run dev`: start with nodemon on port 4000 (`PORT` overrides).
- `npm start`: start the server.
- `npm test`: rule unit tests plus a bot-only simulation of a few hundred rounds. Database
  tests run too when `TEST_DATABASE_URL` points at an empty Postgres database (they're skipped otherwise).

Both scripts load `.env` if there is one (Node 22.12+). See [.env.example](./.env.example).

## Accounts, stats and friends

These need Postgres. Without `DATABASE_URL` the server still runs games, but `/api` returns 503
and nobody gets stats.

For local development, `docker compose up -d` starts one on port 5436 (see `docker-compose.yml`), and
`.env` gets `DATABASE_URL=postgres://presidents:presidents-dev@localhost:5436/presidents`.

- Every visitor gets a **guest** account automatically (Better Auth's anonymous plugin), so
  their rounds are recorded from the first game. Signing up (username, email, password) turns
  the guest into a real account; signing in to an existing account moves the guest's rounds into it.
- **Google sign-in** runs in a popup (`oauthPopup` plugin): the popup does the OAuth flow on this
  server's domain and posts the session token back to the client. The client then calls
  `POST /api/claim-guest` with its old guest token to move the guest's rounds. Google accounts
  start without a username and pick one on the profile page (friends need it). Signing in with
  Google to an email that already has a password account links the two.
- **Terms**: email sign-up must send `acceptTerms: true` (otherwise 400); the server stores the time in
  `user.termsAcceptedAt`. Google accounts accept on the profile page (`POST /api/accept-terms`).
  Friend routes need a username and accepted terms. Usernames can be checked live with
  `POST /api/auth/is-username-available`.
- **Password reset**: `POST /api/auth/request-password-reset` emails a link (through Resend) that
  lands on the client's `/reset-password?token=…`. Resetting signs the account out everywhere.
- Auth is token based, not cookies: the client stores the token from the `set-auth-token`
  response header and sends `Authorization: Bearer <token>` to the API and `auth: { token }`
  in the Socket.IO handshake.
- The tables are created on startup: Better Auth's own (`user`, `session`, `account`,
  `verification`) and ours (`game_record`, `round_result`, `friendship`). See `db/schema.js`.

### XP, levels and leaderboards

Every finished round earns XP for each player with an account (guests too; it moves with their
rounds when they sign up). The rules live in `models/xp.js`:

| | XP |
|---|---|
| Finish the round | 10 |
| Each opponent who finished below you | Hard bot 12, player 10, Medium bot 6, Easy bot 3 |
| Your title | President 15, Vice President 8, Neutral 4 |
| President several rounds in a row | +5 per round after the first, up to +25 |
| First round of the day (UTC) | 25 |
| A friend at the table | 5 |
| Win a match (rounds / points games) | 8 per round of the match, up to 100 |

Each level costs 50 XP more than the last (level 2 at 100 XP, 3 at 250, 4 at 450…). The XP and how it
was earned are stored per round (`round_result.xp`, `xp_detail`), and the player gets an `xpAwarded`
socket event. Leaderboards (all time, or this week from Monday 00:00 UTC; everyone or friends) only
include real accounts with a username.

### Weekly medals and unlocks

When a week ends, its top 3 by XP each get a medal (`weekly_award`). `db/weekly.js` settles finished
weeks on start and every hour; each week is settled once (`weekly_settled`). Last week's podium shows
a medal next to their seat at the table.

Levels and medals unlock cosmetics (`models/cosmetics.js`): card backs (shown to everyone on your
card-count badge), table felts (only you see yours), avatar frames (shown to everyone) and emotes
(sent at the table). Items with `weekly: 1` need a weekly win, `weekly: 3` a weekly podium. What a
player has equipped is in `user_cosmetic`; anything no longer unlocked falls back to the default.

### Matches

`options.matchType` is `endless` (default), `rounds` (`matchTarget` rounds, 2–20; most title points
wins) or `points` (first to `matchTarget` title points, 3–30). Title points: President +2, Vice
President +1, Neutral 0, Vice Scum −1, Scum −2; ties go to more Presidents, then the better finish
in the last round. When the round that decides it ends, `gameState.match.over` is true, a
`match_end` event names the winner, and the winner's XP includes "Won the match". `playAgain`
then starts a rematch: scores, titles and the round count start over, and it is saved as a new
game record (`game_record.winner_user_id` holds the winner).

### Environment

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres connection string. Leave unset to turn accounts off. |
| `DATABASE_SSL` | `true` when the database needs TLS (e.g. Railway's public URL). |
| `BETTER_AUTH_SECRET` | Random secret, `openssl rand -base64 32`. Required in production. |
| `BETTER_AUTH_URL` | This server's public URL. |
| `CLIENT_ORIGINS` | Extra allowed client origins, comma separated (localhost:3000 and the Vercel app are built in). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in. Unset hides the button. |
| `RESEND_API_KEY` | Sends password reset emails. Without it, development logs the link. |
| `EMAIL_FROM` | Sender, e.g. `Presidents <noreply@yourdomain.com>` (domain verified in Resend). |
| `NODE_ENV` | `production` when deployed. |

`GET /health` reports `{ accounts, google, passwordReset }` so the client only shows what's enabled.

### Google setup

1. Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID → Web application.
2. Authorized redirect URI: `<BETTER_AUTH_URL>/api/auth/callback/google`
   (e.g. `http://localhost:4000/api/auth/callback/google` for local development).
3. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### Resend setup

Create an API key, verify your sending domain, and set `RESEND_API_KEY` and `EMAIL_FROM`.

The client needs `NEXT_PUBLIC_BACKEND_URL` set to this server's URL.

### Deploying on Railway

1. Create a project with this repo as a service and add a **Postgres** database.
2. On the server service, set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}` (private network,
   no `DATABASE_SSL` needed), plus `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (the service's public
   domain), `NODE_ENV=production`, the Google and Resend variables, and `CLIENT_ORIGINS` if the
   client is on a custom domain. Add the production redirect URI to the Google OAuth client.
3. Railway sets `PORT`. Deploy; the first start creates the tables.
4. Point the client's `NEXT_PUBLIC_BACKEND_URL` at the service's domain.

### HTTP API

Better Auth's routes are under `/api/auth/*` (sign-up, sign-in, anonymous sign-in, get-session,
sign-out). Ours need a session and answer JSON (`{ error }` on failure):

| Route | |
|---|---|
| `GET /api/me` | `{ user, stats, progress, badges, cosmetics }`, progress = `{ xp, level, into, needed }`, badges = `{ gold, silver, bronze, best, lastWeekRank }`, cosmetics = `{ cardBack, felt, frame }`. `stats.matchesWon` counts match wins. |
| `POST /api/cosmetics` | `{ cardBack?, felt?, frame? }`: equip unlocked items → `{ cosmetics }`. |
| `GET /api/leaderboard` | `?period=all\|week&scope=global\|friends` → `{ entries: [{ rank, id, username, xp, rounds, level, badges }], me, lastWeek: [{ rank, id, username, xp }] }` |
| `POST /api/accept-terms` | Record that the signed-in account accepted the Terms and Privacy Policy (Google accounts do this after signing in). |
| `POST /api/delete-account` | `{ password }`, or `{ confirm: username }` for accounts without a password: deletes the account, its rounds, friendships and sessions. |
| `POST /api/claim-guest` | `{ guestToken }`: move that guest's rounds to the signed-in account and delete the guest. |
| `GET /api/users/:username` | Another player's public profile and stats. |
| `GET /api/friends` | `{ friends (with online, stats), incoming, outgoing, leaderboard }` |
| `POST /api/friends/requests` | `{ username }`: send a request (accepts theirs if they already asked). |
| `POST /api/friends/:id/accept` | Accept a request. |
| `DELETE /api/friends/:id` | Remove a friend, or decline / cancel a request. |

Guests, and accounts without a username, get 403 on the friend routes.

## Socket protocol

Players get a stable `playerId` when they create or join a game. The client keeps it
(sessionStorage) and sends `rejoinGame` whenever its socket (re)connects, so refreshes
and network drops don't lose the seat. After that, actions are tied to the socket and
don't need the game code.

### Client → server (all take an ack callback: `{ success }` or `{ error }`)

| Event | Payload | Ack |
|---|---|---|
| `createGame` | `{ name, numPlayers, numBots, botDifficulty, options }` | `{ gameCode, playerId }` |
| `joinGame` | `{ name, gameCode }` (an account that left a started game gets its seat back) | `{ gameCode, playerId }` |
| `rejoinGame` | `{ gameCode, playerId }` | `{ success }` |
| `leaveGame` | `{}` (frees the seat before the game starts; after, a bot takes it, see RULES.md) | `{ success }` |
| `playCard` | `{ cards: [{ rank, suit }] }` | `{ success }` |
| `passTurn` | `{}` | `{ success }` |
| `exchangeCards` | `{ cards: [{ rank, suit }] }` (President / VP during `exchange`) | `{ success }` |
| `playAgain` | `{}` | `{ success }` |
| `inviteFriend` | `{ userId }` (signed-in host of a waiting game; the friend must be online) | `{ success }` |
| `emote` | `{ id }` (an emote the player has unlocked; one every 1.5 s) | `{ success }` |

`options` are the house rules; see RULES.md.

### Server → client

- `gameState`: sent to each player separately. Only the receiving player's hand is included
  (`myHand`); other players show `cardCount`. Key fields: `phase` (`waiting`, `exchange`, `playing`, `round_over`), `pendingExchange` (`{ count, to }` when the viewer must choose cards to give back),
  `currentPlayerId`, `isLeading`, `cardsToPlay`, `lastPlayedCards`, `lastPlayedBy`, `players[]`
  (with `passed`, `finished`, `connected`, `previousTitle`, `standIn` (a bot plays for them), `graceLeft` (ms before a
  dropped player's seat goes to a bot), and for players with an account `level`, `cardBack`, `frame`, `lastWeekRank`,
  `completion` (`{ rate, games, left }` after 5 games)), `startsIn` (ms until a full table is dealt in), `finishedPlayers`, `exchanges`, `leaderboard`, `playAgainVotes`, `turnDeadline` (ms timestamp), `options`,
  and `match` (`null` when endless, else `{ type, target, number, over, winnerId, standings: [{ id, name, points, presidents, rounds, rank, forfeited }] }`).
- `gameEvent`: `{ type, message, playerId?, cards? }` where `type` is one of `round_start`, `exchange_start`, `skip`, `clear`
  (with the `cards` that cleared the pile), `trick`, `finish`, `timeout`, `round_end`, `match_end` (instead of `round_end`
  when the round decided a match), `level_up` (a player at the table reached a new level), `player_left` (a bot took a
  seat) or `player_back`.
- `emote`: `{ playerId, id }`, someone at the table sent an emote.
- `gameInvite`: `{ from, gameCode, seatsLeft }`, a friend invited you.
- `friendRequest`: `{ from }`, someone sent you a friend request.
- `friendsChanged`: `{}`, your friends list changed (accepted, removed).
- `presence`: `{ userId, online }`, sent to your friends when you come online or go offline.
- `xpAwarded`: `{ xp, breakdown: [{ label, xp }], before, after }` after each round you finish
  (`before`/`after` are `{ xp, level, into, needed }`).

## Layout

- `models/rules.js`: rank order, titles, default and validated options.
- `models/Trick.js`: turn engine for a round (plays, passes, skips, 2♥, trick wins).
- `models/Game.js`: dealing, leader, card exchange, titles, per-player state.
- `models/BotPlayer.js`: bot move selection (easy / medium / hard).
- `models/botSearch.js`: look-ahead for hard bots (simulates the rest of the round against random guesses of the hidden cards).
- `controllers/gameController.js`: game store and input validation.
- `server.js`: sockets, turn timer, bot scheduling, cleanup of abandoned games.
- `auth.js`: Better Auth setup (guest, username, bearer and Google popup plugins; password reset).
- `email.js`: Resend client and the reset email.
- `models/xp.js`: XP per round and the level curve.
- `models/cosmetics.js`: unlockable card backs, felts, frames and emotes.
- `api.js`: the `/api` routes above. `presence.js`: who's online.
- `db/`: connection pool, schema, stats, friends, cosmetics and weekly-medal queries.
