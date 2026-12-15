# MLBB Draft Assistant v3 — Phase 4: Live-Draft UX Design

Date: 2026-12-16
Status: Approved by partner ("solo ranked, sounds right, run with it")
Builds on: Phase 3 strategy & counter-builds (merged to `main`)
Roadmap position: Phase 4 of 4 (`1: Model v3` ✓ → `2: Engine` ✓ → `3: Strategy & Builds` ✓ → `4: Live-Draft UX`)

---

## 1. Intent and why

The partner plays **solo ranked** and uses the app beside the game while the draft clock runs. Every pick or ban today costs several clicks: tap a lane slot or `+ Ban`, type into the picker, click the hero. Search only matches the hero name exactly as written (`yss` finds nothing, a typo finds nothing). Nothing about a draft survives once it is played: the app never learns whether its WIN/LOSE call was right on the partner's own games. And a board cannot be handed to anyone or opened on another device.

Phase 4 makes entering a live draft fast and lets the partner check the app against their own results.

Success:
- A pick, ban or enemy pick is logged with the keyboard alone: start typing, see the hero, press Enter. About two seconds per hero.
- Nicknames, initials and one-letter typos find the right hero everywhere the app searches.
- After a game, one tap records Won/Lost; a results view shows how often the app's call matched, by estimate band, with CSV export.
- A board can be copied as a link and opened elsewhere.

## 2. Goals, non-goals, anti-goals

Goals (in build order):
1. **Command bar** with fuzzy hero matching and nicknames, plus `Ctrl+Z` undo.
2. **Fuzzy matching in the existing searches** (lane picker, Meta & pool).
3. **Result logger** with a results view and CSV export.
4. **Share link** for the board.

Non-goals:
- Squad pools (dropped: the partner plays solo ranked). The single pool stays as is.
- Draft turn order, timers, screen reading/OCR of the game client.
- Syncing results anywhere; results stay in this browser.
- Retraining or recalibrating the model from logged results (a possible follow-up once enough games exist).

Anti-goals (failure even if it "works"):
- The command bar commits a hero the partner did not see highlighted. Enter only ever commits the highlighted row, which is always visible.
- Typing into any input, select or open modal triggers the command bar or a shortcut.
- A shared link silently overwrites the partner's current board with no way back.
- Logged results are lost on refresh or by an unrelated Reset.
- Any of this slows the board: the benchmark's 300 ms budget still holds.

## 3. Constraints

- Vanilla JS ES modules in `web/js`, no new dependencies; pure logic in small modules with `node --test` tests (`web/tests/*.test.mjs`).
- State mutations go through `web/js/state.js` (`addPick`, `addBan`, `addEnemyFlex`, …) and `commit(next, { pushHistory: true, allowAutoTab: true })` in `app.js`, so undo, auto-tab, sounds and persistence keep working unchanged.
- Storage is `localStorage`, every read sanitised, every write wrapped so quota/private-mode errors are non-fatal (same pattern as the pool).
- Works with mouse/touch too: every keyboard feature has a visible button.

## 4. Approaches

**Fast entry.**
- (A, chosen) A **command bar** docked under the header that opens on typing, with a shared fuzzy matcher also used by the picker and Meta search. One input for every action, the board stays visible, no slot click needed.
- (B) Keep the picker modal and add keyboard to it (Enter picks the first match). Smaller change, but still needs a slot click per hero and gives no ban/enemy shorthand.
- (C) Voice input. Dropped: noisy during a game, browser support uneven.

**Share link.**
- (A, chosen) Board encoded in the URL hash. Nothing leaves the machine until the partner pastes it; no server.
- (B) Copy/paste a JSON blob. Works but awkward to send.
- (C) QR code. Needs an encoder library; can be added on top of (A) later.

**Result log.**
- (A, chosen) `localStorage` list with CSV export.
- (B) Write to a file through `scripts/serve.mjs`. Survives clearing browser data, but couples the UI to the dev server; CSV export covers backup.

## 5. Design

### 5.1 Fuzzy hero matching (`web/js/heroSearch.js`, `web/js/aliases.js`)

`normalize(text)`: lowercase, drop everything but `a-z0-9` (`Chang'e` → `change`, `X.Borg` → `xborg`, `Lapu-Lapu` → `lapulapu`).

`matchHeroes(heroes, query, { limit, allowLoose })` returns `[{ hero, score, how }]`, best first. A hero's keys are its normalized name, each normalized word of its name, the initials of a multi-word name (`Yu Zhong` → `yz`, `Popol and Kupa` → `pak`), and its curated aliases. Score tiers (highest tier a hero reaches wins; ties → alphabetical by name):

| Tier | Score | Rule |
|---|---|---|
| exact | 100 | query equals the name or an alias |
| prefix | 80 | name or alias starts with the query |
| word prefix / initials | 60 | a word of the name starts with the query, or query equals the initials |
| substring | 40 | name contains the query |
| subsequence | 20 | query letters appear in order in the name, starting at its first letter (query ≥ 3 chars; loose only) |
| typo | 10 | Damerau-Levenshtein distance ≤ 1 to the name or to the name's prefix of the query's length, for queries of 4–6 chars; ≤ 2 for 7+ (loose only) |

Empty query → no matches. The command bar uses `allowLoose: true`; the picker and Meta search use it too, since loose tiers rank below every stricter match.

`aliases.js` exports a curated map hero name → alias list, starting with common community nicknames, for example: Yi Sun-shin `yss`; Popol and Kupa `popol`, `kupa`, `pnk`; Esmeralda `esme`; Gatotkaca `gatot`; X.Borg `borg`; Guinevere `gwen`, `guin`; Wanwan `ww`; Lapu-Lapu `lapu`; Minsitthar `minsi`; Valentina `valen`; Benedetta `bene`; Beatrix `bea`; Fredrinn `fred`; Hayabusa `haya`; Lancelot `lance`; Khaleed `khal`; Khufra `khuf`; Terizla `teri`; Mathilda `mat`; Silvanna `silv`; Paquito `paq`; Novaria `nova`; Tigreal `tigs`; Leomord `leo`; Gusion `gus`; Dyrroth `dyr`; Thamuz `tham`. A test asserts every alias names a hero in the bundle and no alias is shared by two heroes.

The lane picker and Meta search switch from `name.includes(query)` to `matchHeroes`. With a query, the picker orders by match score, then usual-lane heroes before off-lane ones, then A–Z; without a query the current order stays.

### 5.2 Command bar (`web/js/command.js` for parsing, UI in `app.js`)

**Opening.** Typing any letter while focus is on the page body (not an input, select, textarea or open modal) opens the bar with that letter typed. `/` also opens it. A header button `Quick entry (/)` opens it for mouse/touch. The bar docks under the header; the board stays visible.

**Grammar** (`parseCommand(text, bundle)` → `{ action, side, lane, query }` or a command):

| Input | Action |
|---|---|
| `fanny` | pick for us, auto lane |
| `fanny jungle` | pick for us in Jungle |
| `e kagura` / `e kagura mid` | enemy pick, auto lane / in Mid |
| `f kagura` | enemy flex (lane TBD) |
| `b lolita` | our ban |
| `eb lolita` | enemy ban |
| `u` or `undo` | undo |

A prefix (`e`, `f`, `b`, `eb`) counts only as a separate first word followed by more text. A lane counts only as an exact last word: `roam`, `jungle`/`jg`/`jung`, `mid`, `gold`/`gl`, `exp`/`xp`. Everything else is the hero query, so multi-word names (`luo yi`, `yu zhong`) work.

Auto lane uses `addPick(..., lane = null)`, which already places the hero in their best open lane by static score and respects pending Enemy Flex. Enemy picks without a lane also auto-lane (the partner moves them with `⇄` or uses `f` for a true flex). Our call: predictable, one rule for both sides.

**Results list.** Up to 5 matches as you type, each row: portrait, name, and what Enter will do (`Pick → Jungle (auto)`, `Enemy ban`, …). Heroes that cannot take this action (already picked; already banned by the same team) show greyed with the reason and are skipped by the highlight. Arrow keys move the highlight; Enter commits the highlighted row; Esc closes. A hero banned by the other team stays allowed for a ban (duplicate blind ban, as today).

**Committing** goes through the same state functions and `commit(…, { pushHistory: true, allowAutoTab: true })`, and plays the same sound cue as the picker. The bar stays open and clears, showing a one-line confirmation (`Fanny → Jungle`) so the next hero can be typed at once. Errors from the state functions show inline in the bar, not as a toast.

**Undo shortcut.** `Ctrl+Z` / `Cmd+Z` outside inputs runs the existing undo.

### 5.3 Result logger (`web/js/results.js`, UI in `app.js`)

**Logging.** When both teams have 5 placed picks (no pending Enemy Flex), the prediction bar shows `Result: Won · Lost`. Tapping one records:

`{ id, at (ISO), ourSide, lens, ourPicks, enemyPicks, ourBans, enemyBans, probability, result: "won"|"lost" }`

where `probability` is the prediction bar's estimate at that moment. The board's signature (side + picks + bans) is kept; tapping again on the same board changes that entry instead of adding one, and the bar shows `Logged: Won · change`. A new board (any pick changed, or Reset) gets a new entry.

**Storage.** `localStorage` key `mlbb-draft-assistant:results:v1`, `{ version: 1, entries: [...] }`, newest last, capped at 500 entries (oldest dropped). Reset and Undo never touch it.

**Results view.** Header button `My results` opens a modal:
- Record: games, wins, losses.
- App's call: right X of Y (Z%), counting only entries whose estimate was not exactly 50%.
- By estimate band (< 45%, 45–50%, 50–55%, ≥ 55%): games, average estimate, actual win rate.
- Below 20 games: `Too few games to judge the app yet (N of 20).` above the numbers.
- Last 20 games: date, our five heroes, enemy five, estimate, result, a delete button per row.
- `Export CSV` (one row per entry, heroes by name, picks in lane order) and `Clear all` (asks to confirm).

`results.js` holds the pure parts: `createEmptyResults`, `logResult`, `removeResult`, `boardSignature`, `summarizeResults`, `resultsToCsv`, `serializeResults` / `deserializeResults`.

### 5.4 Share link (`web/js/share.js`)

Header button `Copy link` copies `location.origin + location.pathname + "#d=" + encodeBoard(draft)`.

`encodeBoard` covers the board only, never preferences, tab or pool:

`1.<side b|r>.<lens>.<ourPicks>.<enemyPicks>.<flex>.<ourBans>.<enemyBans>`

Picks: five base-36 hero ids in bundle lane order joined by `_`, `-` for an empty slot. Flex and bans: base-36 ids joined by `_`, empty string when none. Lens: the lens key.

`decodeBoard(text, bundle)` returns `{ board, dropped }`: unknown hero ids, duplicate heroes and over-full ban lists are dropped (count in `dropped`); a bad version or shape returns `null`.

On load with `#d=…`: the current board is pushed onto undo history, the decoded board replaces it (preferences kept), the hash is removed with `history.replaceState`, and a toast says `Loaded shared draft. Undo to go back.` (plus `N unknown heroes skipped.` when `dropped > 0`). A bad link toasts `This draft link could not be read.` and changes nothing.

Copy uses `navigator.clipboard.writeText`; when that fails, the link is shown in a toast-sized text field, selected, for manual copy. The link only opens for someone running this app at the same address; the button's tooltip says so.

## 6. What's left to the builder

- Exact layout and styling of the command bar, results modal and the result buttons, following `styles.css`.
- Damerau-Levenshtein implementation details and alias list beyond the starters above.
- CSV column order and filename (`mlbb-results-YYYY-MM-DD.csv` suggested).
- README: a "Quick entry", "My results" and "Share link" section, and the How-to-use list updated.
