# Presidents Card Game | Server | Express, Node, Socket.IO

Game server for Presidents. The rules it enforces are in [RULES.md](./RULES.md).

## Scripts

- `npm run dev`: start with nodemon on port 4000 (`PORT` overrides).
- `npm start`: start the server.
- `npm test`: rule unit tests plus a bot-only simulation of a few hundred rounds.

Extra allowed client origins can be added with `CLIENT_ORIGINS` (comma separated).

## Socket protocol

Players get a stable `playerId` when they create or join a game. The client keeps it
(sessionStorage) and sends `rejoinGame` whenever its socket (re)connects, so refreshes
and network drops don't lose the seat. After that, actions are tied to the socket and
don't need the game code.

### Client → server (all take an ack callback: `{ success }` or `{ error }`)

| Event | Payload | Ack |
|---|---|---|
| `createGame` | `{ name, numPlayers, numBots, botDifficulty, options }` | `{ gameCode, playerId }` |
| `joinGame` | `{ name, gameCode }` | `{ gameCode, playerId }` |
| `rejoinGame` | `{ gameCode, playerId }` | `{ success }` |
| `playCard` | `{ cards: [{ rank, suit }] }` | `{ success }` |
| `passTurn` | `{}` | `{ success }` |
| `exchangeCards` | `{ cards: [{ rank, suit }] }` (President / VP during `exchange`) | `{ success }` |
| `playAgain` | `{}` | `{ success }` |

`options` are the house rules; see RULES.md.

### Server → client

- `gameState`: sent to each player separately. Only the receiving player's hand is included
  (`myHand`); other players show `cardCount`. Key fields: `phase` (`waiting`, `exchange`, `playing`, `round_over`), `pendingExchange` (`{ count, to }` when the viewer must choose cards to give back),
  `currentPlayerId`, `isLeading`, `cardsToPlay`, `lastPlayedCards`, `lastPlayedBy`, `players[]`
  (with `passed`, `finished`, `connected`, `previousTitle`), `finishedPlayers`, `exchanges`,
  `leaderboard`, `playAgainVotes`, `turnDeadline` (ms timestamp), `options`.
- `gameEvent`: `{ type, message, playerId? }` where `type` is one of `round_start`, `exchange_start`, `skip`, `clear`,
  `trick`, `finish`, `timeout` or `round_end`.

## Layout

- `models/rules.js`: rank order, titles, default and validated options.
- `models/Trick.js`: turn engine for a round (plays, passes, skips, 2♥, trick wins).
- `models/Game.js`: dealing, leader, card exchange, titles, per-player state.
- `models/BotPlayer.js`: bot move selection (easy / medium / hard).
- `models/botSearch.js`: look-ahead for hard bots (simulates the rest of the round against random guesses of the hidden cards).
- `controllers/gameController.js`: game store and input validation.
- `server.js`: sockets, turn timer, bot scheduling, cleanup of abandoned games.
