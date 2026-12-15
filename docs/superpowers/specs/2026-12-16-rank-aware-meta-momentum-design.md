# Rank-Aware Meta & Momentum — Design Spec

Date: 2026-12-16
Status: Draft (awaiting approval)
Scope: Phase 5A (Approach 1 from data brainstorm)

## 1. Intent & Why

Draft Room currently hardcodes **7-day Mythic** aggregate rates (`rank_mythic`) for every ranked user, every Ban threat line, and every row in `Meta & pool`. Recon on the newly collected 25-window Rone Arena snapshots (`data/external/rone_weekly_meta/2026-12-15.json`) shows that MLBB rank tiers behave like materially different metas:

- **Masha:** Epic 52.4% WR (1.1% ban) → Mythic 7.3% ban → Glory 59.5% WR (59.4% ban) (`+7.1 pp` WR, `+58.3 pp` ban)
- **Marcel:** Mythic 12.8% ban → Glory 67.0% ban (`+54.2 pp`)
- **Hilda:** Epic 54.8% WR (25.9% ban) → Glory 49.1% WR (6.2% ban) (`−5.8 pp` WR, `−19.8 pp` ban)
- **Estes:** Mythic 70.1% ban → Glory 36.2% ban (`−34.0 pp`)

At the same time, the repo already commits weekly 25-window snapshots (`epic`, `legend`, `mythic`, `honor`, `glory` × `1, 3, 7, 15, 30` days + `latestVersion: "2.1.18"`) under `data/external/rone_weekly_meta/` and refreshes them every Monday via `.github/workflows/meta-weekly.yml`.

This feature brings **rank-bracket awareness** and **meta momentum** directly into Draft Room — so an Epic, Legend, Mythic, Honor, or Glory player gets hero priors, ban threat context, and meta tables matched to their actual lobby, plus clear visibility into rising and falling heroes as patches move.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Let users pick their **Rank tier** (`Epic`, `Legend`, `Mythic`, `Honor`, `Glory`; default `Mythic`) cleanly alongside the existing `Ranked` / `Pro · MPL` lens toggle.
- Adjust the `Ranked` lens hero priors (`meta` feature), neutral-completion static lane scores, Pick/Ban recommendations, Ban threat context (`<Tier> ban X% · pick Y%`), and `Meta & pool` table to the selected rank tier while keeping `rankTier === "mythic"` **bit-for-bit identical** to v3.4.
- Surface per-tier **meta momentum** (`Δ WR` and `Δ Ban` in percentage points) using week-over-week deltas (`latest 7d` vs `previous 7d`) once ≥ 2 weekly snapshots exist, falling back cleanly to `7d vs 30d` within the latest snapshot when only 1 snapshot exists.
- Surface current patch version (`meta.rankMeta.latestVersion`, e.g. `Patch 2.1.18`) in the header chip and `Meta & pool`.
- Preserve full backward compatibility: `npm run refresh -- --no-fetch` and GitHub Actions CI run from committed `data/external/rone_weekly_meta/` with zero new network calls; legacy bundles without `rankStats` / `rankPriors` continue to work unchanged.

### Non-Goals
- Do **not** alter `Pro · MPL` model training, weights, calibration, or parity — `Pro · MPL` always evaluates with the Mythic prior it was trained on.
- Do **not** fetch per-tier `/teammates`, `/counters`, `/timeline`, or `/builds` endpoints (Rone only publishes Mythic academy pairs/timelines; those stay Mythic-wide and are documented honestly).
- Do **not** add momentum into the draft win-probability logit — momentum is a descriptive meta signal (display, sorting, badges), never a hidden probability adjustment.
- Do **not** ingest AGPL-3.0 `mpl_my` data or retrain the Pro model in this phase (Pro Model v4 is a separate follow-up phase).

### Anti-Goals (would count as failure even if code runs)
- Breaking exact antisymmetry (`p(A, B) + p(B, A) = 1.0`), Python↔JS numerical parity (`places=9`), or v3.4 Mythic outputs.
- Regressing optimizer latency (all 5 benchmark medians must stay well under 300 ms, targeting ≤ 60 ms on empty-board Strategy).
- Breaking existing saved drafts (v1–v4), existing share links (v1 8-section), or existing result logs.
- Introducing any npm or Python runtime dependencies or a frontend build step.

## 3. Approaches Considered

1. **Separate `rankTier` state alongside `modelLens` + committed `rone_weekly_meta` pipeline integration (Selected).**
   - Keeps `modelLens` (`"ranked" | "pro"`) orthogonal to `rankTier` (`"epic" | "legend" | "mythic" | "honor" | "glory"`).
   - Reads multi-tier 7d/30d rates and weekly deltas from committed `data/external/rone_weekly_meta/*.json` during `build_all`, pinning `mythic` 7d rates/priors to `rank_mythic` for exact parity with v3.4.
   - Trade-off: adds one small `<select>` control in the header bar and bumps draft state schema v4 → v5 (auto-migrated).
2. **Expand `modelLens` into 6 flat lenses (`epic`, `legend`, `mythic`, `honor`, `glory`, `pro`).**
   - Rejected: duplicates full `model.lenses.*` objects 5×, clutters the segmented control on smaller viewports, breaks `MODEL_LENSES = ["ranked", "pro"]` assumptions in state/results/share tests, and loses rank-tier selection for `Meta & pool` when viewing `Pro · MPL`.
3. **UI-only `Meta & pool` rank filter (leaving engine/model fixed on Mythic).**
   - Rejected: misses the highest-value payoff — a Glory player drafting against Masha (59.5% WR, 59.4% ban) or an Epic player drafting against Hilda (54.8% WR) still receives wrong Pick/Ban rankings during the live draft.

## 4. Pipeline & Bundle Schema Design

### 4.1 Data source & precedence (`pipeline/build_dataset.py` + `pipeline/meta_weekly.py`)
Add a pure helper (e.g. `load_rank_meta(external_dir, heroes)` in `pipeline/meta_weekly.py` or a dedicated helper imported by `build_dataset.py`):
- Scans `data/external/rone_weekly_meta/*.json` sorted by filename (`YYYY-MM-DD.json`).
- If no weekly snapshots exist (e.g. minimal unit-test fixtures), returns `None` cleanly — `build_all` omits optional rank-tier fields and everything works identically to v3.4.
- When ≥ 1 snapshot exists:
  - Uses the **latest** snapshot for `epic`, `legend`, `honor`, `glory` 7-day rates (`winRate`, `pickRate`, `banRate`).
  - **Mythic pin:** `rankStats.mythic` uses the hero's existing `winRate`, `pickRate`, `banRate` from `rank_mythic` (guaranteeing exact identity when `rankTier === "mythic"`).
  - **Fallback for missing hero in a tier:** if any hero is absent in a tier's `*_7` window, falls back to its Mythic `winRate`/`pickRate`/`banRate`.
  - **Momentum computation (per hero, per tier):**
    - Both sides of any delta are always taken from `rone_weekly_meta` (never subtracting across mismatched fetch timestamps).
    - If **≥ 2 weekly snapshots** exist, the bundle uses **weekly mode** (`momentumBasis = { mode: "weekly", currentDate, previousDate, label: "7d vs prev week (" + previousDate + ")" }`):
      - For each hero and tier present in both `latest_7` and `prev_7`:
        - `wrDeltaPp = (latest_7.winRate - prev_7.winRate) * 100`
        - `banDeltaPp = (latest_7.banRate - prev_7.banRate) * 100`
        - `pickDeltaPp = (latest_7.pickRate - prev_7.pickRate) * 100`
      - If a hero or tier window is absent from `prev_7` (e.g. newly released hero or partial upstream snapshot), its deltas for that tier are `null` — never silently mixing `7d vs 30d` under a weekly label.
    - Else (**1 weekly snapshot** — true today on 2026-12-15), the bundle uses **window mode** (`momentumBasis = { mode: "window", currentDate, previousDate: null, label: "7d vs 30d" }`) comparing `<tier>_7` vs `<tier>_30` within the latest snapshot (with `null` if either window is missing for that hero):
      - `wrDeltaPp = (win_7 - win_30) * 100`
      - `banDeltaPp = (ban_7 - ban_30) * 100`
      - `pickDeltaPp = (pick_7 - pick_30) * 100`
    - Values rounded to 2 decimal places (`round(val, 2)`), `null` when unavailable.

### 4.2 Bundle fields (`web/data/draft-data.json`)
All new fields are optional so legacy bundles remain valid:
- `meta.rankMeta`:
  ```json
  {
    "tiers": ["epic", "legend", "mythic", "honor", "glory"],
    "tierLabels": {
      "epic": "Epic",
      "legend": "Legend",
      "mythic": "Mythic",
      "honor": "Honor",
      "glory": "Glory"
    },
    "defaultTier": "mythic",
    "snapshotDate": "2026-12-15",
    "latestVersion": "2.1.18",
    "momentumBasis": {
      "mode": "window",
      "currentDate": "2026-12-15",
      "previousDate": null,
      "label": "7d vs 30d"
    }
  }
  ```
- On each `heroes[i]`:
  - `rankStats`: `{ epic: { winRate, pickRate, banRate }, legend: ..., mythic: ..., honor: ..., glory: ... }` (rounded to 6 decimals, matching existing hero rates).
  - `momentum`: `{ epic: { wrDeltaPp, banDeltaPp, pickDeltaPp }, ... }` (rounded to 2 decimals).
- On `model` (`data/processed/model.json` & `bundle.model`):
  - `rankPriors`: `{ epic: [...H floats], legend: [...], mythic: [...], honor: [...], glory: [...] }` computed with the exact same `hero_prior` formula used in `train_model.py`:
    `logit(clamp(winRate, 0.01, 0.99)) * (pickRate / (pickRate + META_PICK_SHRINK))` where `META_PICK_SHRINK = 0.002`.
  - `rankPriors.mythic` equals `model.heroPrior` identically.

Bundle size impact: `133 heroes × 5 tiers × ~6 small numbers` ≈ **~45 KB** added to the current 946 KB `draft-data.json` (~4.7% increase, still < 1 MB total).

## 5. Model & Engine Design (`web/js/model.js`, `engine.js`, `prediction.js`, `strategy.js`)

### 5.1 `web/js/model.js`
- `indexModel(bundle)` compiles `model.rankPriors` (when present) into `rankPriorsF64`: a `Map<string, Float64Array>` keyed by tier, with helper `getHeroPriorF64(lens, rankTier)`:
  - When `resolvedLens === "pro"` → **always** returns `heroPriorF64` (Mythic prior; preserves exact Pro calibration/parity).
  - Otherwise (`ranked` or legacy) → returns `rankPriorsF64.get(rankTier) ?? heroPriorF64`.
- `evaluateBoard(bundle, teamAIds, teamBIds, { detailed = false, lens = null, rankTier = null } = {})` uses `getHeroPriorF64(resolvedLens, rankTier)` for the `meta` feature.
- `evaluateIndicesFast(bundle, teamAIdx, teamBIdx, lens = null, rankTier = null)` uses the exact same `Float64Array` lookup — zero extra allocations, zero latency penalty.
- Antisymmetry holds trivially because every rank prior negates cleanly under `(A, B) ↔ (B, A)`.
- Python helper in `pipeline/train_model.py` (`predict_logit` / `evaluate_board`) accepts optional `rank_tier: str | None = None`, and `pipeline/tests/test_parity.py` asserts Python↔JS parity (`places=9`) across all 5 rank tiers (`epic`, `legend`, `mythic`, `honor`, `glory`) plus `pro`.

### 5.2 `web/js/engine.js`
- `compileBundle(bundle)` caches per-tier lane tables lazily (`getTierView(rankTier)`):
  - For each hero and eligible lane:
    - Uses `rankPrior = model.rankPriors?.[tier]?.[idx] ?? model.heroPrior[idx]`
    - `pickRate = hero.rankStats?.[tier]?.pickRate ?? hero.pickRate`
    - `reliability = pickRate > 0 ? pickRate / (pickRate + META_PICK_SHRINK) : 0`
    - `laneFit = clamp(laneWinRate - hero.winRate, ±LANE_FIT_CLAMP) * reliability` (delta stays relative to Mythic `hero.winRate` because `laneWinRates` are Mythic-only, avoiding false cross-tier offset!)
    - `staticScore = rankPrior + laneFit`
  - Notice: for `tier === "mythic"` (or missing `rankStats`/`rankPriors`), this reduces identically to the existing `heroesByLane` / `laneHeroLists`!
- `staticLaneScore(bundle, heroId, lane, { rankTier = null } = {})`, `neutralComplete(..., { rankTier = null })`, `valueForUs(..., { lens = null, rankTier = null })`, `resolveEnemyFlex(..., { lens = null, rankTier = null })`, `topEnemyReplies(..., { lens = null, rankTier = null })`, `recommendPicks(..., { k, laneFocus, lens, rankTier })`, and `recommendBans(..., { k, lens, rankTier })` all accept optional `rankTier` (defaulting to `state?.rankTier ?? "mythic"` when a `state` object is passed).
- Under `Pro · MPL` lens, neutral completion & shortlist continue to use `pro` hero weights / Mythic static tie-break so `Pro · MPL` behavior is unchanged by `rankTier`.

### 5.3 `web/js/prediction.js` & `web/js/strategy.js`
- `draftPrediction(bundle, draft, { lens = null, rankTier = null } = {})` forwards `activeRankTier = rankTier ?? draft?.rankTier ?? "mythic"` to `valueForUs` / `resolveEnemyFlex` and includes `rankTier: activeRankTier` in its return object.
- `bestLaneForHero(bundle, heroId, { rankTier = null } = {})` accepts optional `rankTier` (defaulting to Mythic when omitted).

## 6. State, Share Links & Results (`web/js/state.js`, `share.js`, `results.js`)

### 6.1 State v5 (`web/js/state.js`)
- Export `RANK_TIERS = ["epic", "legend", "mythic", "honor", "glory"]` and `DEFAULT_RANK_TIER = "mythic"`.
- Bump `DRAFT_VERSION = 5`.
- Add `rankTier: DEFAULT_RANK_TIER` to `createEmptyDraft`, `resetBoard` (preserved across Reset), `serializeDraft`, and `deserializeDraft`.
- Add `setRankTier(state, tier)` validating against `RANK_TIERS` (immutable; leaves board & Undo history untouched, clears `selected: null`? No — keep `selected` just like `setModelLens`!).
- Migration: `deserializeDraft` accepts versions `1, 2, 3, 4, 5`; v1–v4 default `rankTier` to `"mythic"`; invalid `rankTier` sanitizes to `"mythic"`.
- `boardSnapshot` / `undoDraft` do **not** include `rankTier` (preference, same rule as `modelLens`).

### 6.2 Share links (`web/js/share.js`)
- Backward-compatible extension on `SHARE_VERSION = "1"`:
  - `encodeBoard` omits the 9th section when `rankTier === "mythic"` (producing exact 8-section v1 links) and appends `.<rankTier>` as a 9th section when `rankTier` is one of `epic | legend | honor | glory`.
  - `decodeBoard` accepts 5–9 sections: if a 9th section is present and in `RANK_TIERS`, sets `rankTier`; if invalid (non-empty and not in `RANK_TIERS`), returns `null` (rejects corrupt link); if absent/empty, defaults to `"mythic"`.
  - `applySharedBoard` applies `decoded.rankTier` onto the restored draft.

### 6.3 Results log (`web/js/results.js`)
- `logResult` accepts optional `rankTier` and stores `rankTier: lens === "pro" ? null : (rankTier ?? null)` on each entry (`null` on Pro games and legacy entries, and also updated if the same board's result is toggled).
- `resultsToCsv` keeps all existing 17 snake_case columns untouched in order and appends `rank_tier` as column 18 (`date,side,lens,estimate,result,our_roam,...,enemy_exp,our_bans,enemy_bans,rank_tier`). Old entries without `rankTier` and Pro entries export as an empty string in `rank_tier`.

## 7. UI & UX Design (`web/index.html`, `styles.css`, `meta.js`, `app.js`)

### 7.1 Controls & Header
- **Header chip (`#meta-chip`):** displays `<TierLabel> · Patch <latestVersion> · snapshot <date>` in Ranked mode (e.g. `Glory · Patch 2.1.18 · snapshot 2026-12-15`), or `Pro · MPL · Patch <latestVersion> · snapshot <date>` when `modelLens === "pro"` (omitting `Patch ...` if unavailable).
- **Controls bar:**
  - `Model lens` segmented toggle: `Ranked` and `Pro · MPL`.
  - `Rank tier` `<select id="rank-tier">` right beside it: `Epic`, `Legend`, `Mythic`, `Honor`, `Glory` (hidden if `!bundle.meta?.rankMeta` so legacy bundles stay clean).
  - **Behavior in `Pro · MPL` mode:** `<select id="rank-tier">` is **disabled** (with `title="Applies to the Ranked lens; Pro · MPL uses Liquipedia pro data"`) so changing it never appears to silently do nothing during a Pro draft. Players can still inspect any rank tier inside `Meta & pool` via its own `#meta-rank` selector (`§7.2`).
  - Active lens display text in prediction bar and `rec-sub`: `Ranked · <TierLabel>` when `modelLens === "ranked"`, and `Pro · MPL` when `modelLens === "pro"`.
- **Ban tab cards:** in `Ranked` mode, threat line reads `<TierLabel> ban X% · pick Y%` using `hero.rankStats?.[activeRankTier]` (falling back to `hero.banRate` / `hero.pickRate`), plus a compact momentum tag (e.g. `▲ +5.0 pp ban` or `▼ −9.1 pp ban`) when `|banDeltaPp| ≥ 3.0`. In `Pro · MPL` mode, threat line stays `Mythic ban X% · pick Y%` (no rank-tier claim).
- **Primary Pick cards (ranks 1–3, Ranked lens only):** subtle trend chip (`▲ +1.7 pp` / `▼ −0.8 pp`) when `|wrDeltaPp| ≥ 0.75` for the active rank tier, with a tooltip stating the momentum basis (`7d vs 30d` or `7d vs prev week`).

### 7.2 `Meta & pool` Modal (`web/js/meta.js` + `web/js/app.js`)
- Add `wrDeltaPp` and `banDeltaPp` to `META_SORT_KEYS`.
- `metaRowForHero(bundle, hero, { rankTier = "mythic" } = {})` reads `winRate`, `pickRate`, `banRate` from `hero.rankStats?.[rankTier]` (falling back to top-level `hero.*`) and `wrDeltaPp` / `banDeltaPp` / `pickDeltaPp` from `hero.momentum?.[rankTier]`.
- `filterAndSortMetaHeroes(bundle, { search, lane, role, rankTier, sortKey, sortDir })` threads `rankTier`.
- In the `Meta & pool` modal:
  - Add a **Rank tier** `<select id="meta-rank">` in the modal filter toolbar, initialized from `app.draft.rankTier` (switching it inside Meta & pool updates the modal view immediately — or also syncs to `app.draft.rankTier`? **Design call:** keep `app.meta.rankTier` initialized to `app.draft.rankTier` on modal open, so players can peek at Glory vs Epic in the Meta table without accidentally mutating their active draft lobby; display an explicit `Viewing: <Tier>` indicator).
  - Add a compact **Movers strip** above the table (`Rising` top 3 by `wrDeltaPp` / `Falling` top 3 by `wrDeltaPp`, plus top rising ban, with basis label e.g. `Patch 2.1.18 · 7d vs 30d`).
  - Add **`Δ WR`** and **`Δ Ban`** sortable columns to the table (missing values always sort last, matching `earlyShapePp` / `lateShapePp`), and rename the ranked columns dynamically (`<Tier> WR`, `<Tier> Pick`, `<Tier> Ban`).

### 7.3 Hero Detail & `How it works`
- **Hero detail:** show a compact rank-comparison mini-line when `hero.rankStats` is present — e.g. `Glory: 59.5% WR · 59.4% ban (+0.5 pp WR, −4.6 pp ban vs 30d)` (for the active tier), with a hover/title showing all 5 tiers so players can see rank-skewed heroes at a glance.
- **`How it works`:** clearly document that the `Ranked` lens uses the selected rank tier's 7-day win/pick rates for hero priors and neutral completion while teammate synergy, counter matchups, and lane timelines remain Mythic-wide (Rone only publishes academy pair/timeline endpoints for Mythic), and document the momentum basis (`7d vs prev week` when ≥ 2 weekly snapshots exist, else `7d vs 30d`).

## 8. Builder-Check Decisions & Left to Implementation Plan

- **Decision (My call):** `app.meta.rankTier` defaults to `app.draft.rankTier` each time `Meta & pool` opens, allowing quick cross-rank comparisons inside the modal without mutating the live draft's `rankTier`.
- **Decision (My call):** When `modelLens === "pro"`, the header `<select id="rank-tier">` is disabled (with tooltip) so it never looks broken, while `Meta & pool`'s `#meta-rank` stays enabled for browsing any tier.
- **Decision (My call):** `rankStats.mythic` and `model.rankPriors.mythic` are always pinned to `rank_mythic` / `model.heroPrior`, while momentum deltas always compare two windows inside `rone_weekly_meta`. In weekly mode (≥ 2 snapshots), any hero/tier missing in `prev_7` gets `null` deltas rather than mixing `7d vs 30d` under a weekly label.
- **Decision (My call):** `resultsToCsv` appends `rank_tier` as column 18 (snake_case, preserving existing 17-column positions), and `logResult` stores `rankTier: null` for `Pro · MPL` entries.
- **Decision (My call):** Momentum thresholds for inline card pills (`|wrDeltaPp| ≥ 0.75 pp` on primary Pick cards, `|banDeltaPp| ≥ 3.0 pp` on Ban cards) are exported constants in `web/js/meta.js` so tests can verify boundary behavior directly.
- **Left to the plan:** Exact helper decomposition, CSS styling details, and per-task TDD test cases across Python (`pipeline/tests/`) and JS (`web/tests/`).

## 9. Verification Plan

1. **Python unit tests:** `load_rank_meta` (1-snapshot `7d vs 30d` fallback, 2-snapshot week-over-week priority, missing hero fallback, missing directory graceful `None`), `rankPriors` exact formula + `mythic` identity, `build_all` / `export_bundle` schema, and `test_parity.py` verifying Python↔JS parity (`places=9`) across all 5 rank tiers + `pro`.
2. **JS unit tests:** `model.test.mjs` (`evaluateBoard` & `evaluateIndicesFast` parity + antisymmetry across rank tiers, Pro lens unaffected by `rankTier`), `optimizer.test.mjs` (Glory vs Epic changes Pick/Ban ordering cleanly on real bundle — e.g. Masha rises in Glory vs Epic), `prediction.test.mjs`, `state.test.mjs` (v5 `rankTier`, v1–v4 migration, Undo/Reset preservation), `share.test.mjs` (8-section backward compatibility + 9-section non-mythic roundtrip), `results.test.mjs` (`rankTier` CSV column), `meta.test.mjs` (`rankTier` rows, `wrDeltaPp`/`banDeltaPp` sorting, movers helper).
3. **Real bundle rebuild & benchmark:** `npm run refresh -- --no-fetch`, `npm test`, `.venv\Scripts\python -m unittest discover -s pipeline\tests -v`, `npm run benchmark` (all 5 medians `< 300 ms`).
