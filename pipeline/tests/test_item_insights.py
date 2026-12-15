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

    def test_pro_rows_missing_dir(self):
        from pipeline.item_insights import load_pro_item_rows

        out = load_pro_item_rows(FIXTURES / "does-not-exist", self.heroes, self.items, self.base)
        self.assertEqual(out["rows"], [])
        self.assertEqual(out["summary"]["games"], 0)


if __name__ == "__main__":
    unittest.main()
