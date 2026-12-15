# Phase 3: Strategy & Counter-Builds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** During the draft, show up to two core-item swaps for every hero on our team, only for enemy threats that pro players measurably counter, with the pro evidence in plain words.

**Architecture:** A new Python module (`pipeline/item_insights.py`) turns cached Rone item, guide and pro-match data into an item catalogue, per-hero item affinity and a pro "reaction" table, which go into the existing bundle. A new pure JS module (`web/js/counterbuild.js`) reads enemy threats from the draft and picks swaps per hero. `app.js` and `strategy.js` render the results in the hero detail panel and the Strategy tab.

**Tech Stack:** Python 3 stdlib (`unittest`), vanilla JS ES modules, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v3-strategy-builds-design.md`

**Branch:** cut `feat/v3-strategy-builds` from `feat/data-expansion` (it holds the spec and `pipeline/rone_expand.py`, whose `extra_*` cache names this plan reuses). `main` has neither.

## Global Constraints

- No change to the win model, training, engine, recommendation ranking or any win estimate.
- Bundle stays one `web/data/draft-data.json`; new fields are additive. A bundle without `items`, `itemAffinity` or `counterEvidence` hides the advice and never throws.
- Runtime is pure synchronous JS. `teamSwaps` for a full board takes under 5 ms. Existing `npm run benchmark` cases stay under 300 ms.
- `npm run refresh -- --no-fetch` rebuilds everything from cache. With the partner's `extra_*` files present, a fetching refresh makes no requests for them (cache-first, same cache names).
- `data/raw/` is git-ignored. Tests use fixtures trimmed from real cached payloads, committed under `pipeline/tests/fixtures_phase3/`.
- Repo files are CRLF; write edits with CRLF line endings.
- Python is `.venv/Scripts/python.exe` (not on PATH); tests run with `.venv/Scripts/python.exe -m unittest discover -s pipeline -t .`. JS tests: `npm test`.
- Thresholds (export each as a named constant; tests import them): `REACTION_MIN_LIFT = 0.05`, `REACTION_MIN_N = 30`, `AFFINITY_MIN = 0.05`, `LANE_MIN_BUILDS = 10`, `MAX_SWAPS_PER_HERO = 2`, `MAGIC_SHARE_MIN = 0.6`, `MAGIC_MIN_HEROES = 3`; Python keeps affinity entries with share `>= 0.03` (`AFFINITY_KEEP_MIN`).
- UI copy is fixed by spec §6.3: the strings quoted in Task 8 are exact.
- Advice is never worded as a win promise.

## Review Focus

1. **Old or partial bundle** (no `items`, `itemAffinity` or `counterEvidence`, or a hero missing `itemAffinity`): advice is hidden for that hero or everywhere, nothing throws, the Strategy tab still renders. Test owned by Task 6.
2. **Reference build shorter than 3 items, or no build for the lane**: that hero gets no swaps and no error; off-lane picks use the usual lane's build. Test owned by Task 6.
3. **Two threats competing for one hero** (≥ 2 marksmen fires both the marksman and two-marksmen threats on a tank, plus team anti-heal): never more than 2 swaps, never the same item twice, never the same slot twice, never core item 1. Test owned by Task 6.
4. **Enemy Flex heroes**: they count toward threats exactly once, the same as locked enemy picks. Test owned by Task 6.
5. **Item ids not in the catalogue** in pro rows or guides (components, removed items, blessed/enchanted boot variants like 3422 or 3573): variants fold into their base boots, everything else is ignored, and nothing crashes. Test owned by Task 3.

---

### Task 1: Item catalogue

**Files:**
- Create: `pipeline/item_insights.py`
- Create: `pipeline/tests/fixtures_phase3/equipment_expanded.json` (trimmed real `extra_global_academy_equipment_expanded.json` envelope `body`: Sea Halberd 3013, Glowing Wand 3105, Dominance Ice 3206, Athena's Shield, Radiant Armor, Chastise Pauldron, Blade Armor, Antique Cuirass, Windtalker 3005, one plain boots item, its variant 3573 "Demon Boots - Favor", one component item with non-empty `targetequipid`, one removed item if present)
- Test: `pipeline/tests/test_item_insights.py`

**Interfaces:**
- Produces: `parse_items(expanded_body: dict) -> dict[str, dict]` keyed by item id string. Each value is `{"id": int, "name": str, "icon": str, "type": str, "stats": [str], "tags": [str]}`, with `tags` sorted. Also `base_item_map(expanded_body: dict) -> dict[str, str]`, which maps every boot-variant id (34xx/35xx, name `"<Base> - <Variant>"`) to its base boots id and every finished item id to itself.
- Record shape: `body["data"]["records"][i]["data"]` with `equipid`, `equipname`, `equipicon`, `equiptypename`, `equiptips` (stat lines), `equipskilldesc` and `equipskill1..7` (passive text), `targetequipid` (empty means finished).

- [ ] **Step 1: Write the failing tests** `test_parse_items_tags_match_spec_table`, `test_parse_items_keeps_only_finished_items` and `test_base_item_map_folds_boot_variants`.

```python
items = parse_items(fixture("equipment_expanded.json"))
tagged = lambda tag: sorted(v["name"] for v in items.values() if tag in v["tags"])
self.assertEqual(tagged("antiHeal"), ["Dominance Ice", "Glowing Wand", "Sea Halberd"])
self.assertEqual(tagged("magicDefense"), ["Athena's Shield", "Dominance Ice", "Radiant Armor"])
self.assertEqual(tagged("antiAttackSpeed"), ["Chastise Pauldron"])
self.assertEqual(tagged("antiCrit"), ["Blade Armor"])
self.assertNotIn("3573", items)                    # variant boots are not catalogue entries
self.assertNotIn(COMPONENT_ID, items)              # targetequipid non-empty
self.assertEqual(base_item_map(body)["3573"], DEMON_BOOTS_ID)
```

- [ ] **Step 2: Run to verify they fail.** Run `.venv/Scripts/python.exe -m unittest pipeline.tests.test_item_insights -v`. Expected: ImportError.

- [ ] **Step 3: Implement `parse_items` and `base_item_map`.** Rules from spec §6.1:
  - Finished means `targetequipid` is empty, the type is Attack, Magic, Defense or Movement, and the name has none of "(removed)", "(Discarded)", "已废弃", "已删除".
  - Exclude 34xx/35xx variants.
  - Tags come from stats and passive text only, case-insensitive, never from names.
    - `antiHeal`: the word `Lifebane`.
    - `magicDefense`: `Extra Magic Defense` ≥ 30, or a passive that reduces Magic Damage taken.
    - `antiAttackSpeed`: a passive that reduces the attacker's Attack Speed.
    - `antiCrit`: a `Crit Damage Reduction` stat.
    - Also emit `physicalDefense`, `lastStand`, `physicalPenetration` and `magicPenetration`, excluding Movement items and items with a non-empty `targetequipid`.

- [ ] **Step 4: Run to verify they pass.** Same command. Expected: OK.

- [ ] **Step 5: Commit.** `git add pipeline/item_insights.py pipeline/tests/test_item_insights.py pipeline/tests/fixtures_phase3/equipment_expanded.json` and commit "feat(pipeline): item catalogue with counter tags".

---

### Task 2: Hero damage type and skill tags

**Files:**
- Modify: `pipeline/hero_insights.py` (`parse_hero_traits`)
- Create: `pipeline/tests/fixtures_phase3/detail_{miya,eudora,<mixed hero>}.json` (trimmed `hero_NNN_detail.json` bodies; pick the mixed hero by counting labels across the cache)
- Test: `pipeline/tests/test_hero_insights.py`

**Interfaces:**
- Produces: `parse_hero_traits(detail_body)` gains `"damageType": "physical" | "magic" | "mixed"` and `"skillTags": {"heal": bool, "shield": bool, "burst": bool, "mobility": bool}`. Existing keys are unchanged.
- Signature change: `parse_hero_traits(detail_body, roles: list[str] | None = None)`. The roles feed the no-label fallback.

- [ ] **Step 1: Write the failing tests** `test_damage_type_from_skill_labels`, `test_damage_type_fallback_without_labels` and `test_skill_tags_from_official_tags`.
  - Miya → `physical`; Eudora → `magic`; the mixed fixture → `mixed`.
  - An empty body with roles `["mage"]` → `magic`; with `["tank"]` → `physical`.
  - Eudora `skillTags["burst"]` is True; a body with a `Heal` tag gives `heal` True.

- [ ] **Step 2: Run to verify they fail.** Run `.venv/Scripts/python.exe -m unittest pipeline.tests.test_hero_insights -v`. Expected: KeyError or AssertionError.

- [ ] **Step 3: Implement.**
  - Count `Physical Damage` and `Magic Damage` labels in skill text.
  - `physical` or `magic` when one count is ≥ 3× the other, or the other is 0. Otherwise `mixed`.
  - No labels at all: `magic` if `"mage"` is in roles, else `physical`.
  - `skillTags` come from the existing `_skill_tags` per skill (case-insensitive `Heal`, `Shield`, `Burst`, `Mobility`).
  - Update the one caller in `pipeline/build_dataset.py` to pass `hero["roles"]`.

- [ ] **Step 4: Run the full Python suite.** Run `.venv/Scripts/python.exe -m unittest discover -s pipeline -t .`. Expected: OK.

- [ ] **Step 5: Commit.** Message: "feat(pipeline): hero damage type and skill tags".

---

### Task 3: Pro match rows

**Files:**
- Modify: `pipeline/item_insights.py`
- Create: `pipeline/tests/fixtures_phase3/raw/` with 2 trimmed `extra_esports_*_match_*.json` envelopes (one game with `winner` true/false, one with `winner` null; at least one player named `Wu/Zetian`; one item id that is a boot variant, one that is a component)
- Test: `pipeline/tests/test_item_insights.py`

**Interfaces:**
- Consumes: `normalize_name` (`pipeline/names.py`; `"Wu/Zetian"` already resolves through `config.HERO_NAME_ALIASES`), `base_item_map` (Task 1).
- Produces: `load_pro_item_rows(raw_dir: Path, heroes: list[dict], items: dict, base_map: dict) -> dict`, returning `{"rows": [row], "summary": {"games": int, "gamesWithWinner": int, "playerRows": int, "unmatchedHeroRows": int, "unmatchedNames": [str], "files": int}}`.
- Each row is `{"game": "<file stem>#<game number>", "team": 0|1, "heroId": int, "role": str (hero roles[0]), "items": [str] (finished ids after base mapping, deduped), "win": bool|None, "enemyHeroIds": [int]}`.
- Source files match `extra_esports_(id|ph|my)_match_*.json`. Read `body["games"][*]["teams"][*]["players"][*]` with `hero.name`, `items[*].id`, and team `winner`.

- [ ] **Step 1: Write the failing tests** `test_pro_rows_map_names_items_and_winner` and `test_pro_rows_ignore_unknown_items`.

```python
out = load_pro_item_rows(FIXTURE_RAW, heroes, items, base_map)
self.assertEqual(out["summary"]["unmatchedHeroRows"], 0)        # Wu/Zetian resolved
self.assertIn(None, {r["win"] for r in out["rows"]})            # null winner kept as None
self.assertTrue(all(len(r["enemyHeroIds"]) == 5 for r in out["rows"]))
variant_row = next(r for r in out["rows"] if r["heroId"] == HERO_WITH_VARIANT)
self.assertIn(DEMON_BOOTS_ID, variant_row["items"])
self.assertNotIn(COMPONENT_ID, variant_row["items"])
```

- [ ] **Step 2: Run to verify they fail.** Expected: AttributeError.
- [ ] **Step 3: Implement `load_pro_item_rows`.** An unmatched hero name is counted in the summary and its row is skipped. A game whose teams don't have 5 matched heroes each is still kept, with `enemyHeroIds` holding only the matched ones.
- [ ] **Step 4: Run to verify they pass.** Expected: OK.
- [ ] **Step 5: Commit.** Message: "feat(pipeline): pro match item rows".

---

### Task 4: Hero item affinity and pro reaction table

**Files:**
- Modify: `pipeline/item_insights.py`
- Create: `pipeline/tests/fixtures_phase3/guides_hero_001.json` (trimmed `extra_hero_001_academy_recommended.json` body: about 12 guides over two `game_version` values, mixed `hero.hero_lane` codes)
- Test: `pipeline/tests/test_item_insights.py`

**Interfaces:**
- Produces: `GUIDE_LANE_CODES = {"1": "exp", "2": "mid", "3": "roam", "4": "jungle", "5": "gold"}`. This was checked against single-lane heroes in the cache, where each code maps to that lane 80–99% of the time.
- Produces: `parse_hero_item_affinity(guide_body: dict, pro_rows: list[dict], items: dict, base_map: dict) -> dict` (the pro rows are this hero's), returning `{"builds": int, "items": {itemId: share}, "byLane": {lane: {"builds": int, "items": {itemId: share}}}}`.
  - A guide build is one `equip_ids` list in `data.data.equips[*]`.
  - Guides are filtered to the newest `major.minor` of `data.data.game_version`; if that leaves fewer than 10 builds, all versions are used.
  - Pro rows count only in the all-lanes figure.
  - Share = builds containing the item ÷ builds. Keep entries with `share >= AFFINITY_KEEP_MIN`, rounded to 4 dp.
- Produces: `parse_counter_evidence(rows: list[dict], heroes: list[dict], items: dict) -> dict`, returning:
  ```
  {"games": int, "gamesWithWinner": int,
   "threats": {"marksman": {role: {"with": r, "without": r, "nWith": n, "nWithout": n}},
               "twoMarksmen": {...}, "magic": {...}},
   "antiHeal": {"teamShare": r, "holderCounts": {"0": n, "1": n, ...}}}
  ```
  - Threat presence uses the same rules as JS `enemyThreats` (Task 6), from each row's `enemyHeroIds`, the hero `roles` and `traits.damageType`:
    - `marksman`: ≥ 1 enemy marksman, counter tag `antiAttackSpeed`;
    - `twoMarksmen`: ≥ 2 enemy marksmen, counter tag `antiCrit`;
    - `magic`: magic share ≥ 0.6 (magic + ½·mixed over the enemy hero count, needing ≥ 3 enemies), counter tag `magicDefense`.
  - The adoption rate is the share of rows whose `items` carry the counter tag. Rates are rounded to 4 dp.
  - `COUNTER_TAG = {"marksman": "antiAttackSpeed", "twoMarksmen": "antiCrit", "magic": "magicDefense"}`.

- [ ] **Step 1: Write the failing tests:**
  - `test_affinity_newest_version_and_lanes`: builds come only from the newest version in the fixture; `byLane["gold"]["builds"]` equals the fixture's code-5 count; shares are between 0 and 1; a boot variant counts as its base boots.
  - `test_affinity_falls_back_to_all_versions_below_10`.
  - `test_counter_evidence_rates`: on 4 hand-built rows (2 tanks facing a marksman, one holding Chastise Pauldron; 2 tanks not facing one, neither holding it), `threats["marksman"]["tank"]` equals `{"with": 0.5, "without": 0.0, "nWith": 2, "nWithout": 2}`.
  - `test_counter_evidence_antiheal_baseline`: `teamShare` and `holderCounts` on 2 hand-built teams.
- [ ] **Step 2: Run to verify they fail.** Expected: AttributeError.
- [ ] **Step 3: Implement both functions.** Put the shared threat-presence helper `threats_present(enemy_ids, hero_by_id) -> set[str]` in the same module.
- [ ] **Step 4: Run to verify they pass.** Expected: OK.
- [ ] **Step 5: Commit.** Message: "feat(pipeline): hero item affinity and pro counter evidence".

---

### Task 5: Wire into dataset, bundle and refresh

**Files:**
- Modify:
  - `pipeline/build_dataset.py` (`build_all`)
  - `pipeline/export_app.py` (`build_bundle`)
  - `pipeline/config.py` (`ATTRIBUTION`)
  - `pipeline/rone_expand.py`
  - `pipeline/refresh.py` (`fetch_all`)
- Test: `pipeline/tests/test_build_dataset.py`, `pipeline/tests/test_export_refresh.py`
- Regenerate: `web/data/draft-data.json` and `data/processed/*` (only the files already tracked)

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  - `build_all` writes `processed/items.json` (the `parse_items` output), `processed/counter_evidence.json`, and per hero `traits.damageType`, `traits.skillTags` and `itemAffinity` in `heroes.json`. The summary gains `itemData: {"items": n, "guideBuilds": n, "proGames": n, "proGamesWithWinner": n, "unmatchedHeroRows": n}`.
  - `build_bundle` adds top-level `items` and `counterEvidence` (each `{}` when the processed file is absent) and `meta.itemData`.
  - `config.ATTRIBUTION` appends: "Item guides and esports match data from Rone Arena."
  - `rone_expand.fetch_item_sources(raw_dir=config.DATA_RAW, client=None, force=False) -> dict` fetches cache-first with the existing cache names:
    - `extra_global_academy_equipment_expanded`;
    - `extra_hero_{NNN}_academy_recommended` (size 50) for every hero id;
    - `extra_esports_{id,ph,my}_{schedule,playoffs}`;
    - each `extra_esports_{league}_match_{id}` found in those (reuse `_walk_ids`, `_safe` and the inner `get`, refactored into a module-level helper shared with `fetch_expanded`).

    It returns `{"fetched": n, "cached": n, "requests": n}`.
  - `refresh.fetch_all` calls it after the core fetch and adds its counts.
- Missing inputs (no expanded file, no guides, no matches) give empty `items`, `counterEvidence` and `itemAffinity`, not a failure.
- In `build_all`, set every hero's `traits` before calling `parse_counter_evidence`, which reads `traits.damageType`.
- Read the item-source files with `load_raw_envelope` directly, not `read_body`. Their `fetchedAt` must not move `snapshotDate` or `dataFetchedOldest`; the existing snapshot fields stay as they are today.

- [ ] **Step 1: Write the failing tests:**
  - `test_build_all_adds_item_data`: copy the fixture raw dir and existing core fixtures, run `build_all`, and assert `items.json` has the 4 tag families, a hero has `itemAffinity["builds"] > 0`, and `traits["damageType"]` is set.
  - `test_build_all_without_item_sources`: the old fixture set builds with empty item outputs.
  - `test_bundle_has_items_and_evidence`, plus the old processed dir giving `{}`.
  - `test_fetch_item_sources_is_cache_first`: a fake client counts calls, and with all cache files present `requests == 0`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement the wiring.**
- [ ] **Step 4: Run the full Python suite.** Expected: OK.
- [ ] **Step 5: Regenerate from cache.** Run `npm run refresh -- --no-fetch --no-train`. Expected:
  - it ends with `Exported: 133 heroes`;
  - `node -e "const b=require('./web/data/draft-data.json');console.log(Object.keys(b.items).length, b.counterEvidence.games, b.counterEvidence.threats.marksman.tank)"` prints about 100+ items, `387`, and a tank row with `with` ≈ 0.576 and `without` ≈ 0.30 (spec §2.2).
- [ ] **Step 6: Run the JS suite.** Run `npm test`. Expected: all pass (the bundle fields are additive).
- [ ] **Step 7: Commit** the code, tests and regenerated tracked data. Message: "feat(pipeline): export items, affinity and counter evidence".

---

### Task 6: Counter-swap engine

**Files:**
- Create: `web/js/counterbuild.js`
- Modify: `web/tests/helpers.mjs` (add `withItemData(bundle, overrides)`)
- Test: `web/tests/counterbuild.test.mjs`

**Interfaces:**
- Consumes: the bundle fields from Task 5:
  - `bundle.items[id].tags`;
  - `hero.itemAffinity`;
  - `hero.traits.damageType` and `hero.traits.skillTags`;
  - `bundle.counterEvidence`;
  - `bundle.builds[heroId][lane].items[*].id`.
- Uses the draft shape `teamProfile` already uses: `ourPicks` and `enemyPicks` are `{lane: heroId|null}`, and `enemyFlex` is `heroId[]`.
- Produces (all exported):
  - Constants `REACTION_MIN_LIFT`, `REACTION_MIN_N`, `AFFINITY_MIN`, `LANE_MIN_BUILDS`, `MAX_SWAPS_PER_HERO`, `MAGIC_SHARE_MIN` and `MAGIC_MIN_HEROES`, plus `COUNTER_TAG` (same map as Python).
  - `hasItemData(bundle) -> boolean`.
  - `enemyProfile(bundle, draft) -> {heroIds, physical, magic, mixed, marksmen, sustainHeroIds}`. Locked picks and flex are combined and de-duplicated.
  - `enemyThreats(bundle, draft) -> [{key, severity, because: heroId[]}]`, ordered `twoMarksmen`, `marksman`, `magic`.
  - `reactionFor(bundle, key, role) -> {with, without, nWith} | null`. Returns null unless `with - without >= REACTION_MIN_LIFT` and `nWith >= REACTION_MIN_N`.
  - `teamSwaps(bundle, draft) -> {available, profile, threats, antiHeal, byLane}`:
    - `available` is false when `hasItemData` is false;
    - `antiHeal` is `{status: "notNeeded"|"covered"|"assigned"|"none", heroId?, itemId?}`;
    - `byLane[lane]` is `{heroId, buildLane, swaps: [{out, in, threat, because, evidence}], notes: [{kind: "alreadyInBuild", threat, itemId} | {kind: "noSlot", threat}]}`.
  - `swapsForCandidate(bundle, draft, heroId, lane) -> byLane entry | null`. This is `teamSwaps` on the draft with the hero placed in `lane`, for pick recommendations.

- [ ] **Step 1: Write the failing tests** in `web/tests/counterbuild.test.mjs`. Use `withItemData` to build a bundle with:
  - a tank whose reference build is `[Dominance Ice, Athena's Shield, Antique Cuirass]`;
  - affinity for Chastise Pauldron 0.30 and Blade Armor 0.12;
  - evidence giving tank marksman `with 0.56 / without 0.30 / nWith 600`.

  The tests:
  - `marksman threat swaps the lowest-affinity unprotected slot`: the swap is `out` Antique Cuirass, `in` Chastise Pauldron, with `evidence` `{role: "tank", with: 0.56, without: 0.30}`.
  - `no swap when evidence lift is below REACTION_MIN_LIFT or nWith below REACTION_MIN_N`.
  - `no swap when the hero's affinity for every counter item is below AFFINITY_MIN`: a marksman never gets magic defence.
  - `lane affinity used only with LANE_MIN_BUILDS lane builds`.
  - `already in build is a note and protects the item`: with Dominance Ice (magicDefense) in core, a magic threat gives a note `alreadyInBuild` and Dominance Ice is never `out`.
  - `core item 1 is never swapped`.
  - `at most two swaps, distinct items and slots` (Review Focus 3): two enemy marksmen plus a magic-heavy enemy plus a healer gives a length ≤ 2, unique `in`, unique `out`, and `out` is never `items[0]`.
  - `anti-heal: covered, assigned to the highest-affinity hero, notNeeded, none`. Ties go mage > tank > fighter > others, then lane order; at most one assigned holder.
  - `enemy flex heroes count once` (Review Focus 4): the same hero in `enemyPicks` and `enemyFlex` gives `marksmen === 1`.
  - `old bundle hides advice` (Review Focus 1): `teamSwaps(makeBundle(), draft).available === false`, with no throw; a hero without `itemAffinity` gets `swaps: []`.
  - `short or missing build gives no swaps` (Review Focus 2); an off-lane pick uses its usual lane's build (`buildLane`).
  - `full board runs under 5 ms`: the median of 50 runs is < 5.
- [ ] **Step 2: Run to verify they fail.** Run `node --test web/tests/counterbuild.test.mjs`. Expected: module not found.
- [ ] **Step 3: Implement `web/js/counterbuild.js`** following spec §6.2.
  - Steps 1–6 are the order of operations: anti-heal first, then our lanes in `bundle.lanes` order, then each hero's threats in `enemyThreats` order.
  - The slot is the unprotected item among core items 2–3 with the lowest affinity. Ties go to the later slot. An item missing from affinity counts as 0.
  - The anti-heal candidate item for a hero is its highest-affinity `antiHeal` item with affinity ≥ `AFFINITY_MIN`.
- [ ] **Step 4: Run to verify they pass**, then run `npm test`. Expected: all pass.
- [ ] **Step 5: Commit.** Message: "feat(web): counter-swap engine".

---

### Task 7: Strategy read: enemy profile, damage mix, Build swaps bullet

**Files:**
- Modify: `web/js/strategy.js` (`teamProfile`, `buildStrategyRead`)
- Test: `web/tests/strategy.test.mjs`

**Interfaces:**
- Consumes: `teamSwaps`, `enemyProfile` and `hasItemData` (Task 6).
- Produces:
  - `teamProfile(...)` gains `damageMix: {physical, magic, mixed}`, counted from `traits.damageType` with missing types not counted.
  - `buildStrategyRead(...)` gains:
    - `enemyLine: string | null`, e.g. `"Enemy: 3 magic · 2 physical · 1 marksman · sustain (Estes)"`. Zero counts are omitted; `sustain (names)` appears only when there are sustain heroes; null when no enemy picks or no item data.
    - `swaps` (the `teamSwaps` result);
    - a bullet with topic `"Build swaps"`. Its text lists each swap as `"<Hero>: <Out> → <In>"` joined with `"; "`, then `" · anti-heal: <Hero>"` when assigned. Otherwise it is exactly `"No build swaps needed yet."`. The bullet is omitted entirely when item data is missing.
  - `damageMixText({physical, magic, mixed}) -> string`, e.g. `"2P 2M 1X"` (zero parts omitted; `"—"` when all are zero).

- [ ] **Step 1: Write the failing tests:**
  - `damage mix counts and text`: `damageMixText({physical:2, magic:2, mixed:1})` gives `"2P 2M 1X"`.
  - `enemy line wording`: the exact string above for a fixture enemy of 3 magic, 2 physical, 1 marksman and Estes as a healer.
  - `Build swaps bullet lists swaps or says none`.
  - `no Build swaps bullet without item data`: `makeBundle()` gives no bullet with topic "Build swaps", and the other bullets are unchanged.
- [ ] **Step 2: Run to verify they fail.** Run `node --test web/tests/strategy.test.mjs`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test`, then `npm run benchmark`.** Expected: all pass; every case PASS under 300 ms, and the strategy median within about 5 ms of its 46.6 ms baseline.
- [ ] **Step 5: Commit.** Message: "feat(web): enemy damage profile and build swaps in strategy read".

---

### Task 8: UI: detail panel block, Strategy tab, README

**Files:**
- Modify:
  - `web/js/app.js` (`renderDetail` near the `buildSection(...)` call; `renderStrategy`; the comparison table rows near the `"Frontline"` row);
  - `web/styles.css`;
  - `README.md`.

**Interfaces:**
- Consumes: `swapsForCandidate`, `teamSwaps` and `reactionFor` (Task 6), plus `read.enemyLine`, `read.swaps`, `ours.damageMix`, `theirs.damageMix` and `damageMixText` (Task 7).

Exact copy (spec §6.3):
- Block heading: `vs this enemy` followed by the profile in parentheses, e.g. `(2 magic · 3 physical · 1 marksman · sustain)`.
- Swap line: `Swap <Out> → <In>`, then a muted reason `<threat label>: <enemy names>`. Threat labels are `marksman`, `two marksmen`, `magic damage` and `sustain`.
- Evidence line:
  - for a threat: `Pro <role plural> facing <a marksman | two marksmen | a magic-heavy team> build it <with>% of games (<without>% without).`, with whole percents and role plurals `tanks`, `fighters`, `supports`, `marksmen`, `mages`, `assassins`;
  - for anti-heal: `<teamShare>% of pro teams carry an anti-heal item.`
- Notes: `Already in build: <Item> (<threat label>).`; `No slot free for <threat label> (core items 2–3 already counter other threats).`
- Anti-heal line:
  - `Anti-heal: covered by <Item> (<Hero, or "this hero">).`;
  - `Anti-heal: <Hero> takes it.`;
  - `Anti-heal: no one on your team usually builds it.`
- Empty state: `No swap needed against this enemy yet`, plus ` · <n> enemy picks still open` when n > 0.
- Footer: `From Rone item data, player guides and <counterEvidence.games> pro games. Suggestions, not a win promise.`
- Strategy tab: the `enemyLine` sits under the head; a comparison row `Damage mix` with `damageMixText(ours)` and `damageMixText(theirs)` and an empty diff cell; the Build swaps bullet renders through the existing bullet list.

- [ ] **Step 1: Render the detail-panel block** under the reference build. Show it only when `isPick` and the hero is on our team or is a pick recommendation (`swapsForCandidate`). Hide it entirely when `available` is false.
- [ ] **Step 2: Render the Strategy tab additions.**
- [ ] **Step 3: Style** `.counter-block`, `.counter-swap`, `.counter-evidence` and `.counter-note` to match `.build-card` spacing and muted text.
- [ ] **Step 4: Add a README section** "Counter-build swaps". Cover the data sources, the evidence rule (≥ 5 pp lift, ≥ 30 games), up to 2 swaps, item 1 never swapped, anti-heal team check, and that this is not a win estimate.
- [ ] **Step 5: Browser check.** Run `node scripts/serve.mjs`, open `http://127.0.0.1:5173`, and confirm each of these:
  1. Lock Tigreal (Roam) for us and Karrie for the enemy. Tigreal's panel shows a Chastise Pauldron swap with the tank evidence line.
  2. Add two magic enemies and one physical enemy. The Strategy tab shows the enemy line, the Damage mix row and the Build swaps bullet.
  3. Add Estes for the enemy. The anti-heal line appears.
  4. Clear the board. "No swap needed against this enemy yet" appears.
  5. No console errors.

  Then stop the server you started.
- [ ] **Step 6: Run `npm test` and the Python suite.** Expected: all pass.
- [ ] **Step 7: Commit.** Message: "feat(web): counter-build swaps in detail panel and strategy tab".
