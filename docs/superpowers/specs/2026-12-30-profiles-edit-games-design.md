# Profiles and editable games

**Goal:** several people each keep their own games and hero pool, on any device, and can correct a logged game.

## Approaches
1. **Profiles on the server (chosen by the user).** A profile follows its person to any device. The server holds the games, so profiles need a PIN.
2. **Profiles in the browser.** No accounts, but only for people sharing one device.

## Profiles
- A profile holds logged games, the hero pool, lane focus and rank tier. The draft on the board stays on the device. Lane focus and rank tier apply when you open a profile, never in the middle of a draft because of another device.
- Optional. Without a profile, games stay in the browser as before. That is also what happens without the Docker server.
- Sign in with a name and PIN (6 or more characters), only at the private addresses (`UPDATE_HOSTS`). The device then keeps a random key, and switches between its signed-in profiles without a PIN. Changing the PIN signs out the other devices.
- **Shared links (changed the same day, at the user's request).** The public address has no sign-in, so there is no PIN to guess. A link made at the private address connects one browser, once, within 7 days. The code is random (128 bits), stored as a hash, and sits after the `#`, which browsers do not send to servers. It is used only when the person taps **Connect this browser**, so link previews and in-app browsers do not waste it. A browser on the public address can rename the profile and sign out, but not change the PIN, delete the profile or make links.
- Names are never listed: the public address must not show who uses it.
- New profiles can be made only where the update controls show (`UPDATE_HOSTS`), so strangers on the public domain cannot fill the server. At most 50 profiles of 500 games.
- Ten wrong PINs lock sign-in to that profile for 15 minutes. Signed-in devices keep working.
- A forgotten PIN is reset by the server's owner with `node server/resetPin.mjs "Name"`.

## Storage and sync
- `/data/profiles/<id>/account.json` (name, PIN hash with scrypt, hashes of device keys) and `data.json`. Whole-file writes through a temporary file.
- The browser keeps a copy of the profile and of what the server last confirmed. It sends the difference: games put or removed, pool tiers and settings changed. Two devices can so add games at the same time, and changes made offline are sent later. The last edit of one game wins.
- It syncs after each change, when the page opens or comes back into view, and once a minute while something is unsent.

## Editing a game
- **Edit** opens a form with the result, date, side, ten heroes, bans and the hero you played.
- A hero can be in one place only. Both teams may ban the same hero.
- Changing a hero or the side removes the app's estimate from the game, because it was for another draft. The game still counts in your win rates.

## Left out
Adding a game from scratch, sharing a profile's games with others, and an owner's screen for managing profiles.
