# Phase 4: Live-Draft UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Log a live solo-ranked draft from the keyboard with fuzzy hero names, record Won/Lost to check the app's call, and share a board as a link.

**Architecture:** Four new pure modules in `web/js` (`heroSearch.js` + `aliases.js`, `command.js`, `results.js`, `share.js`), each with a `node:test` file. `app.js`, `index.html`, `styles.css` and `meta.js` wire them into the existing UI. Every board change still goes through `state.js` functions and `commit(next, { pushHistory: true, allowAutoTab: true })`.

**Tech Stack:** vanilla JS ES modules, `node:test`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-16-mlbb-draft-assistant-v3-live-draft-ux-design.md`

**Branch:** cut `feat/v3-live-draft-ux` from `main`.

## Global Constraints

- No change to the model, engine, recommendations or any win estimate.
- No new dependencies. Pure logic lives in the new modules and is unit-tested; `app.js` only wires UI.
- Every `localStorage` read is sanitised and every write wrapped in `try/catch` (pool pattern in `app.js` `loadPool`/`persistPool`).
- Storage key for results: `mlbb-draft-assistant:results:v1`. Cap `MAX_RESULTS = 500`. `MIN_GAMES_TO_JUDGE = 20`.
- Typing in any `input`, `select`, `textarea` or `contenteditable`, or with any modal open (picker, Meta & pool, How it works, My results), never opens the command bar or runs a shortcut. Keys with Ctrl/Meta/Alt never open the bar.
- Every keyboard feature has a visible button (`Quick entry (/)`, `My results`, `Copy link`).
- `npm run benchmark` stays within its 300 ms budget.
- Repo files are CRLF; write edits with CRLF line endings.
- JS tests: `npm test`. Browser checks: add `.claude/launch.json` config `draft-room-dev` running `node scripts/serve.mjs` with env `PORT=5180`, port `5180` (5173 is used by a server this session did not start; leave it alone).
- Exact UI copy from the spec: `Quick entry (/)`, `My results`, `Copy link`, `Result:`, `Won`, `Lost`, `Logged:`, `Too few games to judge the app yet (N of 20).`, `Loaded shared draft. Undo to go back.`, `N unknown heroes skipped.`, `This draft link could not be read.`, `Export CSV`, `Clear all`.

## Review Focus

1. **A letter typed while the picker or Meta search has focus** must type into that field, not open the command bar. Owned by Task 4 (pure `shouldOpenCommandBar` test).
2. **A board whose estimate is unavailable** (`prediction.ok === false`) can still be logged; its entry has `probability: null` and is left out of the call rate and the bands. Owned by Task 5.
3. **A shared link where both teams banned the same hero** (legal blind ban) must keep both bans. Owned by Task 7.
4. **A shared link from an older bundle** with hero ids this bundle lacks loads the rest and reports how many were skipped. Owned by Task 7.
5. **An auto-lane pick that cannot fit** (all lanes full, or Enemy Flex would break) shows the state function's error on that row and Enter does nothing. Owned by Task 3.

---

### Task 1: Fuzzy hero matching

**Files:**
- Create: `web/js/heroSearch.js`, `web/js/aliases.js`
- Test: `web/tests/heroSearch.test.mjs`

**Interfaces:**
- Produces:
  - `normalize(text: string): string` — lowercase, only `[a-z0-9]` kept.
  - `damerauLevenshtein(a: string, b: string): number` — optimal-string-alignment distance.
  - `matchHeroes(heroes: Hero[], query: string, { limit = Infinity, allowLoose = true, aliases = HERO_ALIASES } = {}): Array<{ hero, score: number, how: "exact"|"prefix"|"word"|"substring"|"subsequence"|"typo" }>`
  - `MATCH_SCORES = { exact: 100, prefix: 80, word: 60, substring: 40, subsequence: 20, typo: 10 }`
  - `HERO_ALIASES: Record<heroName, string[]>` in `aliases.js` (spec §5.1 starter list; aliases stored already normalized).

- [ ] **Step 1: Write the failing tests** in `web/tests/heroSearch.test.mjs`, using a fixture list `NAMES = ["Yi Sun-shin","Popol and Kupa","Esmeralda","Chang'e","X.Borg","Lapu-Lapu","Kagura","Karrie","Karina","Kadita","Lylia","Luo Yi","Yu Zhong","Fanny","Gusion","Guinevere","Natalia","Natan"]` mapped to `{ id: i + 1, name }`:

```js
const top = (q, opts) => matchHeroes(HEROES, q, opts)[0];
test("nicknames and punctuation", () => {
  assert.equal(top("yss").hero.name, "Yi Sun-shin"); assert.equal(top("yss").how, "exact");
  assert.equal(top("change").hero.name, "Chang'e");
  assert.equal(top("xborg").hero.name, "X.Borg");
  assert.equal(top("borg").hero.name, "X.Borg");
  assert.equal(top("gwen").hero.name, "Guinevere");
  assert.equal(top("pnk").hero.name, "Popol and Kupa");
});
test("prefix ties are alphabetical", () => {
  assert.deepEqual(matchHeroes(HEROES, "ka").map((m) => m.hero.name), ["Kadita","Kagura","Karina","Karrie"]);
  assert.deepEqual(matchHeroes(HEROES, "nat").map((m) => m.hero.name), ["Natalia","Natan"]);
  assert.equal(matchHeroes(HEROES, "ka", { limit: 2 }).length, 2);
});
test("words and initials", () => {
  assert.equal(top("yz").hero.name, "Yu Zhong"); assert.equal(top("yz").how, "word");
  assert.equal(top("zhong").hero.name, "Yu Zhong");
});
test("loose tiers", () => {
  assert.equal(top("kagrua").hero.name, "Kagura"); assert.equal(top("kagrua").how, "typo");
  assert.equal(top("fany").hero.name, "Fanny");
  assert.equal(top("kgr").hero.name, "Kagura"); assert.equal(top("kgr").how, "subsequence");
  assert.deepEqual(matchHeroes(HEROES, "kg"), []);                       // subsequence needs 3+ chars
  assert.deepEqual(matchHeroes(HEROES, "kagrua", { allowLoose: false }), []);
});
test("empty and no match", () => {
  assert.deepEqual(matchHeroes(HEROES, ""), []);
  assert.deepEqual(matchHeroes(HEROES, "   "), []);
  assert.deepEqual(matchHeroes(HEROES, "zzzz"), []);
});
test("distance", () => {
  assert.equal(damerauLevenshtein("kagrua", "kagura"), 1);
  assert.equal(damerauLevenshtein("fanny", "fany"), 1);
  assert.equal(damerauLevenshtein("abc", "abc"), 0);
});
test("aliases fit the real bundle", () => {
  // read web/data/draft-data.json with fs; every HERO_ALIASES key is a hero name,
  // no normalized alias belongs to two heroes, and no alias equals another hero's normalized name.
});
```

- [ ] **Step 2: Run** `node --test web/tests/heroSearch.test.mjs` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `aliases.js` and `heroSearch.js` per spec §5.1. A hero's keys: normalized name, normalized words of `name.split(/[\s\-.]+/)`, initials when the name has 2+ words, its aliases. Score = best tier reached; sort score desc then `name.localeCompare`. Subsequence: `allowLoose`, query ≥ 3 chars, first char equals the name's first char. Typo: `allowLoose`, query 4–6 chars → distance ≤ 1, 7+ → ≤ 2, against the normalized name and its prefix of the query's length.
- [ ] **Step 4: Run** `node --test web/tests/heroSearch.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): fuzzy hero matching with nicknames`.

### Task 2: Fuzzy search in the lane picker and Meta & pool

**Files:**
- Modify: `web/js/heroSearch.js` (add `orderPickerHeroes`), `web/js/meta.js` (`filterAndSortMetaHeroes`), `web/js/app.js` (`renderPickerGrid`)
- Test: `web/tests/heroSearch.test.mjs`, `web/tests/meta.test.mjs`

**Interfaces:**
- Consumes: `matchHeroes` (Task 1).
- Produces: `orderPickerHeroes(heroes: Hero[], query: string, isOffLane: (hero) => boolean): Hero[]` — empty query: usual-lane first, then A–Z (today's order). With a query: only matches, by score desc, then usual-lane first, then A–Z.

- [ ] **Step 1: Write the failing tests**:
  - `orderPickerHeroes` with `NAMES` and `isOffLane = (h) => h.name === "Kadita"`: query `""` puts Kadita last; query `"ka"` → `["Kagura","Karina","Karrie","Kadita"]`; query `"yss"` → `["Yi Sun-shin"]`.
  - In `meta.test.mjs`: `const bundle = makeBundle(); bundle.heroes[0].name = "Yi Sun-shin";` then `filterAndSortMetaHeroes(bundle, { search: "yss" })` contains hero 1, and `{ search: "hero 1" }` still returns hero 1 (existing substring behaviour kept).
- [ ] **Step 2: Run** `npm test` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement**: `orderPickerHeroes`; `filterAndSortMetaHeroes` keeps a hero when `matchHeroes([hero], search).length > 0` (search non-empty), the user's sort key still orders the rows; `renderPickerGrid` keeps its other filters and replaces the name check and the `.sort(...)` with `orderPickerHeroes(filtered, app.picker.search, isOffLane)`.
- [ ] **Step 4: Run** `npm test` — Expected: all PASS.
- [ ] **Step 5: Commit** `feat(web): nicknames and typos in picker and meta search`.

### Task 3: Command parsing and actions

**Files:**
- Create: `web/js/command.js`
- Test: `web/tests/command.test.mjs`

**Interfaces:**
- Consumes: `matchHeroes` (Task 1); `addPick`, `addBan`, `addEnemyFlex`, `createEmptyDraft` from `state.js`.
- Produces:
  - `LANE_WORDS = { roam: "roam", jungle: "jungle", jg: "jungle", jung: "jungle", mid: "mid", gold: "gold", gl: "gold", exp: "exp", xp: "exp" }`
  - `parseCommand(text: string): null | { kind: "undo" } | { kind: "hero", action: "pick"|"ban"|"flex", side: "our"|"enemy", lane: string|null, query: string }`
  - `commandRows(bundle, draft, parsed, { limit = 5 } = {}): Array<{ hero, label: string, disabled: string|null }>`
  - `applyCommand(bundle, draft, parsed, heroId: number): { next: Draft, lane: string|null, cueAction: "addPick"|"addBan"|"addEnemyFlex" }` — throws the state function's error.

- [ ] **Step 1: Write the failing tests**:

```js
test("parse", () => {
  assert.deepEqual(parseCommand("fanny"), { kind: "hero", action: "pick", side: "our", lane: null, query: "fanny" });
  assert.equal(parseCommand("fanny jungle").lane, "jungle");
  assert.deepEqual(parseCommand("e kagura mid"), { kind: "hero", action: "pick", side: "enemy", lane: "mid", query: "kagura" });
  assert.deepEqual(parseCommand("f kagura"), { kind: "hero", action: "flex", side: "enemy", lane: null, query: "kagura" });
  assert.deepEqual(parseCommand("f kagura mid"), { kind: "hero", action: "pick", side: "enemy", lane: "mid", query: "kagura" });
  assert.deepEqual(parseCommand("b lolita"), { kind: "hero", action: "ban", side: "our", lane: null, query: "lolita" });
  assert.equal(parseCommand("eb lolita").side, "enemy");
  for (const t of ["u", "undo", "  UNDO "]) assert.deepEqual(parseCommand(t), { kind: "undo" });
  assert.equal(parseCommand("e").query, "e");               // prefix alone is a hero query
  assert.equal(parseCommand("e mid").query, "mid");         // lane needs a query word before it
  assert.deepEqual([parseCommand("yu zhong exp").query, parseCommand("yu zhong exp").lane], ["yu zhong", "exp"]);
  assert.equal(parseCommand("luo yi").query, "luo yi");
  assert.equal(parseCommand(""), null); assert.equal(parseCommand("   "), null);
});
```

  Rows/apply, on `makeBundle()` (heroes `Hero 1…Hero 14`; query `"hero 1"` matches hero 1 first):
  - our pick, no lane: row label `Pick → <Lane label> (auto)` where the lane equals `applyCommand(...).lane`; `applyCommand` `next.ourPicks[lane] === 1`, `cueAction "addPick"`.
  - our pick with lane `"mid"`: label `Pick → Mid`; enemy pick: label starts `Enemy pick → `.
  - flex: label `Enemy flex (lane TBD)`, `cueAction "addEnemyFlex"`, `lane null`.
  - ban: label `Ban`; enemy ban of a hero our team banned: label `Enemy ban (also banned by you)`, not disabled; our ban of a hero the enemy banned: `Ban (also banned by enemy)`.
  - disabled reasons equal the state errors: a picked hero → `"Hero is already picked or banned"`; our ban of a hero we banned → `"Your team already has this hero banned"`; all five our lanes full → `"No open lane for this hero"` (Review Focus 5).
  - `commandRows` returns at most `limit` rows and `[]` for `{ kind: "undo" }`.
- [ ] **Step 2: Run** `node --test web/tests/command.test.mjs` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement**. Prefixes `e`, `f`, `b`, `eb` count only as a first word with more words after; a lane counts only as the exact last word with at least one query word before it; `f` + lane becomes an enemy pick in that lane (Ruling: a known lane means not flex). `commandRows` dry-runs `applyCommand` per matched hero in `try`; success → label from the resulting lane, failure → `disabled = error.message`. Lane labels from `bundle.laneLabels`.
- [ ] **Step 4: Run** `node --test web/tests/command.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): quick-entry command parsing`.

### Task 4: Command bar UI and Ctrl+Z

**Files:**
- Modify: `web/index.html`, `web/styles.css`, `web/js/app.js`, `web/js/command.js` (add `shouldOpenCommandBar`)
- Create: `.claude/launch.json`
- Test: `web/tests/command.test.mjs`

**Interfaces:**
- Consumes: `parseCommand`, `commandRows`, `applyCommand` (Task 3); `soundForAction` (`sounds.js`); `commit` and undo code in `app.js`.
- Produces: `shouldOpenCommandBar({ key, ctrlKey, metaKey, altKey, targetTag, targetEditable, modalOpen, barOpen }): "letter"|"slash"|"undo"|null` — `"letter"` for a single `[a-zA-Z]` key with no modifier; `"slash"` for `/`; `"undo"` for `z` with exactly one of Ctrl/Meta and no Alt; `null` when `targetTag` is `INPUT`/`SELECT`/`TEXTAREA`, `targetEditable`, `modalOpen`, or `barOpen`.

- [ ] **Step 1: Write the failing test** for `shouldOpenCommandBar`: `"letter"` for `a` on `BODY`; `null` for `a` on `INPUT` (Review Focus 1), on `SELECT`, with `modalOpen`, with `ctrlKey` (Ctrl+A), when `barOpen`; `"slash"` for `/`; `"undo"` for Ctrl+Z and Meta+Z on `BODY`; `null` for Ctrl+Z on `INPUT`; `null` for `Enter`, `1`, `Shift` alone.
- [ ] **Step 2: Run** `node --test web/tests/command.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** `shouldOpenCommandBar`, then the UI:
  - `index.html`: first button in `.topbar-actions`: `<button id="quick-btn" class="btn btn-ghost" type="button" data-action="open-command">Quick entry (/)</button>`. After `</header>`: `<section id="command-bar" class="command-bar card hidden" aria-label="Quick entry">` with `<input id="command-input" type="text" autocomplete="off" spellcheck="false" placeholder="fanny · e kagura mid · b lolita · eb ling · f chou · u" aria-controls="command-results">`, `<ul id="command-results" role="listbox">`, `<p id="command-status" aria-live="polite">`, and a close `icon-btn` (`data-action="close-command"`).
  - `app.command = { open: false, text: "", highlight: 0, status: "", statusError: false }`. Rows render with portrait, name, label or greyed disabled reason; `data-action="command-choose" data-hero-id`. Highlight skips disabled rows.
  - Extract today's `case "undo"` body into `performUndo()`; reuse it for `u`, Ctrl+Z and the Undo button.
  - `handleKeydown`: Escape closes the command bar first; otherwise ask `shouldOpenCommandBar` (`modalOpen` = picker, meta, how or results open); `"letter"` opens with that letter, `"slash"` opens empty, `"undo"` runs `performUndo()`; `preventDefault` in all three.
  - In `#command-input`: ArrowDown/ArrowUp move the highlight, Enter commits the highlighted row (nothing when no enabled row; for `undo` runs `performUndo()`), Escape closes.
  - Commit: `applyCommand` → `soundForAction(before, cueAction, { side, heroId, lane })` → `commit(next, { pushHistory: true, allowAutoTab: true })` → play cue; clear the input, keep focus, status `Fanny → Jungle` / `Banned Lolita` / `Enemy banned Lolita` / `Kagura → Enemy flex`. Errors go to the status line with an error style, not a toast.
  - `styles.css`: `.command-bar`, `.command-results`, `.command-row`, `.command-row.highlight`, `.command-row[aria-disabled="true"]`, `.command-status.error`, matching existing card/chip styles.
  - `.claude/launch.json`: `{ "version": "0.0.1", "configurations": [{ "name": "draft-room-dev", "runtimeExecutable": "node", "runtimeArgs": ["scripts/serve.mjs"], "env": { "PORT": "5180" }, "port": 5180 }] }`.
- [ ] **Step 4: Run** `npm test` — Expected: all PASS.
- [ ] **Step 5: Browser check** (`preview_start` `draft-room-dev`): type `yss` on the page → bar opens with Yi Sun-shin highlighted → Enter places him; `e kagura mid` → enemy Mid; `b lolita`; `eb lolita` shows `(also banned by you)`; Ctrl+Z undoes; typing in the picker search does not open the bar; no console errors.
- [ ] **Step 6: Commit** `feat(web): quick-entry command bar and Ctrl+Z undo`.

### Task 5: Result log model

**Files:**
- Create: `web/js/results.js`
- Test: `web/tests/results.test.mjs`

**Interfaces:**
- Produces:
  - `RESULTS_STORAGE_KEY = "mlbb-draft-assistant:results:v1"`, `MAX_RESULTS = 500`, `MIN_GAMES_TO_JUDGE = 20`
  - `ESTIMATE_BANDS = [{ key: "lt45", label: "< 45%", min: -Infinity, max: 0.45 }, { key: "45to50", label: "45–50%", min: 0.45, max: 0.5 }, { key: "50to55", label: "50–55%", min: 0.5, max: 0.55 }, { key: "gte55", label: "≥ 55%", min: 0.55, max: Infinity }]` (each `[min, max)`)
  - `createEmptyResults(): { version: 1, entries: [] }`
  - `boardSignature(draft): string` — side, picks in lane order, bans sorted per team.
  - `logResult(results, draft, { result: "won"|"lost", probability: number|null, lens: string, now?: string, id?: string }): Results` — if the newest entry has the same signature it is updated (result, probability, `at`), else a new entry is appended; oldest dropped past `MAX_RESULTS`; throws on any other `result`.
  - `latestEntryFor(results, draft): Entry|null` — the newest entry, if its signature matches.
  - `removeResult(results, id): Results`
  - `summarizeResults(results): { games, wins, losses, called, callsRight, callRate: number|null, enoughGames: boolean, bands: Array<{ key, label, games, avgEstimate: number|null, winRate: number|null }> }`
  - `resultsToCsv(results, bundle): string`
  - `serializeResults(results): string`, `deserializeResults(json): Results`
  - Entry: `{ id, at, signature, ourSide, lens, ourPicks, enemyPicks, ourBans, enemyBans, probability, result }`.

- [ ] **Step 1: Write the failing tests**:
  - `logResult` twice on the same board with `"won"` then `"lost"` → one entry, `result "lost"`; then a pick changed → two entries; `latestEntryFor` follows.
  - Ban order does not change `boardSignature`; side does.
  - 501 logs on distinct boards → 500 entries, the first dropped.
  - `logResult(..., { result: "draw" })` throws.
  - `summarizeResults` on entries with probabilities `[0.60 won, 0.40 lost, 0.55 lost, 0.50 won, null won]`: `games 5, wins 3, losses 2`; `called 3` (0.5 and null excluded), `callsRight 2`, `callRate 2/3`; band `gte55` games 2 avg 0.575 winRate 0.5; band `50to55` holds the 0.50 entry; null entry in no band (Review Focus 2); `enoughGames false`. With 20 entries `enoughGames true`. Empty → `callRate null`, every band `avgEstimate null`.
  - `resultsToCsv`: header `date,side,lens,estimate,result,our_roam,our_jungle,our_mid,our_gold,our_exp,enemy_roam,enemy_jungle,enemy_mid,enemy_gold,enemy_exp,our_bans,enemy_bans` (lane order from `bundle.lanes`); hero names; bans joined `"; "`; estimate 3 decimals, empty when null; a name with a comma is quoted; unknown id written `#<id>`.
  - `deserializeResults`: garbage → empty; drops entries with an invalid `result` or missing picks; keeps valid ones.
- [ ] **Step 2: Run** `node --test web/tests/results.test.mjs` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `results.js`. Default `id` = `` `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` ``, default `now` = `new Date().toISOString()`.
- [ ] **Step 4: Run** `node --test web/tests/results.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): result log model`.

### Task 6: Result buttons and My results view

**Files:**
- Modify: `web/index.html`, `web/styles.css`, `web/js/app.js`

**Interfaces:**
- Consumes: everything `results.js` produces (Task 5); `app.prediction` (`draftPrediction` result: `complete`, `ok`, `probability`, `lens`).

- [ ] **Step 1: Implement**:
  - `app.results` loaded at startup with `deserializeResults(localStorage[RESULTS_STORAGE_KEY])`, persisted after each change (wrapped).
  - `renderPredictionBar`: when `app.prediction.complete` and `(app.draft.enemyFlex ?? []).length === 0`, append `Result:` + two buttons `Won` / `Lost` (`data-action="log-result" data-result="won|lost"`); when `latestEntryFor` matches, the text reads `Logged:` and the matching button has `aria-pressed="true"`; tapping the other changes the entry.
  - Logging uses `probability: app.prediction.ok ? app.prediction.probability : null`, `lens: app.draft.modelLens`.
  - Header button `My results` (`data-action="open-results"`) opens `#results-modal` built like `#how-modal` (focus, Escape, close button; counts as `modalOpen` for Task 4). Body from `summarizeResults`: record line; `App's call: right X of Y (Z%)` (or `No calls yet.`); `Too few games to judge the app yet (N of 20).` when `!enoughGames`; bands table; last 20 entries newest first (date, our five, enemy five by name, estimate %, result, delete `data-action="delete-result" data-id`); buttons `Export CSV` (Blob download `mlbb-results-YYYY-MM-DD.csv`) and `Clear all` (`window.confirm("Delete all N logged games? This cannot be undone.")`).
- [ ] **Step 2: Run** `npm test` — Expected: all PASS.
- [ ] **Step 3: Browser check**: fill a 5v5 board with the command bar → `Result: Won · Lost` appears → `Won` → `Logged:` with Won pressed → `Lost` changes it (still one entry in My results) → Export CSV downloads a file with the header row → delete row works → Reset keeps the log; no console errors.
- [ ] **Step 4: Commit** `feat(web): log results and My results view`.

### Task 7: Share link encoding

**Files:**
- Create: `web/js/share.js`
- Test: `web/tests/share.test.mjs`

**Interfaces:**
- Consumes: `canAssignFlex`, `MAX_BANS`, `MODEL_LENSES`, `createEmptyDraft` from `state.js`.
- Produces:
  - `SHARE_VERSION = "1"`
  - `encodeBoard(draft, bundle): string` — `1.<b|r>.<lens>.<ourPicks>.<enemyPicks>.<flex>.<ourBans>.<enemyBans>`; picks are five base-36 ids in `bundle.lanes` order joined by `_`, `-` for empty; flex and bans base-36 joined by `_`, `""` when none.
  - `decodeBoard(text, bundle): null | { board: { ourSide, modelLens: string|null, ourPicks, enemyPicks, enemyFlex, ourBans, enemyBans }, dropped: number }`
  - `applySharedBoard(state, board): Draft` — replaces side, picks, flex, bans; `modelLens` only when non-null; keeps every preference and the tab; `selected: null`.
  - `shareTextFromHash(hash: string): string|null` — the text after `#d=`, `decodeURIComponent`d, else `null`.

- [ ] **Step 1: Write the failing tests** (`makeBundle({ heroCount: 40 })` so ids reach base-36 two digits):
  - Round trip: a board with picks on both sides, an empty slot, flex `[id]`, bans → `decodeBoard(encodeBoard(d))` equals it, `dropped 0`; id `36` encodes as `10`.
  - Both teams banning the same hero → both bans kept (Review Focus 3).
  - Unknown id `zz` in enemy picks → slot empty, `dropped 1` (Review Focus 4).
  - A hero both banned and picked → the pick dropped; the same hero in both teams' picks → the second (enemy) dropped; 6 bans for one team → 5 kept, `dropped 1`; flex that no longer fits open lanes → dropped.
  - Lens `"zzz"` → `modelLens null`; side `"r"` → `ourSide "red"`.
  - `null` for: version `"2"`, wrong section count, side `"x"`, `""`, `"garbage"`.
  - `applySharedBoard` keeps `preferPool`, `soundsEnabled`, `tab`, `laneFocus`.
  - `shareTextFromHash("#d=1.b.ranked....")` → the text; `"#x=1"` and `""` → `null`.
- [ ] **Step 2: Run** `node --test web/tests/share.test.mjs` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `share.js`. Precedence when decoding: bans first (duplicates within a team dropped, max `MAX_BANS`), then our picks, enemy picks, flex in that order, dropping a hero already banned or placed.
- [ ] **Step 4: Run** `node --test web/tests/share.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): share link encoding`.

### Task 8: Share link UI and README

**Files:**
- Modify: `web/index.html`, `web/styles.css`, `web/js/app.js`, `README.md`

**Interfaces:**
- Consumes: `encodeBoard`, `decodeBoard`, `applySharedBoard`, `shareTextFromHash` (Task 7).

- [ ] **Step 1: Implement**:
  - Header button `Copy link` (`data-action="copy-link"`, `title="Opens this board for anyone running this app at the same address"`). Builds `location.origin + location.pathname + "#d=" + encodeURIComponent(encodeBoard(...))`; `navigator.clipboard.writeText` → toast `Link copied.`; on failure show a read-only `#share-fallback` input with the link, selected.
  - `loadSharedFromHash()` called after `init` loads the draft and on `hashchange`: no share text → nothing; `decodeBoard` null → toast `This draft link could not be read.`; else push `boardSnapshot(app.draft)` onto `app.history`, `commit(applySharedBoard(app.draft, board), { allowAutoTab: true })`, toast `Loaded shared draft. Undo to go back.` plus ` N unknown heroes skipped.` when `dropped > 0`; always `history.replaceState(null, "", location.pathname + location.search)`.
  - README: in "How to use it during a draft" add items for Quick entry (grammar table from spec §5.2, Ctrl+Z), My results, Copy link; one line in the persistence item for `mlbb-draft-assistant:results:v1`.
- [ ] **Step 2: Run** `npm test` — Expected: all PASS.
- [ ] **Step 3: Browser check**: build a board → Copy link → open the link in a new tab with an empty board → board appears, toast shown, hash gone from the address bar, Undo returns to the empty board; a link edited to `#d=garbage` shows the error toast and changes nothing; no console errors.
- [ ] **Step 4: Commit** `feat(web): copy and open share links`.

## Final checks

- `npm test` — Expected: all pass (133 existing + new).
- `npm run benchmark` — Expected: `PASS: all medians are within the 300 ms budget.`
- `.venv/Scripts/python.exe -m unittest discover -s pipeline -t .` — Expected: `OK` (no pipeline change; confirms nothing broke).
- Stop the `draft-room-dev` preview server started for the checks.
