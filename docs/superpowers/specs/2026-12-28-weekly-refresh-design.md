# Weekly Refresh — Design Spec

Date: 2026-12-28
Status: Draft (awaiting approval)

## 1. Intent & why

Every Monday `meta-weekly.yml` saves fresh hero rates, but nothing rebuilds `web/data/draft-data.json` from them. The app still recommends from 2026-12-15 data. A full rebuild on 2026-12-28 kept only **1 of the top 10 picks** and **1 of the top 10 bans** (empty board, Ranked · Mythic), and added Dori (#134), who is missing today.

**Success:** after each Monday run, `git pull` gives an app on that week's data, with no manual refresh. If something goes wrong, the previous bundle stays in place and the run is visibly red.

## 2. Goals, non-goals, anti-goals

**Goals**
- Rebuild and commit the bundle in the Monday job, including new heroes.
- Never publish a bundle that lost data or fails the tests.
- Show the data's age in the app.

**Non-goals**
- Choosing between 1-day and 7-day rates, model blending, layout, pick order.
- Fetching new Liquipedia pro games or retraining the Pro lens on a schedule.
- Hosting the app, or updating a local copy automatically.

**Anti-goals**
- Network calls during a draft.
- Losing the raw weekly snapshot because a later step failed.
- The Pro lens changing when no new pro games were added.

## 3. What the trial run showed

A full `meta_weekly` + `refresh` was run from a clean clone on Linux (Python 3.13, Node 22).

| Finding | Consequence for the design |
| --- | --- |
| 1,209 requests took about 25 min; training about 5 min; snapshot about 1 min | A weekly full rebuild is affordable in CI |
| Dori came through complete (lane, build, combos, profile, portrait) | No special path for new heroes |
| 38% of non-zero counter cells moved by more than 0.5 pp | Refreshing win rates alone is not enough |
| The Pro lens flipped from `hero_only` to `full` with the same 11,296 pro games | Hold the Pro lens fixed in the weekly job (4.2) |
| Two pro match downloads failed with no message; item evidence fell from 522 to 510 games | Keep an archive and surface failures (4.3) |
| 3 tests failed because they pin live data | Fix them, or every new hero or meta shift blocks publishing (4.5) |

With fresh ranked data and the old Pro lens carried over, the JS suite had one failure left (a pinned Diggie/Atlas value) and Python/JS parity passed.

## 4. Design

### 4.1 Monday job (`.github/workflows/meta-weekly.yml`)

1. Collect the snapshot, then commit and push it on its own, as today.
2. Run `python -m pipeline.refresh --no-train`. The runner starts with no cache, so everything is fetched fresh.
3. Run the publish checks (4.4), then the Python tests and the JS tests.
4. If all pass, commit the bundle and `data/processed/` as `data: weekly app refresh`, rebase on `main`, and push.

Tests run inside this job because commits pushed with the workflow token do not trigger `ci.yml`. The job needs `setup-node`, a 60-minute timeout, and a `concurrency` group so a manual run cannot overlap a scheduled one. If any step from 2 onward fails, the run is red and the app data is unchanged; rerun with **Run workflow**.

### 4.2 `--no-train` keeps the Pro lens and updates everything else

Today `--no-train` reuses `model.json` whole, so `heroPrior`, `rankPriors`, the pair matrices and the hero list all stay old. New behaviour:

- Recompute from the new dataset: `heroIds`, `heroPrior`, `rankPriors`, `allyMatrix`, `counterMatrix`, frontline, hard CC, early/late vectors, the ranked lens, and the ranked-lens metrics.
- Carry over from the existing model: Pro weights (matched by hero ID, not position), temperature, `training`, and Pro metrics.
- A hero with no Pro weight gets `0` (neutral) until the next real training run.
- If the existing Pro lens is not `hero_only`, stop with a clear error: its other weights depend on the refreshed matrices and need training.

A normal `npm run refresh` still trains. Run it after adding pro games.

### 4.3 Pro item archive

Item evidence comes from Rone's current-season match pages. A clean runner sees only what Rone lists that day, so evidence would drop when a season rolls over.

- Add `data/external/rone_pro_items.json`: one compact record per finished match (match ID, date, and per game the teams, heroes, item IDs and winner).
- The refresh merges newly fetched matches by match ID and never removes any. Dataset building reads the archive instead of raw match files.
- Matches already archived are not requested again, which saves up to about 200 requests a week.
- Seed it from a refresh. Running it once on a machine with the original `data/raw/` cache recovers the 12 missing games.
- Item-source requests get 2 retries (now 0), and the refresh prints how many failed and which.
- Record the file in `SOURCES.md` and `source_files.json`.

### 4.4 Publish checks (`pipeline/check_bundle.py`)

Compares the new bundle with the committed one and exits non-zero, listing every problem, if:

- a hero from the old bundle or today's snapshot is missing from `heroes` or `model.heroIds`;
- any hero has no lane or a zero win rate;
- a hero lost its builds, combos or item affinity;
- item evidence covers fewer games than before;
- the Pro weight of an existing hero changed;
- `snapshotDate` is more than one day older than the weekly snapshot.

Large win-rate moves are allowed: they are what the refresh is for.

### 4.5 Tests that pin live data

- `optimizer.test.mjs` (Diggie vs Atlas, two tests) and `counterbuild.test.mjs` (Chastise Pauldron vs Karrie): move the hero-specific claims to fixtures that set the counter values and item evidence explicitly. Keep structural checks on the real bundle (shortlist matches exhaustive search, bans positive and ordered, timing).
- `test_external_data.py`: compare the hero count with `heroes.json` instead of `133`.

### 4.6 Data age in the header

- The header chip shows age instead of a bare date: `Mythic · Patch 2.1.18 · data 3 days old`, with the date in the tooltip.
- From 10 days it turns amber and adds `run git pull`. Ten allows for one weekly cycle plus late runs; the last two scheduled runs started 6 to 7 hours late.
- Age is a pure function of `snapshotDate` and today's local date, with unit tests for 0, 1, 9, 10 days, a future date and a missing date.

### 4.7 Docs

Update `docs/data-and-commands.md`, `docs/development.md`, `docs/model.md` and `CHANGELOG.md` for the new job, `--no-train`, the archive and the checks.

## 5. Approaches considered

1. **Full rebuild in the Monday job (selected).** One path for everything, new heroes included. Costs about 25 minutes of CI a week.
2. **Patch only win, pick and ban rates into the bundle.** Finishes in seconds, but synergy, counters, lanes and builds stay old, new heroes need a second path, and it recommends different heroes: patched data ranked Bruno first, the full rebuild Xavier.
3. **Fetch live rates when the app opens.** No commit needed, but it adds a network dependency to an app designed to work without one, and shares approach 2's gaps.

## 6. Costs and limits

- About 110 CI minutes a month.
- About 1 MB of compressed data per weekly commit before Git's delta compression. Revisit if the clone gets slow.
- The app runs locally, so updates still need `git pull`.
- `Patch 2.1.18` is Rone's label. It did not change while win rates moved sharply, so it is not proof the data is current; the age is.

## 7. Verification

- Unit tests for: `--no-train` carry-over (added hero, changed hero order, non-`hero_only` error), archive merge (new, repeated and disappeared matches), each publish check, and data age.
- Run the full job once with **Run workflow** and confirm the pushed bundle's date, hero count and Dori.
- Force one publish check to fail on a branch and confirm nothing but the snapshot is committed.
