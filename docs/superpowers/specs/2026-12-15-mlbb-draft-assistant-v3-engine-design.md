# MLBB Draft Assistant v3 — Phase 2: Engine Upgrade Design

Date: 2026-12-15
Status: Draft for partner approval
Builds on: `docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v3-model-design.md` (Phase 1, merged to `main`)
Roadmap position: Phase 2 of 4 (`1: Model v3` ✓ → `2: Engine` → `3: Strategy & Builds` → `4: Live-Draft UX`)

---

## 1. Intent and why

Phase 1 fixed the model layer (Dual Lens `Ranked · Mythic` + Elo-deconfounded `Pro · MPL`, `META_PICK_SHRINK = 0.002`), making recommendations genuinely synergy- and counter-aware. Empirical inspection of `web/js/engine.js` against the rebuilt v3 bundle exposed four concrete engine bottlenecks that directly limit draft quality and speed:

1. **Lens & counter shortlist blind spots:** `topEnemyReplies` currently scores only the top `12` heroes per lane ranked by Mythic static lane score (`heroPrior + laneFit`).
   - Under the **Pro · MPL** lens, top pro heroes outside the Mythic top-12 are completely invisible: on an empty board, `k = 12` thinks the enemy's best pick is `Melissa (53.86%)`, missing **`Claude (55.95%)`** and **`Kimmy (54.81%)`** — a **+2.09 pp** lookahead error.
   - Under the **Ranked · Mythic** lens, niche counter-picks below static rank 12 (e.g., **Diggie is #16 of 34 in Roam**) are pruned before lookahead even tests them when you lock Atlas.
2. **Empty-board ban compression (`0.0 pp` for 129/133 heroes):** `recommendBans` measures only the drop in the enemy's single `#1` reply (`max_1`). During the blind 3-ban wave at the start of every ranked draft (when the enemy has 5 open pick slots), banning the `#2`, `#3`, `#4`, or `#5` strongest threat leaves `#1` available and reports `0.00 pp` denial. On the current bundle, only 4 of 133 heroes show `> 0.01 pp` on an empty board.
3. **Hot-loop allocation overhead:** Empty-board Strategy takes `~232 ms` because ~20,000 inner calls to `evaluateBoard` allocate `Set`s, copy/sort arrays, and perform 2D JS array lookups. Expanding the shortlist without optimizing the hot loop would risk breaching the 300 ms budget.
4. **Flex-pick friction (30 of 133 heroes):** Multi-lane heroes (Arlott, Chou, Kalea, Ruby, Edith, Harith, Jawhead, etc.) force players to guess an enemy's lane immediately on first pick and delete + re-pick if the enemy flexes it later. Early picks also lack a clear signal separating safe blind picks from easily countered picks.

---

## 2. Approaches considered

1. **Approach 1 — Focused Engine Core + Flex Handling (Chosen)**
   - **Typed-array fast path** (`Float64Array` flat matrices + zero-allocation index evaluator in `model.js`/`engine.js`), preserving exact mathematical parity (`1e-12`) while cutting empty-board Strategy latency to `< 60 ms`.
   - **Lens- and counter-aware enemy reply shortlist** in `topEnemyReplies` (union of lens-ranked lane candidates + direct counter-picks against our locked picks + direct ally synergies with enemy locked picks).
   - **Multi-threat ban valuation** (`recommendBans`) using exponentially weighted top-`M` distinct-hero threats (`M = min(5, enemyOpenLanes)`, collapsing to exact `max_1` when 1 slot remains) so all top ban targets in the blind ban wave carry meaningful, monotonically ordered denied edge.
   - **Blind-pick safety** (`counterDropPp = (preReplyProbability - probability) * 100`) on Pick rows with crisp `Safe blind` / `Counterable` badges when the enemy still has open pick slots.
   - **Flex lane swaps & Enemy Flex tray:** one-click move/swap any filled multi-lane hero between eligible lanes, plus an optional `enemyFlex` tray for enemy heroes whose lane isn't revealed yet (engine resolves them to the enemy's strongest legal lane assignment).
   - *Tradeoff:* Preserves the fast, zero-friction freeform board ideal for 30-second Mythic ranked timers while fixing every algorithmic blind spot.

2. **Approach 2 — Full Engine Core + Guided Ranked 10-Ban & Fearless Turn Stepper (Rejected for Phase 2)**
   - Everything in Approach 1, plus turn-by-turn pick/ban order enforcement (`B1 → R1/R2 → … → R5`) and Bo3/Bo5 Fearless series lockouts.
   - *Tradeoff:* Heavy state/UI complexity that fights simultaneous blind Mythic bans and frequent lane/order swaps during 30-second phone timers. Better kept as a separate optional tournament feature later if needed.

---

## 3. Goals

1. **Zero-allocation typed-array evaluation fast path:**
   - Pre-flatten `allyMatrix`, `counterMatrix`, `heroPrior`, `heroFrontline`, `heroHardCc`, `heroEarlyWr`, `heroLateWr`, and per-lens `heroWeights` / `otherWeights` / `otherScales` into `Float64Array` inside `indexModel(bundle)` in `web/js/model.js`.
   - Export `evaluateBoardFast(bundle, teamAIdx, teamBIdx, lensKey)` (pure index-array evaluator using zero `Set`/`Map`/object allocations in the hot loop, matching `evaluateBoard` to `<= 1e-12`), used internally by `engine.js` during `valueForUs` / `topEnemyReplies` search while keeping `evaluateBoard` API and Python/JS parity untouched.
   - Target: empty-board Strategy median `< 80 ms` (well below the 300 ms budget even with the expanded counter-aware shortlist and multi-threat bans).
2. **Lens- and counter-aware `topEnemyReplies` shortlist:**
   - Keep `staticLaneScore(bundle, heroId, lane)` unchanged for neutral completion and lane tie-breaks (preserving `neutral.test.mjs` and `state.js` auto-lane assignment).
   - Add lens-aware hero ordering in `compileBundle`:
     - Under `ranked` (or bundles without `lenses`): order per-lane static candidates by `staticLaneScore`.
     - Under `pro` (when `model.lenses.pro` exists): order per-lane static candidates by `pro.heroWeights[idx]` descending (ties: `staticLaneScore` desc, hero ID asc), so top Pro heroes like Claude and Kimmy are always in the top 12.
   - For each open enemy lane, build the candidate set as the **deduplicated union** of:
     - Top `Math.max(limit, 12)` available heroes by active-lens lane order;
     - When `ourLockedIds.length > 0` and the active lens has non-zero `counter_edge` weight: top `6` available heroes for that lane by direct counter score `Σ_{a∈ourLocked} counterMatrix[hero, a]` (strictly `> 0`);
     - When `enemyLockedIds.length > 0` and the active lens has non-zero `ally_synergy` weight: top `4` available heroes for that lane by direct synergy score `Σ_{e∈enemyLocked} allyMatrix[hero, e]` (strictly `> 0`).
   - Result: Diggie (rank #16/34 Roam) is always evaluated when we pick Atlas, and Claude/Kimmy are always evaluated under Pro MPL.
3. **Multi-threat ban valuation (`recommendBans` — baseline-pool threat denial):**
   - Let `enemyOpenLanes` be the number of unfilled enemy pick slots (excluding `enemyFlex`, `1..5`), and `M = enemyOpenLanes === 1 ? 1 : Math.min(10, enemyOpenLanes * 2)`.
   - Compute the baseline reply pool once via `topEnemyReplies(bundle, state, Math.max(k, M * 3 + 4), { lens })`, deduplicated by `heroId` (keeping each hero's best lane) into `baselinePool` (ordered by `quickScore` descending).
   - Compute the enemy's **threat-pool score** over the top `m = Math.min(M, pool.length)` distinct-hero threats using normalized geometric weights `w_r = 0.65^r` (`r = 0..m-1`):
     `threatScore(pool, M) = (Σ_r w_r * pool[r].quickScore) / (Σ_r w_r)`.
   - For each available candidate ban `heroId`:
     - First check if banning `heroId` leaves an open enemy lane with zero legal available heroes (or breaks `canAssignFlex` for existing `enemyFlex`) — if so, report full denial (`banValuePp = noBan.threatScore * 100`, `ourProbabilityAfter = 1`, `enemyProbabilityAfter = 0`, `enemyBestReply = null`, `breakdown = noBan.breakdown`).
     - Otherwise, compute `filteredPool = baselinePool.filter(r => r.heroId !== heroId)` (holding neutral-fill fixed so banning a hero that also appeared in *our* neutral fill never creates bogus negative denial like `-0.64 pp` for Valir).
     - `afterThreat = threatScore(filteredPool, M)` and `banValuePp = (noBan.threatScore - afterThreat) * 100`.
     - Properties:
       - When `enemyOpenLanes === 1` (`M = 1`): `threatScore === topReply.quickScore` (exact `max_1`).
       - When `enemyOpenLanes > 1`: banning ANY of the enemy's top `M` distinct threats lowers `threatScore` **strictly and monotonically by threat rank (`#1 > #2 > #3 > ... > 0`)**, giving crisp, non-zero denied edge across `Top priority` (#1–3), `High priority` (#4–6), and top `Situational` (#7–10) bans while also cutting `recommendBans` latency dramatically!
     - `enemyBestReply` is `filteredPool[0]` (`{ heroId, lane }`), `enemyProbabilityAfter = filteredPool[0].quickScore`, `ourProbabilityAfter = 1 - enemyProbabilityAfter`, `enemyThreatAfter = afterThreat`, `baseline.enemyThreat = noBan.threatScore`, and `breakdown` is computed once for `filteredPool[0]` (only changing when `heroId === baselinePool[0].heroId`, otherwise reusing `noBan.breakdown`).
4. **Blind-pick safety (`counterDropPp` & `counterAware`):**
   - Every row from `recommendPicks` gains `counterDropPp = worstReply ? Math.max(0, (preReplyProbability - probability) * 100) : 0` and `counterAware = Math.abs(lensParams.counterScaleW) > 1e-12`.
   - Helper `blindSafetyInfo(row)` in `web/js/explain.js`: returns `null` when `!row?.worstReply || !row?.counterAware` (preventing false `"Counterable"` badges under a `hero_only` Pro lens where `counter_edge === 0`), `"Safe blind"` when `counterDropPp <= 1.0`, `"Moderate risk"` when `1.0 < counterDropPp < 2.5`, `"Counterable"` when `counterDropPp >= 2.5`.
   - Display a compact badge (`Safe blind` / `Counterable`) on primary Pick cards and full `Counter drop: −X.X pp (if enemy answers with Hero)` line in Hero detail whenever `blindSafetyInfo(row)` is non-null.
5. **Flex lane swaps & Enemy Flex tray:**
   - **Lane move/swap (`movePick(state, bundle, side, fromLane, toLane)` in `web/js/state.js`):**
     - If `toLane` is empty and the hero at `fromLane` is eligible for `toLane`, move it cleanly.
     - If `toLane` is occupied by hero B, swap them if hero A is eligible for `toLane` AND hero B is eligible for `fromLane` (otherwise throw a descriptive error).
     - Pushes to Undo history like any board mutation.
   - **Enemy Flex tray (`enemyFlex: number[]` in `web/js/state.js`, schema bumped to `version: 4`, v1/v2/v3 migrate cleanly with `enemyFlex: []`):**
     - Allows logging up to `openEnemySlots` enemy picks whose lane is not yet confirmed (total enemy picks = filled `enemyPicks` lanes + `enemyFlex.length <= 5`).
     - `addEnemyFlex(state, bundle, heroId)`: validates hero exists, not picked/banned/already in `enemyFlex`, and adding it leaves a valid legal lane assignment for all `enemyPicks` + `enemyFlex` (checked via small backtracking over at most 5 heroes).
     - `removeEnemyFlex(state, heroId)` and `assignEnemyFlex(state, bundle, heroId, lane)` (moves hero from `enemyFlex` into an empty eligible `enemyPicks[lane]`, pushing to Undo).
     - `boardSnapshot` / `restoreBoard` include `enemyFlex` so Undo/Reset handle flex picks identically to lane picks.
   - **Engine flex resolution (`resolveEnemyFlex(bundle, ourPicks, enemyPicks, enemyFlex, bans, { lens })`):**
     - When `enemyFlex` is empty (common case), zero overhead.
     - When `enemyFlex` is non-empty, enumerate all valid lane assignments of `enemyFlex` into open `enemyPicks` slots (with ≤5 heroes and ≤3 eligible lanes each, typically 2–6 assignments; capped cleanly if needed by deterministic lane order) and pick the assignment that **maximizes the enemy's win probability** (`1 - valueForUs(ourPicks, assignedEnemyPicks, bans, { lens })`), i.e., worst-case for us!
     - `valueForUs`, `draftPrediction`, `topEnemyReplies`, `recommendPicks`, `recommendBans`, and `teamProfile` (in `strategy.js`) all respect `enemyFlex` cleanly (in `teamProfile`, `enemyFlex` heroes count toward picks, roles, frontline, and CC/hard-CC immediately, and use their best-lane timing curve until assigned!).
   - **UI (`web/index.html`, `web/js/app.js`, `web/styles.css`):**
     - Filled pick slots for multi-lane heroes show a compact lane-swap control (pill/dropdown or quick-swap button(s) for their other eligible lane(s)) right on the slot row.
     - Enemy panel gains a compact **Flex / lane TBD** strip under the 5 lane slots with `+ Flex` (opens hero picker for any available hero that fits a remaining open enemy lane) and chips showing `[Hero · Move to Lane ×]` so once the enemy's lane is clear you assign it in one click!

---

## 4. Non-goals (deferred to Phases 3–4)

- No damage-type balance meter, sustain/mobility archetype reads, or dynamic counter-item/multi-build advisor (Phase 3).
- No keyboard command palette, fuzzy hero nicknames, match outcome logger, squad pools, or shareable URL hashes (Phase 4).
- No guided turn-by-turn pick/ban order enforcement or Fearless Draft series mode.
- No changes to the Python model training pipeline or `draft-data.json` schema (`model.json` and `model_metrics.json` remain untouched).

---

## 5. Technical specification

### 5.1 Typed-array fast path (`web/js/model.js`)

Inside `indexModel(bundle)` (cached in `WeakMap`):
- `heroCount = heroIds.length`.
- `heroPriorF64 = Float64Array.from(model.heroPrior)`
- `heroFrontlineF64`, `heroHardCcF64`, `heroEarlyWrF64`, `heroLateWrF64` (`Float64Array`)
- `allyFlat = new Float64Array(heroCount * heroCount)` where `allyFlat[i * heroCount + j] = Number(allyMatrix[i]?.[j] ?? 0)`
- `counterFlat = new Float64Array(heroCount * heroCount)` where `counterFlat[i * heroCount + j] = Number(counterMatrix[i]?.[j] ?? 0)`
- Per-lens compiled parameter structs (`compiledLenses`): `{ heroWeightsF64, metaScaleW, allyScaleW, counterScaleW, frontScaleW, ccScaleW, earlyScaleW, lateScaleW, legacyRoleScaleW, temperature }` where `metaScaleW = otherWeight / otherScale` pre-divides scales once!
- Export `evaluateIndicesFast(bundle, teamAIdx, teamBIdx, lens = null) -> number` (returns probability directly with zero allocations, taking two 5-element index arrays / `Int32Array`s).
- `evaluateBoard` continues to perform full validation (`resolveLineup`), exact `terms` / `details` breakdown, and exact `1e-12` agreement with `evaluateIndicesFast`.

### 5.2 Fast neutral completion & shortlist (`web/js/engine.js`)

- Pre-index each compiled hero with its `modelIdx` (`indexById.get(id)`) and pre-build per-lane sorted arrays for each lens:
  - `heroesByLane` (default Mythic `staticLaneScore` desc — unchanged for `neutralComplete`).
  - `lensHeroesByLane`: Map of `lensKey -> Map(lane -> compiledHero[])` where `"pro"` sorts by `proHeroWeight desc -> staticLaneScore desc -> heroId asc`, and `"ranked"` / default reuses `heroesByLane`.
- In `valueForUs`, use preallocated / lightweight integer arrays (`Int32Array(5)`) and `Uint8Array(heroCount)` `used` bitmask inside an internal `neutralCompleteIndices` fast helper so `valueForUs` avoids creating `Set`s and `{ roam, jungle, ... }` objects on every lookahead leaf — while public `neutralComplete(bundle, ourPicks, enemyPicks, bannedIds)` retains its exact signature, return shape `{ ours, theirs }`, and tie-breaking rules.
- In `topEnemyReplies(bundle, state, k = 12, { lens = null } = {})`:
  - Let `enemyFlex = state.enemyFlex ?? []`. When `enemyFlex.length === 0`, open enemy lanes are simply `lanes.filter(l => enemy[l] === null)` with zero flex overhead.
  - When `enemyFlex.length > 0`, **jointly resolve flex placement per candidate reply**: enumerate replies across every open enemy lane `lane` where `canAssignFlex(bundle, { ...enemy, [lane]: placeholder }, enemyFlex)` still holds (so logging e.g. `enemyFlex = [Gloo (roam/exp)]` still considers `Sun (exp)` with Gloo flexing to `roam`!), and score each reply via `resolveEnemyFlex(bundle, our, { ...enemy, [lane]: hero.id }, enemyFlex, bans, { lens: activeLens })` (enumerating legal assignments of `enemyFlex` into remaining open lanes, taking the assignment that maximizes `1 - valueForUs`). If `filledEnemyPicks + enemyFlex.length >= 5`, there are no open enemy pick slots left and `topEnemyReplies` returns `[]`.
  - Per flex-compatible open enemy lane, gather deduplicated candidates from:
    1. Top `Math.max(limit, 12)` available heroes in `lensHeroesByLane(activeLens).get(lane)`;
    2. If `ourLockedIdx.length > 0` and `Math.abs(lensParams.counterScaleW) > 1e-12`: top `6` available heroes in that lane with strictly positive `Σ_{a∈ourLockedIdx} counterFlat[h.modelIdx * H + a]`;
    3. If `enemyLockedIdx.length > 0` (including `enemyFlex` heroes!) and `Math.abs(lensParams.allyScaleW) > 1e-12`: top `4` available heroes in that lane with strictly positive `Σ_{e∈enemyLockedIdx} allyFlat[h.modelIdx * H + e]`.
  - Score each candidate via `1 - bestOurProb` and sort identically (`quickScore desc`, `heroId asc`, `laneIndex asc`), returning top `limit`.

### 5.3 Multi-threat ban valuation (`web/js/engine.js`)

- Export `BAN_THREAT_DECAY = 0.65` and `BAN_THREAT_MAX_M = 10`.
- Helper `threatPoolScore(distinctReplies, mCap)`:
  - Take the first `m = Math.min(mCap, distinctReplies.length)` distinct-hero replies.
  - Compute weighted mean with `w_r = Math.pow(BAN_THREAT_DECAY, r)`.
- Let `enemyOpenLanes = lanes.filter(l => enemy[l] === null).length - enemyFlex.length`. If `enemyOpenLanes <= 0`, bans are unavailable (`"Enemy team is full — nothing left to deny."`).
- `mCap = enemyOpenLanes === 1 ? 1 : Math.min(BAN_THREAT_MAX_M, enemyOpenLanes * 2)`.
- Compute `baselineReplies = topEnemyReplies(bundle, state, Math.max(k, mCap * 3 + 4), { lens: activeLens })`, deduplicate by `heroId` (keeping each hero's best lane) into `baselinePool`, and compute `noBanThreat = threatPoolScore(baselinePool, mCap)`.
- For each unblocked hero `h`:
  - Check whether adding `h` to `bans` makes the remaining board unfillable for the enemy (zero remaining legal enemy replies, checked cleanly by checking if any required lane becomes empty or calling `topEnemyReplies(..., 1)` when `h` was the last available hero in any open enemy lane). If unfillable, emit full denial (`banValuePp = noBanThreat * 100`, `ourProbabilityAfter = 1`, `enemyProbabilityAfter = 0`, `enemyThreatAfter = 0`, `enemyBestReply = null`, `breakdown = noBanBreakdown`).
  - Otherwise, filter `h` out of `baselinePool` → `filteredPool`. Compute `afterThreat = threatPoolScore(filteredPool, mCap)` and `banValuePp = (noBanThreat - afterThreat) * 100`. Top remaining reply is `top = filteredPool[0]`, `ourProbabilityAfter = 1 - top.quickScore`, `enemyProbabilityAfter = top.quickScore`, `enemyThreatAfter = afterThreat`, `enemyBestReply = { heroId: top.heroId, lane: top.lane }`, `breakdown = (top.heroId === baselinePool[0].heroId) ? noBanBreakdown : leafTerms(...)`.
- Sort rows by `banValuePp desc`, `ourProbabilityAfter desc`, hero name asc.

### 5.4 Blind-pick safety & Flex state (`web/js/state.js`, `web/js/explain.js`, `web/js/strategy.js`)

- `recommendPicks` adds `counterDropPp = worstReply ? Math.max(0, (preReplyProbability - probability) * 100) : 0` and `counterAware = Math.abs(lensParams.counterScaleW) > 1e-12` to every row.
- `web/js/explain.js`: export `BLIND_SAFE_MAX_PP = 1.0`, `BLIND_RISKY_MIN_PP = 2.5`, and `blindSafetyInfo(row) -> { level: "safe"|"moderate"|"risky", label: string } | null` (`null` if `!row?.worstReply || !row?.counterAware`).
- `web/js/state.js`:
  - `DRAFT_VERSION = 4`; state adds `enemyFlex: []`.
  - `deserializeDraft` & `restoreDraftFromStorage` accept versions `1`, `2`, `3`, and `4`; v1/v2/v3 migrate cleanly with `enemyFlex: []`. In v4, sanitize `enemyFlex` after `ourPicks`/`enemyPicks` (drop unknown/picked/banned/duplicate heroes and any hero that cannot legally be assigned to an open enemy lane alongside earlier `enemyFlex` entries; cap so `filledEnemyPicks + enemyFlex.length <= 5`).
  - Export `canAssignFlex(bundle, enemyPicks, enemyFlexIds) -> boolean` (exact backtracking over ≤5 flex heroes).
  - Export `movePick(state, bundle, side, fromLane, toLane)`, `addEnemyFlex(state, bundle, heroId)`, `removeEnemyFlex(state, heroId)`, `assignEnemyFlex(state, bundle, heroId, lane)`.
  - `boardSnapshot` / `restoreBoard` include `enemyFlex`.
  - `stateHasAnyPick` returns `true` if `enemyFlex.length > 0`.
  - `addPick` / `addBan` treat `enemyFlex` heroes as picked (cannot be picked again or banned; cannot add an `enemyPick` if doing so makes existing `enemyFlex` unassignable!).
- `web/js/strategy.js`:
  - `teamProfile(bundle, picksMap, extraFlexIds = [])` includes `enemyFlex` heroes in `pickedCount`, `roleCounts`, `frontline`, `ccSkills`, `hardCcSkills`, `hardCcTypes`, and timing (via `bestLaneForHero` curve).
  - `buildStrategyRead` passes `draft?.enemyFlex` into enemy's `teamProfile` and includes `enemyFlex` in `blockedIds`.
- `web/js/prediction.js`:
  - Counts `enemyPicks` as `filledEnemyLanePicks + enemyFlex.length`, resolves `enemyFlex` via `resolveEnemyFlex` before calling `valueForUs`, and treats `enemyFlex.length > 0` as non-empty.

---

## 6. What's left to the builder

- Exact CSS layout for the compact lane-swap button(s) on filled multi-lane pick slots and the `Flex / lane TBD` strip inside `#enemy-panel`.
- Exact wording of toast/error messages for invalid lane swaps or unassignable flex picks.
- Whether `resolveEnemyFlex` memoizes assignments per `(ourPicks, enemyPicks, enemyFlex, bans, lens)` inside a single `recommendPicks`/`recommendBans` call (recommended for speed!).
- Exact structure of new JS unit tests (must cover: `evaluateIndicesFast` parity `<= 1e-12` against `evaluateBoard` on both lenses, Diggie counter inclusion & Claude Pro-lens inclusion in `topEnemyReplies`, multi-threat `recommendBans` monotonicity on empty board & exact `max_1` collapse at 1 open slot, `counterDropPp` & `blindSafetyInfo`, `movePick` move/swap/reject, `addEnemyFlex`/`assignEnemyFlex`/backtracking constraint, v1/v2/v3→v4 migration, and Undo/Reset of `enemyFlex`).

---

## 7. Verification criteria (acceptance checks)

1. `npm test` passes all existing + new JS tests, including:
   - `evaluateIndicesFast` matches `evaluateBoard` within `1e-12` across both `ranked` and `pro` lenses.
   - Real-bundle test: under `pro` lens on empty board, `topEnemyReplies` finds `Claude` (no longer missing him behind `Melissa`).
   - Real-bundle test: under `ranked` lens when we pick Atlas, `topEnemyReplies` includes `Diggie` even though Diggie is static rank #16 in Roam.
   - Real-bundle test: under `ranked` lens on empty board, `recommendBans` produces strictly positive `banValuePp` for at least the top 5 threats (no longer collapsing to 0.00 pp after rank #1).
   - `movePick` and `enemyFlex` end-to-end state/engine/prediction/strategy tests.
2. `.venv\Scripts\python -m unittest discover -s pipeline\tests -v` still passes 100% (including dual-lens `test_parity.py`).
3. `npm run benchmark` passes with all 5 medians well below 300 ms (target: Strategy empty board `< 80 ms`).
