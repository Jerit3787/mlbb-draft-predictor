# MLBB Draft Assistant v3 — Phase 2: Engine Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate lookahead blind spots (`Claude` in Pro, `Diggie` in Ranked) and empty-board ban collapse, accelerate draft evaluation via a zero-allocation typed-array fast path (`< 80 ms` Strategy), and add blind-pick safety badges plus flex lane swaps and an `Enemy Flex` tray.

**Architecture:** Pre-flatten matrices and per-lens weights into `Float64Array` in `web/js/model.js` (`evaluateIndicesFast`), upgrade `web/js/engine.js` with integer-array neutral completion, lens/counter/synergy-aware shortlists, baseline-pool multi-threat ban denial, and joint `enemyFlex` resolution, then bump draft state to v4 (`movePick`, `enemyFlex`) and wire clean UI controls across `prediction.js`, `strategy.js`, `explain.js`, `sounds.js`, and `app.js`.

**Tech Stack:** Node.js 24+ (`node --test`, ES modules), dependency-free static HTML/CSS/JS, Python 3.14 (`unittest` parity check).

**Spec:** [2026-12-15-mlbb-draft-assistant-v3-engine-design.md](file:///e:/repo/mlbb-draft-predictor/docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v3-engine-design.md)

## Global Constraints

- Exact parity (`<= 1e-12`) between `evaluateIndicesFast` and `evaluateBoard` on both `ranked` and `pro` lenses, and unchanged Python↔JS parity (`test_parity.py`).
- Exact antisymmetry (`value(A, B) + value(B, A) = 1.0`) when `enemyFlex` is empty; no Blue/Red side intercept.
- Zero new npm or Python runtime dependencies; no frontend build step; `draft-data.json` schema unchanged.
- Median optimizer benchmark (`npm run benchmark`) must pass `< 300 ms` on all scenarios (target `< 80 ms` on empty-board Strategy).
- Backwards compatibility with v1, v2, and v3 saved drafts in `localStorage` and legacy synthetic bundles lacking `model.lenses`.

## Review Focus

1. **`evaluateIndicesFast` on legacy bundles (6 role features, no `lenses`) vs v3 bundles (`frontline`, `hard_cc`, `early_wr`, `late_wr`)** → must match `evaluateBoard` within `1e-12` on both bundle shapes without NaN (pinned in Task 1).
2. **`recommendBans` when banning the last hero eligible for an open enemy lane OR when `enemyOpenLanes === 1`** → unfillable lane still reports full denial (`ourProbabilityAfter = 1`, `enemyBestReply = null`), and `enemyOpenLanes === 1` matches exact `max_1` (pinned in Task 2).
3. **`blindSafetyInfo(row)` under `Pro · MPL` hero-only lens (`counter_edge === 0`)** → must return `null` so Pro picks are never falsely flagged as `"Counterable"` (pinned in Task 2).
4. **Conflicting `enemyFlex` + `enemyPicks` / `addPick` / `addBan` / corrupt v4 storage** → `addPick(..., "enemy", ...)` and `addEnemyFlex` reject picks that make existing `enemyFlex` unassignable, `addBan` rejects heroes in `enemyFlex`, and `deserializeDraft` drops unassignable or duplicate `enemyFlex` entries without crashing (pinned in Task 3).
5. **Undo & Reset with `enemyFlex` and `movePick`** → `boardSnapshot` / `restoreBoard` restore `enemyFlex` cleanly without touching preferences/`modelLens`, and `movePick` swaps mutually eligible heroes atomically (pinned in Task 3).

---

### Task 1: Typed-Array Fast Path (`evaluateIndicesFast` & Fast Neutral Completion)

**Files:**
- Modify: `web/js/model.js:24-280`
- Modify: `web/js/engine.js:20-215`
- Test: `web/tests/model.test.mjs`, `web/tests/neutral.test.mjs`

**Interfaces:**
- Produces:
  - `web/js/model.js`: `export function evaluateIndicesFast(bundle, teamAIdx, teamBIdx, lens = null)` returning probability `number` (zero `Set`/`Map`/object allocations in hot path), and `export function getCompiledModel(bundle)` exposing `heroCount`, `indexById`, `allyFlat`, `counterFlat`, and `getLensParams(lens)` (`{ heroWeightsF64, metaScaleW, allyScaleW, counterScaleW, frontScaleW, ccScaleW, earlyScaleW, lateScaleW, temperature }`) for Task 2.
  - `web/js/engine.js`: `valueForUs` uses internal `Int32Array(5)` + `Uint8Array(H)` `neutralCompleteIndices` + `evaluateIndicesFast` while public `neutralComplete` retains identical signature and output.

- [ ] **Step 1: Write failing parity tests in `web/tests/model.test.mjs`**

Add `test("evaluateIndicesFast matches evaluateBoard on legacy and v3 dual-lens bundles")` (Review Focus #1):
- Tests both a legacy synthetic `makeBundle()` (6 role features, no `lenses`) and a v3 dual-lens bundle (`ranked` + `pro` with `frontline`, `hard_cc`, `early_wr`, `late_wr`) across 10 disjoint lineups and swapped teams, asserting `Math.abs(evaluateIndicesFast(...) - evaluateBoard(...).probability) <= 1e-12`.

- [ ] **Step 2: Run test to verify failure**

Run: `node --test web/tests/model.test.mjs`
Expected: FAIL (`evaluateIndicesFast` not exported).

- [ ] **Step 3: Implement typed-array compilation + `evaluateIndicesFast` in `web/js/model.js` and fast `valueForUs` in `web/js/engine.js`**

- In `web/js/model.js`: inside `indexModel(bundle)`, build `Float64Array` vectors (`heroPriorF64`, `heroFrontlineF64`, `heroHardCcF64`, `heroEarlyWrF64`, `heroLateWrF64`, `allyFlat`, `counterFlat`), pre-build a `Uint8Array` role bitmask per hero index for legacy bundles, and cache compiled per-lens parameter structs (`getLensParams`). Implement `evaluateIndicesFast(bundle, teamAIdx, teamBIdx, lens)` with zero allocations (pure loop over 5×5 indices using flat `Float64Array` indexing). Export `getCompiledModel(bundle)`.
- In `web/js/engine.js`: store `modelIdx` on each compiled hero, add reusable-buffer `neutralCompleteIndices` using `Int32Array(5)` and `Uint8Array(heroCount)`, and call `evaluateIndicesFast` inside `valueForUs`.

- [ ] **Step 4: Verify tests pass and check benchmark speedup**

Run: `npm test` and `npm run benchmark`
Expected: `93/93` JS tests PASS and Strategy empty-board median drops significantly (`< 100 ms`).

- [ ] **Step 5: Commit**

```powershell
git add web/js/model.js web/js/engine.js web/tests/model.test.mjs
git commit -m "perf(engine): add Float64Array evaluateIndicesFast and allocation-free neutral completion"
```

---

### Task 2: Lens- & Counter-Aware Shortlist, Multi-Threat Ban Valuation & Blind-Pick Safety

**Files:**
- Modify: `web/js/engine.js:20-495`
- Modify: `web/js/explain.js:1-84`
- Test: `web/tests/optimizer.test.mjs`, `web/tests/explain.test.mjs`

**Interfaces:**
- Consumes: `getCompiledModel(bundle)` (`allyFlat`, `counterFlat`, `getLensParams`) from Task 1.
- Produces:
  - `web/js/engine.js`:
    - `export const BAN_THREAT_DECAY = 0.65`, `export const BAN_THREAT_MAX_M = 10`, `export function threatPoolScore(distinctReplies, mCap)`.
    - `topEnemyReplies(bundle, state, k = 12, { lens = null } = {})` unions top lens-ordered candidates (`pro` sorted by `pro.heroWeights`, `ranked` by `staticLaneScore`) + top 6 direct counters (`counterFlat > 0`) + top 4 direct synergies (`allyFlat > 0`) per open enemy lane.
    - `recommendPicks` rows include `counterDropPp` (`Math.max(0, (preReplyProbability - probability) * 100)` when `worstReply`, else `0`) and `counterAware` (`Math.abs(lensParams.counterScaleW) > 1e-12`).
    - `recommendBans` computes baseline reply pool once (`M = enemyOpenLanes === 1 ? 1 : Math.min(10, enemyOpenLanes * 2)`), filters each candidate ban out of the baseline pool for `banValuePp = (noBanThreat - afterThreat) * 100` (preserving exact unfillable-lane full denial), adds `baseline.enemyThreat` and `row.enemyThreatAfter`.
  - `web/js/explain.js`: `export const BLIND_SAFE_MAX_PP = 1.0`, `export const BLIND_RISKY_MIN_PP = 2.5`, `export function blindSafetyInfo(row)`.

- [ ] **Step 1: Write failing tests in `web/tests/optimizer.test.mjs` and `web/tests/explain.test.mjs`**

In `web/tests/optimizer.test.mjs`:
- Real-bundle test: under `lens: "pro"` on empty board, `topEnemyReplies(bundle, emptyState, 12, { lens: "pro" })` returns `Claude` at rank #1 (not `Melissa`).
- Real-bundle test: under `lens: "ranked"` with `ourPicks.roam = Atlas`, `topEnemyReplies` includes `Diggie` even though Diggie is static rank #16 in Roam.
- Real-bundle test: under `lens: "ranked"` on empty board, `recommendBans` returns strictly positive, monotonically non-increasing `banValuePp` for at least the top 5 threats (no negative Valir bug, no 0.00 pp collapse).
- Synthetic test (Review Focus #2): when `enemyOpenLanes === 1`, `recommendBans` `banValuePp` equals exact `max_1` drop `(baseline.enemyProbability - after.enemyProbability) * 100`; and banning the last hero eligible for an open enemy lane still reports `ourProbabilityAfter === 1`, `enemyBestReply === null`.
- Synthetic test (Review Focus #3): `recommendPicks` sets `counterAware: true` on `ranked` (with `counterDropPp >= 0`) and `counterAware: false` on a `pro` hero-only lens (`counter_edge === 0`).

In `web/tests/explain.test.mjs`:
- `test("blindSafetyInfo classifies counterDropPp and returns null when not counterAware or no worstReply")` (Review Focus #3).

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test web/tests/optimizer.test.mjs web/tests/explain.test.mjs`
Expected: FAIL (missing `blindSafetyInfo`, `Claude` missed at `k=12`, `Diggie` missed, `banValuePp` collapse).

- [ ] **Step 3: Implement lens/counter shortlist, multi-threat bans & `blindSafetyInfo`**

- Update `compileBundle`, `topEnemyReplies`, `recommendPicks`, and `recommendBans` in `web/js/engine.js` per Spec §5.2–5.4.
- Update the existing `ban rows rank the reductions in the enemy's best pick` test in `web/tests/optimizer.test.mjs` to validate the new filtered threat-pool formula (`threatPoolScore`) alongside exact `enemyOpenLanes === 1` equivalence.
- Add `BLIND_SAFE_MAX_PP`, `BLIND_RISKY_MIN_PP`, and `blindSafetyInfo` in `web/js/explain.js`.

- [ ] **Step 4: Run full JS test suite & benchmark**

Run: `npm test` and `npm run benchmark`
Expected: all JS tests PASS and all 5 benchmark medians `< 80 ms` (well under 300 ms budget).

- [ ] **Step 5: Commit**

```powershell
git add web/js/engine.js web/js/explain.js web/tests/optimizer.test.mjs web/tests/explain.test.mjs
git commit -m "feat(engine): add lens/counter shortlist, multi-threat ban denial and blind-pick safety"
```

---

### Task 3: Flex State v4 (`movePick`, `enemyFlex`, `canAssignFlex`) & Engine/Prediction/Strategy Integration

**Files:**
- Modify: `web/js/state.js`
- Modify: `web/js/engine.js`
- Modify: `web/js/prediction.js`
- Modify: `web/js/strategy.js`
- Test: `web/tests/state.test.mjs`, `web/tests/optimizer.test.mjs`, `web/tests/prediction.test.mjs`, `web/tests/strategy.test.mjs`

**Interfaces:**
- Produces:
  - `web/js/state.js`: `DRAFT_VERSION = 4`, `canAssignFlex(bundle, enemyPicks, enemyFlexIds)`, `movePick(state, bundle, side, fromLane, toLane)`, `addEnemyFlex(state, bundle, heroId)`, `removeEnemyFlex(state, heroId)`, `assignEnemyFlex(state, bundle, heroId, lane)`; v1/v2/v3→v4 migration adding `enemyFlex: []`; `boardSnapshot`/`restoreBoard` include `enemyFlex`.
  - `web/js/engine.js`: `export function resolveEnemyFlex(bundle, ourPicks, enemyPicks, enemyFlex = [], bannedIds = [], { lens = null } = {})` returning `{ enemyPicks, probability }`; joint `enemyFlex` resolution in `topEnemyReplies`, `recommendPicks`, and `recommendBans`.
  - `web/js/prediction.js`: `draftPrediction` includes `enemyFlex` in `enemyPicks` count, `empty` check, and resolves `enemyFlex` via `resolveEnemyFlex`.
  - `web/js/strategy.js`: `teamProfile(bundle, picksMap, extraFlexIds = [])` and `buildStrategyRead` include `draft.enemyFlex`.

- [ ] **Step 1: Write failing tests across `state.test.mjs`, `optimizer.test.mjs`, `prediction.test.mjs`, and `strategy.test.mjs`**

- `state.test.mjs` (Review Focus #4 & #5):
  - `DRAFT_VERSION === 4` with `enemyFlex: []`; v1/v2/v3 migrate cleanly to v4.
  - `movePick` moves a flex hero into an empty eligible lane, swaps two mutually eligible heroes atomically, and rejects ineligible moves/swaps.
  - `addEnemyFlex` / `removeEnemyFlex` / `assignEnemyFlex`, backtracking rejection when adding a flex hero or lane pick makes `enemyFlex` unassignable, `addBan` rejecting `enemyFlex` heroes, `deserializeDraft` dropping corrupt/unassignable `enemyFlex`, and `undoDraft`/`resetBoard` handling `enemyFlex` cleanly.
- `optimizer.test.mjs`:
  - `resolveEnemyFlex` chooses the open eligible lane that maximizes enemy win probability; `topEnemyReplies` with `enemyFlex = [flexHero]` jointly tests replies in a lane that `flexHero` could occupy by shifting `flexHero` to its other eligible lane.
- `prediction.test.mjs`: `draftPrediction` counts `enemyFlex` in `enemyPicks` and evaluates via `resolveEnemyFlex`.
- `strategy.test.mjs`: `teamProfile` and `buildStrategyRead` count `enemyFlex` toward enemy picks, roles, frontline, CC, and exclude them from pool options.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test web/tests/state.test.mjs web/tests/optimizer.test.mjs web/tests/prediction.test.mjs web/tests/strategy.test.mjs`
Expected: FAIL (`movePick`, `addEnemyFlex`, `resolveEnemyFlex` not defined).

- [ ] **Step 3: Implement Task 3 across `state.js`, `engine.js`, `prediction.js`, and `strategy.js`**

- Implement `canAssignFlex`, `movePick`, `addEnemyFlex`, `removeEnemyFlex`, `assignEnemyFlex`, v4 serialization/migration, and `enemyFlex` guards in `web/js/state.js` (updating existing `version === 3` assertions in `state.test.mjs` to `4`).
- Implement `resolveEnemyFlex` (exact backtracking over ≤5 flex heroes, memoized per call) and joint flex reply enumeration in `web/js/engine.js`.
- Update `web/js/prediction.js` and `web/js/strategy.js` to include `draft?.enemyFlex ?? []`.

- [ ] **Step 4: Run full JS test suite**

Run: `npm test`
Expected: all JS tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add web/js/state.js web/js/engine.js web/js/prediction.js web/js/strategy.js web/tests/state.test.mjs web/tests/optimizer.test.mjs web/tests/prediction.test.mjs web/tests/strategy.test.mjs
git commit -m "feat(flex): add v4 state movePick/enemyFlex and joint engine/prediction/strategy support"
```

---

### Task 4: Flex Lane-Swap UI, Enemy Flex Strip & Blind-Pick Safety Badges

**Files:**
- Modify: `web/index.html:90-116`
- Modify: `web/styles.css`
- Modify: `web/js/sounds.js`
- Modify: `web/js/app.js`
- Test: `web/tests/sounds.test.mjs`

**Interfaces:**
- Consumes: `movePick`, `addEnemyFlex`, `removeEnemyFlex`, `assignEnemyFlex`, `canAssignFlex` (Task 3), `blindSafetyInfo` (Task 2).
- Produces:
  - Compact lane-swap button(s) on filled multi-lane pick slots (`data-action="move-pick"`).
  - Enemy `Flex / lane TBD` strip inside `#enemy-panel` (`data-action="add-enemy-flex"`, `data-action="assign-enemy-flex"`, `data-action="remove-enemy-flex"`).
  - Blind-pick safety badge (`Safe blind` / `Counterable`) on primary Pick cards and `Counter drop` line in Hero detail when `blindSafetyInfo(row)` is non-null.
  - `soundForAction` maps `"addEnemyFlex"` → `"enemyPick"`.

- [ ] **Step 1: Write failing sound test in `web/tests/sounds.test.mjs`**

Add assertion `assert.equal(soundForAction(before, "addEnemyFlex", { heroId }), "enemyPick")`.

- [ ] **Step 2: Run sound test to verify failure**

Run: `node --test web/tests/sounds.test.mjs`
Expected: FAIL (`null` instead of `"enemyPick"`).

- [ ] **Step 3: Implement `sounds.js`, `index.html`, `styles.css`, and `app.js` UI updates**

- In `web/js/sounds.js`: handle `"addEnemyFlex"` → `"enemyPick"`.
- In `web/index.html` & `web/styles.css`: add `#enemy-flex-row` inside `#enemy-panel`, style `.flex-strip`, `.flex-chip`, `.slot-swap-btn`, and `.blind-badge` (`.safe` / `.risky`).
- In `web/js/app.js`:
  - Render compact swap buttons on filled pick rows when the hero has another eligible lane that is either empty or holds a hero mutually eligible for the current lane (`data-action="move-pick"`).
  - Render `#enemy-flex` chips with one-click assign buttons for each open eligible lane (`data-action="assign-enemy-flex"`) and `×` remove (`data-action="remove-enemy-flex"`), plus `+ Flex` button when `filledEnemyPicks + enemyFlex.length < 5` opening the hero picker in `purpose: "flex"` mode (filtering out blocked heroes and heroes failing `canAssignFlex`).
  - Render `blindSafetyInfo(row)` badge on primary Pick cards (`safe` / `risky`) and `Counter drop` line in Hero detail when non-null.
  - Update Ban tab subheader & `How it works` bullet to describe multi-threat enemy pool denial and flex handling.

- [ ] **Step 4: Run full JS test suite**

Run: `npm test`
Expected: all JS tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add web/index.html web/styles.css web/js/sounds.js web/js/app.js web/tests/sounds.test.mjs
git commit -m "feat(web): add flex lane swaps, Enemy Flex tray and blind-pick safety badges"
```

---

### Task 5: Full Verification, Benchmark Check & Documentation Update

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Run full test & benchmark suite**

Run:
1. `npm test`
2. `.venv\Scripts\python -m unittest discover -s pipeline\tests -v`
3. `npm run benchmark`
Expected: all JS tests PASS, all 67 Python tests PASS, and all 5 benchmark medians `< 300 ms` (Strategy empty board `< 80 ms`).

- [ ] **Step 2: Update `README.md` with Phase 2 engine features, state v4, and new benchmark timings**

Document typed-array fast path, lens/counter/synergy shortlist, multi-threat ban denial, blind-pick safety (`counterDropPp`), flex lane swaps + `Enemy Flex` tray (state v4), updated test counts, and exact measured benchmark numbers.

- [ ] **Step 3: Commit**

```powershell
git add README.md
git commit -m "docs: document Phase 2 engine upgrade, flex picks and v4 state"
```
