# Presidents: Rules

The server enforces these rules (`models/Trick.js`, `models/Game.js`). The client shows the same rules at `/rules`.

## Cards
- One 52-card deck is dealt out evenly. Some players may get one extra card.
- Ranks from low to high: 3 4 5 6 7 8 9 10 J Q K A 2. Suits don't matter.

## Tricks
- The leader plays a single, pair, triple or four of a kind of one rank. **The leader can't pass.**
- Going clockwise, each player plays the **same number of cards** at the **same or a higher rank**, or passes.
- **Matching the rank** of the last play skips the next player.
- **Passing:** by default a player who passes is out until the trick ends.
- When every other active player has passed or been skipped since the last play, the last player to play wins the trick and leads the next one. If they have already gone out, the next active player clockwise leads.
- **2♥:** played alone, the 2 of Hearts beats anything (any set size, any rank) and clears the trick. Its player leads next, or the next player clockwise leads if that was their last card.

## Titles
Assigned in the order players go out:

| Players | Titles |
|---|---|
| 2 | President, Scum |
| 3 | President, Neutral, Scum |
| 4+ | President, Vice President, Neutral…, Vice Scum, Scum |

## Rounds
- Round 1: whoever holds the 3♣ leads.
- Later rounds: the Scum leads.
- **Card exchange** (before play):
  1. Always automatic: the Scum gives their 2 best cards to the President. With 4+ players, the Vice Scum gives their best card to the Vice President. The 2♥ counts as the best card.
  2. The President gives 2 cards back to the Scum, and the Vice President gives 1 back to the Vice Scum. By default these are their lowest cards, given automatically. With `chooseExchangeCards`, they pick the cards (any cards in hand). Bots always give their lowest. If the turn timer runs out, the lowest cards are given. Play starts once every exchange is done.
- The next round starts when every connected human has voted to play again.

## Turn timer
If a human's timer runs out, the server passes for them, or plays their lowest card if they are leading. Disconnected players get a 5-second timer so the table never stalls.

## House rules (`options` on `createGame`)

| Option | Default | Effect |
|---|---|---|
| `allowReentryAfterPass` | `false` | Passing only skips this turn; you can play again later in the trick. |
| `matchSkips` | `true` | When `false`, you must play strictly higher and there are no skips. |
| `cardExchange` | `true` | Card exchange between rounds. |
| `chooseExchangeCards` | `false` | The President and Vice President choose which cards to give back instead of giving their lowest automatically. |
| `twoOfHeartsClears` | `true` | When `false`, the 2♥ is a normal 2. |
| `turnSeconds` | `30` | 10–120 seconds per turn, or `0` for no timer. |
