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
- **Going out clears** (house rule, off by default): when a player plays their last card, the pile clears and the next player still in the round leads. Nobody gets to answer that last play.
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

## Matches
The game creator picks the length (`matchType` / `matchTarget` options):
- **Endless** (default): rounds go on until everyone leaves.
- **Rounds**: after `matchTarget` rounds, the most title points wins.
- **Points**: the first to `matchTarget` title points wins.

Title points per round: President +2, Vice President +1, Neutral 0, Vice Scum −1, Scum −2. Ties go to whoever was President more often, then to the better finish in the last round. After a match, playing again starts a rematch from zero (no card exchange in its first round).

## Turn timer
If a human's timer runs out, the server passes for them, or plays their lowest card if they are leading. Disconnected players get a 2-second timer so the table never stalls.

## Leaving a game
- **Dropped connection:** the seat is held for 60 seconds while the server plays the player's turns quickly. Coming back in time costs nothing.
- **Leaving** (the Leave button, or not coming back in time): a medium bot takes the seat. Leaving before the first deal just frees the seat.
- **Mid-round:** the round is recorded as Scum with 0 points and no XP (which also ends a President streak). In the game itself the bot plays the hand out, so titles and the card exchange follow the actual finish.
- **Mid-match:** the match is forfeited: the player is listed last and can't win it. Everyone who stays to the end earns "Finished the match" XP.
- Leaving between rounds of an endless game, or after going out, costs nothing.
- **Coming back:** with the game link (same account, guests included) or a reload; the player takes the seat back from the next deal.
- **Completion rate:** games stayed in to the end / games played, shown after 5 games. Below 80% the table shows a warning.

## House rules (`options` on `createGame`)

| Option | Default | Effect |
|---|---|---|
| `allowReentryAfterPass` | `false` | Passing only skips this turn; you can play again later in the trick. |
| `matchSkips` | `true` | When `false`, you must play strictly higher and there are no skips. |
| `cardExchange` | `true` | Card exchange between rounds. |
| `chooseExchangeCards` | `false` | The President and Vice President choose which cards to give back instead of giving their lowest automatically. |
| `twoOfHeartsClears` | `true` | When `false`, the 2♥ is a normal 2. |
| `goingOutClears` | `false` | Playing your last card clears the pile; the next player still in the round leads. |
| `matchType` | `"endless"` | `"rounds"` or `"points"` for a match (see Matches). |
| `matchTarget` | `0` | Rounds (2–20) or points (3–30) for a match. |
| `turnSeconds` | `30` | 10–120 seconds per turn, or `0` for no timer. |
