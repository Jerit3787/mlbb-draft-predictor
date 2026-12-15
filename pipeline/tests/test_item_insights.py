import json
import unittest
from pathlib import Path

from pipeline.item_insights import base_item_map, parse_items

FIXTURES = Path(__file__).parent / "fixtures_phase3"

COMPONENT_ID = "2206"  # Steel Legplates: builds into Blade Armor / Chastise Pauldron
DEMON_BOOTS_ID = "2308"
TOUGH_BOOTS_ID = "2302"


def fixture(name):
    with (FIXTURES / name).open("r", encoding="utf-8") as handle:
        return json.load(handle)


class ParseItemsTest(unittest.TestCase):
    def setUp(self):
        self.body = fixture("equipment_expanded.json")
        self.items = parse_items(self.body)

    def tagged(self, tag):
        return sorted(v["name"] for v in self.items.values() if tag in v["tags"])

    def test_parse_items_tags_match_spec_table(self):
        self.assertEqual(self.tagged("antiHeal"), ["Dominance Ice", "Glowing Wand", "Sea Halberd"])
        self.assertEqual(
            self.tagged("magicDefense"), ["Athena's Shield", "Dominance Ice", "Radiant Armor"]
        )
        self.assertEqual(self.tagged("antiAttackSpeed"), ["Chastise Pauldron"])
        self.assertEqual(self.tagged("antiCrit"), ["Blade Armor"])
        self.assertIn("Malefic Roar", self.tagged("physicalPenetration"))
        self.assertIn("Genius Wand", self.tagged("magicPenetration"))
        self.assertIn("Antique Cuirass", self.tagged("physicalDefense"))

    def test_parse_items_keeps_only_finished_items(self):
        self.assertNotIn("3573", self.items)  # roam boot variant
        self.assertNotIn("3422", self.items)  # jungle boot variant
        self.assertNotIn(COMPONENT_ID, self.items)
        self.assertNotIn("1301", self.items)  # plain Boots component
        self.assertIn(DEMON_BOOTS_ID, self.items)
        sea = self.items["3013"]
        self.assertEqual(sea["id"], 3013)
        self.assertEqual(sea["type"], "Attack")
        self.assertIn("+80 Extra Physical Attack", sea["stats"])
        self.assertTrue(sea["icon"].startswith("https://"))
        self.assertEqual(sea["tags"], sorted(sea["tags"]))

    def test_base_item_map_folds_boot_variants(self):
        base = base_item_map(self.body)
        self.assertEqual(base["3573"], DEMON_BOOTS_ID)
        self.assertEqual(base["3422"], TOUGH_BOOTS_ID)
        self.assertEqual(base["3013"], "3013")
        self.assertNotIn(COMPONENT_ID, base)

    def test_parse_items_empty_body(self):
        self.assertEqual(parse_items({}), {})
        self.assertEqual(base_item_map({}), {})


class ProItemRowsTest(unittest.TestCase):
    def setUp(self):
        from pipeline.item_insights import load_pro_item_rows

        body = fixture("equipment_expanded.json")
        self.items = parse_items(body)
        self.base = base_item_map(body)
        self.heroes = fixture("heroes.json")
        self.by_name = {h["name"]: h for h in self.heroes}
        self.out = load_pro_item_rows(FIXTURES / "raw", self.heroes, self.items, self.base)

    def row(self, name):
        hero_id = self.by_name[name]["id"]
        return next(r for r in self.out["rows"] if r["heroId"] == hero_id)

    def test_pro_rows_map_names_items_and_winner(self):
        summary = self.out["summary"]
        self.assertEqual(summary["unmatchedHeroRows"], 0)  # Wu/Zetian resolved
        self.assertEqual(summary["unmatchedNames"], [])
        self.assertEqual(summary["files"], 2)
        self.assertEqual(summary["games"], 2)
        self.assertEqual(summary["gamesWithWinner"], 1)
        self.assertEqual(summary["playerRows"], 20)
        self.assertEqual(len(self.out["rows"]), 20)
        self.assertEqual({r["win"] for r in self.out["rows"]}, {True, False, None})
        self.assertTrue(all(len(r["enemyHeroIds"]) == 5 for r in self.out["rows"]))
        zetian = self.row("Zetian")
        self.assertIs(zetian["win"], True)
        self.assertEqual(zetian["role"], self.by_name["Zetian"]["roles"][0])
        self.assertEqual(zetian["team"], 0)
        self.assertIn(self.by_name["Esmeralda"]["id"], zetian["enemyHeroIds"])
        self.assertNotIn(zetian["heroId"], zetian["enemyHeroIds"])
        self.assertEqual(zetian["game"], "extra_esports_id_match_1041#1")

    def test_pro_rows_ignore_unknown_items(self):
        carmilla = self.row("Carmilla")
        self.assertIn("2306", carmilla["items"])  # 3561 Rapid Boots - Conceal folded to Rapid Boots
        self.assertNotIn("3561", carmilla["items"])
        barats = next(
            r for r in self.out["rows"] if r["heroId"] == self.by_name["Barats"]["id"] and r["win"] is True
        )
        self.assertNotIn(COMPONENT_ID, barats["items"])
        self.assertIn("3203", barats["items"])
        self.assertTrue(all(i in self.items for r in self.out["rows"] for i in r["items"]))
        self.assertTrue(all(len(r["items"]) == len(set(r["items"])) for r in self.out["rows"]))

    def test_pro_rows_carry_match_date(self):
        dates = {r["game"].split("#")[0]: r["date"] for r in self.out["rows"]}
        self.assertEqual(dates["extra_esports_id_match_1041"], "2026-08-16")  # from the schedule
        self.assertEqual(dates["extra_esports_ph_match_apbr-omg-20261009"], "2026-10-09")  # from playoffs

    def test_pro_rows_missing_dir(self):
        from pipeline.item_insights import load_pro_item_rows

        out = load_pro_item_rows(FIXTURES / "does-not-exist", self.heroes, self.items, self.base)
        self.assertEqual(out["rows"], [])
        self.assertEqual(out["summary"]["games"], 0)


class AffinityTest(unittest.TestCase):
    def setUp(self):
        body = fixture("equipment_expanded.json")
        self.items = parse_items(body)
        self.base = base_item_map(body)
        self.guides = fixture("guides_hero_001.json")

    def test_affinity_newest_version_and_lanes(self):
        from pipeline.item_insights import parse_hero_item_affinity

        pro = [{"heroId": 1, "items": ["3013"]}]
        out = parse_hero_item_affinity(self.guides, pro, self.items, self.base)
        # 11 builds from the 8 newest (2.1.x) guides, plus 1 pro build.
        self.assertEqual(out["builds"], 12)
        self.assertEqual(out["items"]["3013"], 0.5)  # 5 guide builds + the pro build
        self.assertEqual(out["items"]["3005"], round(7 / 12, 4))
        gold = out["byLane"]["gold"]
        self.assertEqual(gold["builds"], 11)  # pro rows never count per lane
        self.assertEqual(gold["items"]["3013"], round(5 / 11, 4))
        self.assertEqual(gold["items"]["2305"], round(5 / 11, 4))  # 3554 Swift Boots variant folded in
        self.assertNotIn("3554", out["items"])
        self.assertEqual(set(out["byLane"]), {"gold"})
        self.assertTrue(all(0 < v <= 1 for v in out["items"].values()))

    def test_affinity_falls_back_to_all_versions_below_10(self):
        from pipeline.item_insights import parse_hero_item_affinity

        records = self.guides["data"]["records"]
        newest = [r for r in records if (r["data"]["data"].get("game_version") or "").startswith("2.1")]
        rest = [r for r in records if r not in newest]
        body = {"data": {"records": newest[:2] + rest}}
        out = parse_hero_item_affinity(body, [], self.items, self.base)
        # 2+2 newest builds < 10, so all versions count: 4 + 5 (1.9.x) + 1 (no version).
        self.assertEqual(out["builds"], 10)

    def test_affinity_drops_rare_items_and_handles_empty(self):
        from pipeline.item_insights import AFFINITY_KEEP_MIN, parse_hero_item_affinity

        out = parse_hero_item_affinity(self.guides, [], self.items, self.base)
        self.assertTrue(all(v >= AFFINITY_KEEP_MIN for v in out["items"].values()))
        self.assertEqual(
            parse_hero_item_affinity({}, [], self.items, self.base),
            {"builds": 0, "items": {}, "byLane": {}},
        )

    def test_guide_lane_codes(self):
        from pipeline.item_insights import GUIDE_LANE_CODES

        self.assertEqual(
            GUIDE_LANE_CODES, {"1": "exp", "2": "mid", "3": "roam", "4": "jungle", "5": "gold"}
        )


def evidence_heroes():
    def hero(hero_id, role, damage):
        return {"id": hero_id, "name": f"H{hero_id}", "roles": [role], "traits": {"damageType": damage}}

    heroes = [hero(1, "tank", "physical"), hero(2, "marksman", "physical")]
    heroes += [hero(i, "mage", "magic") for i in range(3, 8)]
    heroes += [hero(i, "fighter", "physical") for i in range(8, 12)]
    return heroes


class CounterEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.items = parse_items(fixture("equipment_expanded.json"))

    def test_counter_evidence_rates(self):
        from pipeline.item_insights import parse_counter_evidence

        vs_marksman = [2, 8, 9, 10, 11]
        vs_none = [8, 9, 10, 11, 3]
        rows = [
            {"game": "a#1", "team": 0, "heroId": 1, "role": "tank", "items": ["3212"], "win": True, "enemyHeroIds": vs_marksman},
            {"game": "b#1", "team": 0, "heroId": 1, "role": "tank", "items": ["3203"], "win": None, "enemyHeroIds": vs_marksman},
            {"game": "c#1", "team": 0, "heroId": 1, "role": "tank", "items": [], "win": False, "enemyHeroIds": vs_none},
            {"game": "d#1", "team": 0, "heroId": 1, "role": "tank", "items": ["3203"], "win": True, "enemyHeroIds": vs_none},
        ]
        out = parse_counter_evidence(rows, evidence_heroes(), self.items)
        self.assertEqual(
            out["threats"]["marksman"]["tank"], {"with": 0.5, "without": 0.0, "nWith": 2, "nWithout": 2}
        )
        self.assertEqual(out["games"], 4)
        self.assertEqual(out["gamesWithWinner"], 3)
        self.assertNotIn("tank", out["threats"]["twoMarksmen"])  # never present: no row with the threat
        self.assertEqual(out["counterTag"], {"marksman": "antiAttackSpeed", "twoMarksmen": "antiCrit", "magic": "magicDefense"})
        self.assertIsNone(out["dateRange"])  # rows without dates

        dated = [dict(row, date=day) for row, day in zip(rows, ["2026-10-09", None, "2026-08-16", "2026-09-01"])]
        self.assertEqual(
            parse_counter_evidence(dated, evidence_heroes(), self.items)["dateRange"],
            {"from": "2026-08-16", "to": "2026-10-09"},
        )

    def test_threats_present_rules(self):
        from pipeline.item_insights import threats_present

        by_id = {h["id"]: h for h in evidence_heroes()}
        self.assertEqual(threats_present([3, 4, 5, 8, 9], by_id), {"magic"})  # 3/5 magic = 0.6
        self.assertEqual(threats_present([3, 4, 8, 9, 10], by_id), set())  # 0.4
        self.assertEqual(threats_present([3, 4], by_id), set())  # fewer than 3 enemies
        self.assertEqual(threats_present([2, 8, 9], by_id), {"marksman"})
        # Only a hero whose primary role is marksman counts (Roger/Edith-style hybrids do not).
        by_id[12] = {"id": 12, "name": "H12", "roles": ["fighter", "marksman"], "traits": {"damageType": "physical"}}
        self.assertEqual(threats_present([12, 8, 9], by_id), set())
        self.assertEqual(threats_present([2, 12, 9], by_id), {"marksman"})

    def test_counter_evidence_antiheal_baseline(self):
        from pipeline.item_insights import parse_counter_evidence

        team_a = [
            {"game": "g#1", "team": 0, "heroId": 3, "role": "mage", "items": ["3105"], "win": True, "enemyHeroIds": [8]},
            {"game": "g#1", "team": 0, "heroId": 1, "role": "tank", "items": ["3206"], "win": True, "enemyHeroIds": [8]},
        ]
        team_b = [
            {"game": "g#1", "team": 1, "heroId": 8, "role": "fighter", "items": ["3203"], "win": False, "enemyHeroIds": [3, 1]},
        ]
        out = parse_counter_evidence(team_a + team_b, evidence_heroes(), self.items)
        self.assertEqual(out["antiHeal"], {"teamShare": 0.5, "holderCounts": {"0": 1, "2": 1}})
        self.assertEqual(out["games"], 1)


if __name__ == "__main__":
    unittest.main()
