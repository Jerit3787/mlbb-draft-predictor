# Weekly Refresh Implementation Plan

> **For agentic workers:** Executing inline via `superpowers:executing-plans` (Native mode, as for earlier plans in this repo), TDD per task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild, check and commit the app's data every Monday, and show the data's age in the app.

**Architecture:** The existing Monday workflow gains a full `pipeline.refresh --no-train`, a publish gate and both test suites. `--no-train` recomputes everything ranked and carries the Pro lens over by hero ID. Pro item evidence moves to a committed archive that only grows.

**Tech Stack:** Python (numpy/scipy/requests, `unittest`), browser ES modules (`node:test`), GitHub Actions.

**Spec:** [2026-12-28-weekly-refresh-design.md](../specs/2026-12-28-weekly-refresh-design.md)

## Global Constraints

- No new npm or Python dependencies; no network calls during a draft.
- The raw weekly snapshot is committed and pushed before anything that can fail.
- The Pro lens does not change unless training is run.
- Python/JS parity stays at 9 decimals; benchmark medians stay under 300 ms.
- Item-source requests use 2 retries. The header turns amber from 10 days.

## Review Focus

1. A match archived on the day it was played, before Rone filled in its items: it must be fetched again later (Task 1).
2. A hero ID inserted in the middle of the list: Pro weights must follow the hero, not the position (Task 2).
3. Rone omits a hero from the rate table: the bundle must be refused, not published with a 0% win rate (Task 3).
4. A refresh that crosses midnight UTC: a one-day difference must not block publishing (Task 3).
5. A viewer whose local date is behind the UTC snapshot date: show "from today", never a negative age (Task 5).

---

### Task 1: Pro item archive

**Files:** create `pipeline/pro_item_archive.py`, `pipeline/tests/test_pro_item_archive.py`; modify `pipeline/config.py`, `pipeline/item_insights.py`, `pipeline/rone_expand.py`, `pipeline/build_dataset.py`, `pipeline/refresh.py`.

**Interfaces — produces:**
- `config.PRO_ITEMS_ARCHIVE = EXTERNAL_DIR / "rone_pro_items.json"`
- `load_archive(path) -> dict[str, dict]` keyed by raw cache stem (`extra_esports_id_match_1036`); `{}` when missing
- `matches_from_raw(raw_dir) -> dict[str, dict]`; record: `{"date": str | None, "games": [{"n": int, "teams": [{"win": bool | None, "players": [[hero_name, [item_id, ...]], ...]}, ...]}]}`
- `merge_matches(old, new) -> dict[str, dict]`; `update_archive(raw_dir, path) -> {"matches", "games", "added"}`
- `is_settled(record, today) -> bool`: dated at least 14 days before `today`
- `load_pro_item_rows(raw_dir, heroes, items, base_map, archive_path=None)`: rows from archive merged with raw
- `fetch_item_sources(..., archive_path=None)`: skips settled archived matches even with `force`; result gains `errors`

- [x] Tests: compacting the two fixture matches keeps names, item IDs, winners and dates; rows built from an archive alone equal rows built from raw; merging keeps matches absent from the new fetch, replaces a repeated match only when the new copy has at least as many games and filled item slots, and keeps a known date; a match with no games is not archived; a 13-day-old match is not settled and a 14-day-old one is; `fetch_item_sources` skips a settled match and requests an unsettled one; a failed download appears in `errors`.
- [x] Run them, see them fail; implement; see them pass.
- [x] `run_refresh` prints `N item-source downloads failed:` and each path. `_fetch_everything` updates the archive and its `source_files.json` entry.
- [x] Commit.

### Task 2: `--no-train` refreshes everything except the Pro lens

**Files:** modify `pipeline/train_model.py`, `pipeline/refresh.py`, `pipeline/tests/test_model.py`, `pipeline/tests/test_export_refresh.py`.

**Interfaces — produces:** `refresh_ranked(processed_dir, output_dir) -> dict` (metrics); `run_refresh(..., ranked_fn=None)`, called instead of training when `skip_train`.

- [x] Tests: train a small world, change rates and pair matrices, insert a hero in the middle of the ID order, call `refresh_ranked`. Assert ranked fields (`heroIds`, `heroPrior`, `rankPriors`, matrices, hero vectors, `rankedLens` metrics) equal what a full training run writes; each old hero keeps its Pro weight by ID; the new hero's is `0`; temperature, `training` and Pro metrics are unchanged. A `full` Pro lens and a missing model each raise a `ValueError` that says to run training. `run_refresh(skip_train=True)` calls fetch, build, ranked, export in that order.
- [x] Run them, see them fail. Implement by extracting the ranked fields, ranked metrics and chronological split from `train_and_validate` so both paths share them; see them pass.
- [x] Commit.

### Task 3: Publish gate

**Files:** create `pipeline/check_bundle.py`, `pipeline/tests/test_check_bundle.py`.

**Interfaces — produces:** `check_bundle(new, old, snapshot) -> list[str]`; CLI `python -m pipeline.check_bundle --baseline PATH`, exit 1 with one line per problem.

- [x] Tests, one per rule in spec 4.4, plus: a clean pair returns `[]`; a 7 pp win-rate move is allowed; a one-day date gap passes and two days fails; several problems are all listed; the CLI exits 1 on a problem and 0 when clean.
- [x] Run them, see them fail; implement; see them pass.
- [x] Commit.

### Task 4: Tests stop pinning live data

**Files:** modify `web/tests/optimizer.test.mjs`, `web/tests/counterbuild.test.mjs`, `pipeline/tests/test_external_data.py`.

- [x] Counter claims move to a synthetic bundle: a direct counter raises a hero's counter term and win chance, and brings a hero outside the static top 12 into the reply shortlist. A hero only the Pro lens rates highly enters the Pro shortlist. (Not checked on the real bundle: simulated drift moved that gap by up to 1.3 pp.)
- [x] Real-bundle checks become structural: bans stay positive and ordered; build swaps only use known items; timing unchanged. The hero count compares with `heroes.json`.
- [x] All tests pass on both the 15 December and the refreshed bundle.
- [x] Commit.

### Task 5: Data age in the header

**Files:** create `web/js/dataAge.js`, `web/tests/dataAge.test.mjs`; modify `web/js/app.js`, `web/styles.css`.

**Interfaces — produces:** `dataAge(snapshotDate, now = new Date()) -> { days: number | null, label: string, stale: boolean }`

- [x] Tests: 0 days `data from today`; 1 `data 1 day old`; 9 not stale; 10 `data 10 days old`, stale; a future date counts as 0; a missing or malformed date gives `data date unknown`, not stale; the count uses calendar days, not hours.
- [x] Run them, see them fail; implement; see them pass.
- [x] Chip reads `Mythic · Patch 2.1.18 · data 3 days old`, with `Snapshot 2026-12-28` as tooltip; when stale it adds ` · run git pull` and turns amber. Check in a browser at both states.
- [x] Commit.

### Task 6: Monday job, first refresh, docs

**Files:** modify `.github/workflows/meta-weekly.yml`, `docs/data-and-commands.md`, `docs/development.md`, `docs/model.md`, `docs/usage.md`, `data/external/SOURCES.md`, `README.md`, `CHANGELOG.md`; regenerate `web/data/`, `data/processed/`, archive.

- [x] Workflow per spec 4.1: snapshot commit and push, copy the current bundle aside, refresh, gate, Python tests, JS tests, commit, `git pull --rebase`, push. 60-minute timeout; `concurrency` group without cancelling.
- [x] Refresh the app data on this branch and seed the archive; pass the gate, both suites, the benchmark and `pipeline.external_data`.
- [x] Break the bundle on purpose in a throwaway copy and confirm the gate stops the sequence before the commit.
- [ ] Push, run the workflow on this branch, and confirm its commit.
- [x] Commit docs.
