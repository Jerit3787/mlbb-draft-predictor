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


if __name__ == "__main__":
    unittest.main()
