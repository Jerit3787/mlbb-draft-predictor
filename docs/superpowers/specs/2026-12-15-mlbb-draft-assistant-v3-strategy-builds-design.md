# MLBB Draft Assistant v3 — Phase 3: Strategy & Counter-Builds Design

Date: 2026-12-15
Status: Draft for partner approval (revised after the partner added pro match, guide and item data under `data/raw/`)
Builds on: Phase 2 engine (`docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v3-engine-design.md`, merged to `main`)
Roadmap position: Phase 3 of 4 (`1: Model v3` ✓ → `2: Engine` ✓ → `3: Strategy & Builds` → `4: Live-Draft UX`)

---

## 1. Intent and why

During the draft (not in game), the partner wants the app to say **which core items each hero on their team should swap, given the enemy heroes picked so far**. Advice covers **every hero on our team** (not only the hero the player controls): a ranked player can relay it, and our picks are often decided before we know which one is "ours". Up to **two swaps per hero** (partner's choice).

Today the hero detail panel shows one reference build per hero-lane (the most-picked Rone Arena build, 3 core items) and nothing that reacts to the enemy. The Strategy tab reads timing, hard CC and frontline but not damage mix, which a counter-build needs.

Success: as enemy picks (and Enemy Flex picks) come in, each of our heroes shows concrete swaps such as *"Swap Dominance Ice → Chastise Pauldron — enemy marksman: Karrie. Pro tanks facing a marksman build it 56% of the time (30% without)."*, only for counters pro players measurably use against that threat, only for items players build on that hero, and nothing when no evidenced threat is present.

---

## 2. Data research

### 2.1 Sources

All of these are already cached under `data/raw/` (git-ignored), most as `extra_*` files the partner added:

| Source (cache file) | What it gives |
|---|---|
| `hero_NNN_{lane}_builds.json` (used today) | 3 builds per hero-lane, **3 core items each**, offence-only |
| `extra_global_academy_equipment_expanded.json` (`/academy/equipment/expanded`) | all 152 items: type (`equiptypename`), stat lines (`equiptips`), passive text (`equipskilldesc`), `targetequipid` (empty = finished item) |
| `hero_NNN_detail.json` (partly used) | skill text with `Physical Damage` / `Magic Damage` labels and **official skill tags** (Heal 28 heroes, Shield 22, Burst 70, Mobility 85) |
| `extra_hero_NNN_academy_recommended.json` (`/academy/heroes/{id}/recommended`, first 50 guides per hero) | 6,519 player-guide builds over all 133 heroes, full 6 items, `game_version`, `hero.hero_lane` code |
| **`extra_esports_{id,ph,my}_match_*.json`** (`/esports/{region}/matches/{id}`) | **387 pro games, 3,870 player rows**: hero, final items (5.6 on average), item order with timing, emblem, gold, damage; team `winner` (known for 232 games, `null` for 155) |
| `extra_hero_NNN_{stats,relations,compatibility,trends,…}.json` | hero-level rates only, nothing item-level — not used in Phase 3 |
| `data/raw/liquipedia/*` | more pro drafts (picks/bans only) — relevant to the Pro model lens, **not** Phase 3 (noted as a follow-up) |

No source anywhere has item win rates against enemy compositions (web search: mlbb.io, MLBBHub, mlbb-sdk are hero-level only).

### 2.2 What pros actually do against each threat

Measured on the 387 pro games (enemy = the five opposing heroes; item tags as in §6.1; "frontliner" = tank / fighter / support primary role):

| Enemy threat | Pro behaviour | Verdict |
|---|---|---|
| **Marksmen** (0 / 1 / 2) | team has Chastise Pauldron 42% / 68% / 89%. With ≥ 1 vs 0 marksmen: tanks 57.6% vs 30.0% (+28 pp, n=686), supports +15 pp (n=280), fighters +10 pp (n=496). Blade Armor (anti-crit) with ≥ 2 vs < 2 marksmen: tanks 23.8% vs 5.9% (+18 pp, n=42), others ≤ +3 pp | **Clear reaction (frontliners)** |
| **Magic damage** (enemy magic share ≥ 0.6 vs < 0.6) | tanks 75.5% vs 68.1% (+7 pp, n=261), fighters 21.2% vs 14.9% (+6 pp, n=217), supports −4 pp; marksmen, mages, assassins ~0% either way. Tanks already run magic defence by default (Dominance Ice, Athena's Shield) | **Weak reaction (tanks, fighters)** |
| **Healing / shields** | 97% of pro teams carry a Lifebane item **regardless of enemy healers**; usually 1–2 holders (276 teams 1, 283 teams 2); holders are mostly mages (Glowing Wand), tanks (Dominance Ice), fighters | **Baseline coverage, not a reaction** |
| Burst (≥2 Burst-tag heroes) | last-stand items flat (28–30%) | No reaction |
| Tanky frontline | penetration items flat (~68%) | No reaction |
| Physical damage | physical defence flat (~60%: it is the default) | No reaction |

Win association (232 games with a known winner; correlational, final-build data, small n): with ≥1 enemy marksman, teams with Chastise Pauldron won 54% vs 46% without; against 0 marksmen the gap is ~4 pp. Frontliners with magic defence vs a magic-heavy enemy (share ≥ 0.6) won 54% vs 44%; vs a physical-heavy enemy, −3 pp. Consistent with the buying behaviour; not used as a claim in the UI.

Fire rates over full enemy teams: magic share ≥ 0.6 → 30%; ≥ 1 marksman → 76% (but only frontliners react, so the swap lands on one or two heroes); ≥ 2 marksmen → 5%.

---

## 3. Approaches considered

1. **Pro-evidenced counter swaps (chosen).** A fixed list of *candidate* threats, each with a counter item tag. The pipeline measures, from the pro match data, how much each role's adoption of the counter rises when the threat is present ("pro reaction"); the app only shows a (threat, role) swap when that reaction is real. Per-hero item fit comes from guides plus pro final builds; the swap replaces the core item the hero relies on least.
   - *Trade-off:* only threats pros respond to are covered (burst, tanky and physical-heavy enemies get no swaps). Evidence is behavioural (what pros buy), with a supporting but not conclusive win signal.
2. **Rule-only counter swaps** (the previous draft of this design): written thresholds for six threats.
   - *Rejected:* the pro data shows three of the six threats get no reaction, and the rules fired on ~100% of drafts.
3. **Learn item effects on win rate from the pro matches.**
   - *Rejected:* 232 games with a known result, final-build data (winners buy more), and many hero × item cells; far too small and confounded to estimate per-item win effects. Used only as a sanity check (§2.2).
4. **Pick among the 3 published builds.** *Rejected:* offence-only core builds; almost always "no change".

---

## 4. Goals, non-goals, anti-goals

**Goals**
- G1. Per-hero counter-swap advice for every hero on our team, during the draft, driven by enemy picks + Enemy Flex; up to two swaps per hero.
- G2. Each swap cites its pro evidence in plain words (adoption with vs without the threat for that role).
- G3. Team-level anti-heal coverage check.
- G4. Strategy tab: enemy profile line, damage mix row for both teams, and a Build swaps bullet.
- G5. Item knowledge, hero fit and threat gating all come from cached data; `npm run refresh -- --no-fetch` rebuilds from cache.

**Non-goals**
- No changes to the win model, training, engine, recommendation ranking or any win estimate.
- No swaps for threats pros do not react to (burst, tanky frontline, physical-heavy).
- No full 6-item planner, item order, emblem or battle-spell advice; no in-game timing advice.
- No advice for enemy heroes or ban targets.
- No use of the new Liquipedia drafts (Pro lens retraining is a separate follow-up).

**Anti-goals (failure even if it "works")**
- Suggesting an item nobody builds on that hero (e.g. magic defence on a marksman).
- Swaps without a measured pro reaction for that threat and role.
- Swapping the first core item, or a core item that already counters a present threat.
- Presenting the evidence as a win-rate promise.

---

## 5. Constraints

- Inputs are the cached files in §2.1. Fetching: refresh gains cache-first steps for `equipment/expanded`, per-hero `recommended` (size 50) and esports schedules + match details for `id`, `ph`, `my`, writing to the **same `extra_*` cache names** the partner's files use, so with those files present no request is made.
- Bundle stays one `web/data/draft-data.json`; new fields are additive; an old bundle without them hides the advice instead of crashing.
- Runtime: pure synchronous JS; whole-team swaps under 5 ms; existing benchmarks under 300 ms.
- Tests: Python `unittest`, `node:test`. Raw data is git-ignored, so tests use small fixtures **trimmed from the real cached payloads** and committed under the test folders.
- Repo files are CRLF.

---

## 6. Design

### 6.1 Pipeline (Python, new `pipeline/item_insights.py` plus small extensions)

**Item catalogue** — `parse_items(expanded_body)`: finished items only (`targetequipid` empty; type Attack / Magic / Defense / Movement; not removed — names containing "(removed)", "(Discarded)", "已废弃", "已删除"; blessed/enchanted boot variants 34xx/35xx excluded). Each: `{name, icon, type, stats, tags}`. Tags from stats and passives, never names:

| Tag | Rule (case-insensitive) | Matches today |
|---|---|---|
| `antiHeal` | passive `Lifebane` | Sea Halberd, Glowing Wand, Dominance Ice |
| `magicDefense` | `Extra Magic Defense` ≥ 30, or passive reduces Magic Damage taken | Athena's Shield, Radiant Armor, Dominance Ice |
| `antiAttackSpeed` | passive reduces the attacker's Attack Speed | Chastise Pauldron |
| `antiCrit` | `Crit Damage Reduction` stat | Blade Armor |
| `physicalDefense`, `lastStand`, `physicalPenetration`, `magicPenetration` | as measured in §2.2 | kept as tags for the damage-mix read and future use; no threat uses them in Phase 3 |

**Hero profile** — extend `parse_hero_traits` (`pipeline/hero_insights.py`): `damageType` (`physical` / `magic` when one label count is ≥ 3× the other or the other is 0, else `mixed`; no labels → `magic` for mages, else `physical`) and `skillTags` booleans (`heal`, `shield`, `burst`, `mobility`).

**Hero name matching for pro matches** — match by normalised name against the bundle, with an alias table for compound names in the match feed (`"Wu/Zetian"` → Zetian; 29 rows today). Unmatched rows are counted in the dataset summary, not dropped silently.

**Hero item affinity** — `parse_hero_item_affinity(guides_body, pro_rows)`: builds = guide builds (newest `major.minor` game version; if < 10, all versions; boot variants mapped to base boots) **plus** that hero's pro final builds. Per hero `{"builds": n, "items": {itemId: share}}` and `byLane` (guide `hero_lane` codes mapped to app lanes from the data; pro rows mapped by the player's position where the feed gives it, else counted only in the all-lanes figure). Keep finished items with share ≥ 0.03.

**Pro reaction table** — `parse_counter_evidence(pro_rows)`: for each threat in §6.2 and each primary role, adoption of the counter tag with vs without the threat present: `{threat: {role: {with: rate, without: rate, nWith, nWithout}}}`, plus the anti-heal baseline (share of teams with a Lifebane holder, holder-count distribution). Exported to the bundle as `counterEvidence` with the game count and date range.

**Bundle** (`pipeline/export_app.py`): top-level `items`, `counterEvidence`; per hero `traits.damageType`, `traits.skillTags`, `itemAffinity`. `meta.attribution` adds player guides and esports match data.

### 6.2 Runtime (new `web/js/counterbuild.js`)

**Candidate threats** (from enemy picks + Enemy Flex, n heroes):

| Threat | Present when | Counter tag | Shown for roles where the pro reaction is real |
|---|---|---|---|
| Marksman carry | ≥ 1 enemy marksman (severity = count) | `antiAttackSpeed` | today: tank, support, fighter |
| Two marksmen | ≥ 2 enemy marksmen | `antiCrit` | today: tank |
| Magic damage | n ≥ 3 and (magic + ½·mixed) / n ≥ 0.6 | `magicDefense` | today: tank, fighter (weak: +6–7 pp) |

"Pro reaction is real" for a (threat, role): `with − without ≥ 5 pp` and `nWith ≥ 30`, read from `counterEvidence` at runtime (constants exported for tests), so the "today" column is recomputed on every refresh rather than hard-coded. The role used is the hero's primary role. Because every swap shows its with/without numbers, weak evidence (magic defence) is visible as weak.

**Anti-heal coverage (team level)**: if the enemy has ≥ 1 Heal- or Shield-tagged hero and none of our heroes' core builds contains an `antiHeal` item, assign one Lifebane swap to the hero on our team with the highest affinity for an eligible Lifebane item (ties: mage, then tank, then fighter, then others; then lane order). If a core build already has one, report "anti-heal covered by <hero>". Never more than one suggested holder (pros mostly run 1–2; the second is the player's call).

**Per-hero swaps** — `counterSwaps(bundle, heroId, lane, threats)`:
1. Core = the reference build the detail panel uses for that hero and lane (off-lane picks use the hero's usual lane, as today).
2. For each present, evidenced threat for this hero's role (severity order), candidates = finished items with the counter tag that the hero actually builds: lane affinity (if that lane has ≥ 10 builds, else all-lane) share ≥ 0.05. Pick the highest share (ties: item id). No candidate → no swap for that threat.
3. **Protected:** if any core item carries the threat's counter tag, report "already in build"; core items that counter any present threat are never swapped out.
4. Slot: among core items 2 and 3 (never item 1), the unprotected one with the lowest affinity for this hero (ties: later slot), not used by another swap; none left → "no slot free".
5. At most **2 swaps per hero** (team anti-heal counts toward the holder's two), distinct items and slots. Each swap: `{out, in, threat, because: [enemy hero names], evidence: {role, with, without}}`.
6. `teamSwaps(bundle, draft)` runs anti-heal coverage first, then each filled our-team slot.

### 6.3 UI

**Hero detail panel** — under the reference build, for heroes on our team (locked picks and our pick recommendations):
```
Reference build · Roam        Dominance Ice · Athena's Shield · Antique Cuirass
vs this enemy  (2 magic · 3 physical · 1 marksman · sustain)
  Swap Antique Cuirass → Chastise Pauldron    marksman: Karrie
    Pro tanks facing a marksman build it 56% of games (30% without).
  Anti-heal: covered by Dominance Ice (this hero).
From Rone item data, player guides and 387 pro games. Suggestions, not a win promise.
```
No evidenced threat → `No swap needed against this enemy yet`, plus how many enemy picks are still open.

**Strategy tab**
- Enemy profile line: `Enemy: 3 magic · 2 physical · 1 marksman · sustain (Estes)`.
- Comparison table gains a **Damage mix** row (e.g. `2P 2M 1X`).
- A **Build swaps** bullet listing our heroes' swaps and the anti-heal holder, or `No build swaps needed yet.`

---

## 7. What is left to the builder

- Exact regexes for stats and passives, provided a fixture test pins the tag table in §6.1.
- The `hero_lane` code → lane mapping and the pro position → lane mapping, derived from the data and pinned in a test.
- Fixture trimming (a handful of guides, items and pro games) and where fixtures live.
- Rendering placement in `app.js`, CSS matching existing panel styles, and the README section.
