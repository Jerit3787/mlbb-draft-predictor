# MLBB Draft Assistant v3 — Phase 3: Strategy & Counter-Builds Design

Date: 2026-12-15
Status: Draft for partner approval
Builds on: Phase 2 engine (`docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v3-engine-design.md`, merged to `main`)
Roadmap position: Phase 3 of 4 (`1: Model v3` ✓ → `2: Engine` ✓ → `3: Strategy & Builds` → `4: Live-Draft UX`)

---

## 1. Intent and why

During the draft (not in game), the partner wants the app to say **which core items each hero on their team should swap, given the enemy heroes picked so far**. Advice covers **every hero on our team** (not only the hero the player controls), because a ranked player can relay it to teammates and because our picks are often decided before we know which one is "ours".

Today the hero detail panel shows one reference build per hero-lane (the most-picked Rone Arena build, 3 core items) and nothing that reacts to the enemy. The Strategy tab reads timing, hard CC and frontline but not damage mix or sustain, which are exactly the inputs a counter-build needs.

Success: as enemy picks (and Enemy Flex picks) come in, each of our heroes shows at most two concrete swaps of the form *"Swap Haas' Claws → Sea Halberd — enemy healing: Estes, Rafaela"*, only for items players really build on that hero, updating live, and silent when the enemy profile has no clear threat.

---

## 2. Data research (what exists)

Checked the cached Rone data, the Rone Arena OpenAPI listing (`https://arena.rone.dev/api/openapi.json`) and a web search for other sources.

| Source | Status | What it gives |
|---|---|---|
| `/academy/heroes/{id}/builds` (cached) | used today | 3 builds per hero-lane, **3 core items each** (offence only, almost never counter items), pick/win rate |
| `/academy/equipment` (cached) | used today | item id, name, icon only |
| **`/academy/equipment/expanded`** | **new** | all 152 items: `equiptypename` (Attack / Magic / Defense / Movement / Jungle / Roam), stat lines (`equiptips`, e.g. `+40 Extra Magic Defense`), passive text (`equipskilldesc`, e.g. Lifebane), `targetequipid` (what the item upgrades into; empty for finished items) |
| `/heroes/{id}` detail (cached) | partly used | skill descriptions with damage colour tags (`Physical Damage` / `Magic Damage` / `True Damage`) and **official skill tags**: Heal (28 heroes), Shield (22), Burst (70), Mobility (85), CC (101), … |
| **`/academy/heroes/{id}/recommended`** | **new** | player guides (44–221 per hero) with **full 6-item builds** (`equips[].equip_ids`) and `game_version` |
| Item win rate vs enemy composition | **does not exist** | Rone has none; web search found only hero-level stats (mlbb.io, MLBBHub, mlbb-sdk) |

Measured on the current cache/samples:
- Damage type from skill text (count of `Physical Damage` vs `Magic Damage` mentions, 3× ratio): 72 physical, 54 magic, 7 mixed, 0 unknown.
- Anti-heal (Lifebane passive) exists on exactly three finished items: Sea Halberd (Attack), Glowing Wand (Magic), Dominance Ice (Defense). There is no Necklace of Durance in this game version.
- Guide item frequency is meaningful: Miya (52 builds) Sea Halberd 17, Wind of Nature 12; Tigreal-type tanks lead with Dominance Ice / Immortality / Antique Cuirass / Athena's Shield.

---

## 3. Approaches considered

1. **Data-backed counter-swap rules (chosen).** Derive an enemy threat profile from official skill tags and skill-text damage type; tag counter items from item stats/passives; choose, per ally hero, the counter item that hero's players actually build most (guide frequency), replacing the core item the hero's guides rely on least.
   - *Trade-off:* the threat → counter mapping is a small set of written rules, not match-tested; everything else (which items counter what, which items suit which hero) comes from data and follows game patches automatically.
2. **Pick among the 3 published builds.** Score each published build against the enemy and point to the best fit.
   - *Rejected:* published core builds are offence-only and rarely contain counter items, so it would almost always say "no change"; it does not answer "what do I swap".
3. **Hand-written counter item lists per role.** A curated table (e.g. "vs healing: Sea Halberd for marksmen").
   - *Rejected:* superseded by the expanded item data (tags come from passives/stats) and guides (per-hero fit); a hand list goes stale every patch.
4. **Learned item effects from match data.** *Rejected:* no such data exists.

---

## 4. Goals, non-goals, anti-goals

**Goals**
- G1. Per-hero counter-swap advice for every hero on our team, shown during the draft, driven by enemy picks + Enemy Flex.
- G2. An enemy profile line and both teams' damage mix in the Strategy tab (covers the roadmap's damage-balance and sustain/mobility reads).
- G3. All item knowledge comes from Rone data (stats, passives, guides); only the threat → counter mapping and thresholds are written rules.
- G4. Fully offline rebuild after one fetch: `npm run refresh -- --no-fetch` rebuilds the bundle from cache.

**Non-goals**
- No changes to the win model, model training, engine, recommendation ranking or any win estimate.
- No full 6-item build planner, item order, emblem or battle-spell advice (Purify is already hinted by the Hard CC bullet).
- No in-game or timing-based advice ("buy X at minute 8").
- No advice for enemy heroes or ban targets.

**Anti-goals (failure even if it "works")**
- Suggesting an item that is not built on that hero (a magic item for a physical hero, a tank item for a marksman nobody builds it on).
- Noisy advice on thin evidence: swaps on an empty or one-pick enemy board without a strong single threat.
- Swapping the first core item (usually the power spike) or suggesting an item already in the core build.
- Presenting rules as statistics: the UI must say these are rule-based suggestions from item data and player guides.

---

## 5. Constraints

- Data source and attribution: Rone Arena API only, cache-first fetch via the existing `RoneClient` (throttled, sequential). New requests: 1 (`equipment/expanded`) + 133 (`recommended`, one page per hero). Attribution text gains "player guides".
- Bundle stays a single `web/data/draft-data.json`; new fields are additive. Old bundles without the new fields must not crash the app (advice simply hidden).
- Runtime: pure synchronous JS, no network; whole-team swap computation under 5 ms; existing benchmarks stay under the 300 ms budget.
- Tests: Python `unittest` (pipeline) and `node:test` (web), as today.
- Line endings: repo files are CRLF.

---

## 6. Design

### 6.1 Pipeline (Python)

**Fetch (`pipeline/refresh.py`)**
- `get("/academy/equipment/expanded", {"size": 300}, "equipment_expanded")`.
- Per hero: `get(f"/academy/heroes/{hero_id}/recommended", {"size": 100, "order": "desc"}, f"hero_{code}_guides")`.

**Item catalogue (new `pipeline/item_insights.py`)** — `parse_items(expanded_body) -> dict[str, dict]` keyed by item id, **finished items only**: `targetequipid` empty, type in Attack / Magic / Defense / Movement, name not marked removed (Chinese "已废弃/已删除" or "(removed)"/"(Discarded)"), and not a blessed/enchanted boot variant (ids 34xx/35xx; base boots 23xx are kept). Each item:
```
{ "name", "icon", "type": "attack" | "magic" | "defense" | "movement",
  "stats": { "physicalDefense": 40, "magicDefense": 40, "hp": 920, "attackSpeed": 20, ... },
  "tags": [ ... ] }
```
Tags, derived from stats and passive text (case-insensitive), not from item names:
| Tag | Rule |
|---|---|
| `antiHeal` | passive contains `Lifebane` or reduces "Shield and HP Regen" |
| `magicDefense` | `Magic Defense` stat ≥ 30, or passive reduces Magic Damage taken |
| `physicalDefense` | `Physical Defense` stat ≥ 30, or passive reduces the attacker's Physical Damage |
| `antiAttackSpeed` | passive reduces the attacker's Attack Speed (Chastise Pauldron) |
| `antiCrit` | `Crit Damage Reduction` stat (Blade Armor) |
| `physicalPenetration` | `Physical Penetration` stat or passive |
| `magicPenetration` | `Magic Penetration` stat or passive |
| `lastStand` | passive grants immunity, invulnerability or resurrection (Wind of Nature, Winter Crown, Immortality) |

**Hero item affinity** — `parse_hero_item_affinity(guides_body) -> {"all": {guideBuilds, items}, "byLane": {lane: {guideBuilds, items}}}`. Builds = every `equips[].equip_ids` list in the fetched guides, restricted to the newest `major.minor` game version present (e.g. `2.1.*`); if that leaves fewer than 10 builds, use all versions. Blessed/enchanted boot ids (34xx/35xx) map to their base boots (23xx) before counting. `share = builds containing the item / builds`. Keep finished items with share ≥ 0.03. *(Builder-check call)* Guides carry `hero.hero_lane` as a numeric code (`"1"`–`"5"`; samples: Tigreal-type roamers are `"3"`); the builder maps codes to app lanes from the data and computes `byLane`. Swap logic uses the lane's affinity when that lane has ≥ 10 guide builds, else `all`.

**Hero damage & skill-tag profile** — extend `parse_hero_traits` in `pipeline/hero_insights.py`:
- `damageType`: count `Physical Damage` vs `Magic Damage` mentions in all skill descriptions; `physical` / `magic` when one is ≥ 3× the other (or the other is 0), else `mixed`; with no mentions, `magic` for mages else `physical`.
- `skillTags`: booleans `heal`, `shield`, `burst`, `mobility` from official skill tags.

**Bundle (`pipeline/export_app.py`)**: add top-level `items` (finished-item catalogue), and per hero `traits.damageType`, `traits.skillTags`, and `itemAffinity` (`{guideBuilds, items}`). `meta.attribution` mentions player guides.

### 6.2 Runtime (new `web/js/counterbuild.js`)

**Hero threat flags** (from bundle, per enemy hero):
- damage type, `heal`, `shield`, `burst` skill tags;
- `attackSpeedCarry`: marksman role, or ≥ 2 of the hero's 3 most-built guide items have an `attackSpeed` stat;
- `tanky`: tank role, or ≥ 2 of the hero's 3 most-built guide items are `defense` type.

**Enemy threat profile** — `enemyThreats(bundle, draft)` over enemy picks + Enemy Flex (n heroes). Threats (each with `severity` and the enemy heroes that cause it):
| Threat | Fires when | Counter tag(s) |
|---|---|---|
| Sustain | ≥ 2 heroes with `heal` or `shield`, or ≥ 1 hero with `heal` and speciality `Regen` | `antiHeal` |
| Magic damage | n ≥ 2 and (magic + ½·mixed) / n ≥ 0.6 | `magicDefense` |
| Physical damage | n ≥ 2 and (physical + ½·mixed) / n ≥ 0.6 | `physicalDefense` |
| Attack-speed carry | ≥ 1 `attackSpeedCarry` | `antiAttackSpeed`, `antiCrit` |
| Burst | ≥ 2 `burst` heroes | `lastStand` |
| Tanky frontline | ≥ 2 `tanky` heroes | `physicalPenetration` (physical allies) / `magicPenetration` (magic allies) |

Severity = number of contributing heroes (share-based threats: share × n); used to order threats. Thresholds are constants exported for tests.

**Threshold calibration (builder-check call).** The thresholds above are starting points only. Applied to the 3,214 pro team compositions in `data/processed/pro_games.json`, they fire at least one threat on 98% of 3-pick and 100% of 5-pick boards (3.6 threats on average): the `Burst` skill tag is on 70 of 133 heroes and one marksman is enough for the attack-speed rule. That breaks the noise anti-goal. The builder calibrates the constants against those compositions to these targets, and a test locks them in:
- each individual threat fires on **≤ 35%** of full (5-pick) enemy teams;
- a full enemy team fires **1–2 threats on average**, and **≥ 20%** of full teams fire none;
- on 1–2 enemy picks only Sustain may fire (a single strong healer is worth flagging early).
Levers, in order: use the `Burst` speciality (51 heroes) or require ≥ 3 burst heroes; require the attack-speed carry to be built that way (guide items, not role alone) and add an enemy-pick minimum; raise share thresholds.

**Team-level anti-heal (builder-check call).** Lifebane does not stack, so `antiHeal` is assigned once per team: among our heroes with an eligible anti-heal item, the one with the highest affinity for it (ties: damage dealers before tanks/supports, then lane order). Other counter tags (defence, penetration, last-stand) are personal and stay per hero.

**Per-hero swaps** — `counterSwaps(bundle, heroId, lane, threats)`:
1. Core = the reference build used by the detail panel for that hero and lane (off-lane picks use the hero's usual lane, as today).
2. For each threat in severity order, candidates = finished items with the threat's counter tag that the hero **actually builds**: affinity share ≥ 0.05. If the hero has fewer than 10 guide builds, fall back to type fit: `attack` items for physical heroes, `magic` for magic heroes, `defense` for tank/fighter/support heroes. Pick the candidate with the highest affinity (ties: item id).
3. If the chosen item (or any core item carrying the threat's counter tag) is already in core, record "already in build" and add no swap. **Protected:** core items that counter any fired threat are never swapped out, by this or a later threat.
4. Swap slot: among core items 2 and 3 (never item 1), the unprotected one with the lowest affinity for this hero (ties: later slot), not already used by another swap. If none is left, the threat is reported as "no slot free" with no swap.
5. At most **2 swaps per hero** *(partner's choice)*, distinct items and slots; so with a 3-item core a hero can end with only item 1 original when the enemy has two strong threats. With calibrated thresholds this is the exception, not the norm. Each swap: `{ out: itemId, in: itemId, threat, because: [enemy hero names] }`.
6. `teamSwaps(bundle, draft)` runs this for every filled our-team slot.

### 6.3 UI

**Hero detail panel** — under the existing reference build, for heroes on our team (locked picks and our pick recommendations):
```
Reference build · Gold        Windtalker · Berserker's Fury · Haas' Claws
vs this enemy  (3 magic · 1 physical · sustain)
  Swap Haas' Claws → Sea Halberd     sustain: Estes, Rafaela
  Already built for: magic damage (none in core) — or nothing if no fit
Rule-based suggestion from Rone item data and player guides.
```
With no fired threats: `No swap needed yet` plus how many enemy picks are still open.

**Strategy tab**
- Enemy profile line: `Enemy: 3 magic · 1 physical · sustain (Estes, Rafaela) · 2 burst`.
- Comparison table gains a **Damage mix** row (Your team / Enemy, e.g. `2P 2M 1X`).
- A **Build swaps** bullet listing each of our heroes with swaps (`Miya: Haas' Claws → Sea Halberd`), or `No build swaps needed yet.`

---

### 6.4 Data for implementation (builder-check call)

The figures in §2 come from samples fetched during design (`equipment/expanded` full list; `recommended` for heroes 1, 6, 19, 84, 111), kept outside the repo. Implementation starts by running the normal cache-first refresh, which fetches the 134 new payloads into `data/raw/` like every other endpoint; test fixtures are then trimmed from those real payloads (never hand-built). `npm run refresh -- --no-fetch` must rebuild from that cache.

## 7. What is left to the builder

- Exact regexes for stats/passives, provided every listed item in §2 gets the expected tag in a fixture test (Sea Halberd, Glowing Wand, Dominance Ice → `antiHeal`; Athena's Shield, Radiant Armor → `magicDefense`; Antique Cuirass → `physicalDefense`; Chastise Pauldron → `antiAttackSpeed`; Blade Armor → `antiCrit`; Malefic Roar → `physicalPenetration`; Divine Glaive → `magicPenetration`; Wind of Nature, Winter Crown, Immortality → `lastStand`).
- Module placement inside `app.js` rendering and CSS details, matching existing panel styles.
- README section for the feature and the new bundle fields.
