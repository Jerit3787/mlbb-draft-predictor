# What your games show: design

**Status:** requested on 2026-12-30, after the outline in the "What stands out" conversation.

## Intent

Say what the player's own logged games show: which heroes, lanes and side go well, and which enemy heroes are hard for them. Everything stays in the browser.

## The missing piece

A logged game holds both teams but not which hero the player had, so numbers by hero would describe the team. Each entry gets `myLane`. The player chooses it in **You played** beside **We won / We lost**, or later in the game list. With a lane focus set, that lane is filled in. Nothing is guessed otherwise. Older games keep working and count for side and enemies, not for heroes and lanes.

## What it shows, in My results

- **Your heroes, Your lanes, Your side:** games won of games played, and for heroes the rate of all players in the chosen rank.
- **Lost most against / Won most against:** enemy heroes met in five games or more, ordered by how far the result is from the player's other games, pulled towards the average for few games. Shown from 20 games.

## Honesty about small numbers

- Counts always come with the percentage.
- A comment such as "better than your other games" needs 10 games on both sides of the comparison, and a gap that luck gives a whole list less than 5% of the time. The bar rises with the number of rows compared. A first version with fixed bars failed a simulation: with 500 coin-flip games, 58% of players got a comment on an enemy hero.
- The lists of enemy heroes say what happened, not that a hero is hard for the player.
- The section says that anything without a comment may be luck.

## Approaches

1. **Save the player's lane with each game (chosen).** One choice per game, and old games can be completed.
2. **Guess from the hero pool or lane focus.** No extra step, but it is silently wrong when a pool hero is played by a teammate.
3. **Read match history from an account.** The app would need a game login. It stores none and should not.
