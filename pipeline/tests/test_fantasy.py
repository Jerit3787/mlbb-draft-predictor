import math
import unittest

from pipeline.tests.fixtures import api_records


def heroes_body():
    return api_records(
        [
            {
                "data": {
                    "hero": {"data": {"name": "Miya", "head": "https://img/miya.png"}},
                    "hero_id": 1,
                }
            },
            {
                "data": {
                    "hero": {"data": {"name": "Estes", "head": "https://img/estes.png"}},
                    "hero_id": 2,
                }
            },
        ]
    )


def positions_body():
    return api_records(
        [
            {
                "data": {
                    "hero_id": 2,
                    "hero": {
                        "data": {
                            "name": "Estes",
                            "sortid": [
                                {"data": {"sort_title": "Support"}},
                                {"data": {"sort_title": "Mage"}},
                                {"data": {"sort_title": "Healer"}},
                            ],
                            "roadsort": [{"data": {"road_sort_title": "Roam"}}],
                        }
                    },
                }
            },
            {
                "data": {
                    "hero_id": 1,
                    "hero": {
                        "data": {
                            "name": "Miya",
                            "sortid": [{"data": {"sort_title": "Marksman"}}],
                            "roadsort": [
                                {"data": {"road_sort_title": "Gold"}},
                                {"data": {"road_sort_title": "Support"}},
                            ],
                        }
                    },
                }
            },
        ]
    )


def rank_body():
    return api_records(
        [
            {
                "data": {
                    "main_heroid": 1,
                    "main_hero_win_rate": 0.501,
                    "main_hero_appearance_rate": 0.03,
                    "main_hero_ban_rate": 0.07,
                }
            },
            {
                "data": {
                    "main_heroid": 2,
                    "main_hero_win_rate": 0.53,
                    "main_hero_appearance_rate": 0.02,
                    "main_hero_ban_rate": 0.05,
                }
            },
        ]
    )


def timeline_body(rate):
    return api_records([{"data": {"total_win_rate": rate, "time_win_rate": []}}])


class ParseHeroesTests(unittest.TestCase):
    def test_parse_heroes_merges_sources(self):
        from pipeline.fantasy import parse_heroes

        heroes = parse_heroes(
            heroes_body(),
            positions_body(),
            rank_body(),
            {(1, "gold"): timeline_body(0.515), (2, "roam"): timeline_body("not-a-number")},
        )
        self.assertEqual([h["id"] for h in heroes], [1, 2])
        miya, estes = heroes
        self.assertEqual(miya["name"], "Miya")
        self.assertEqual(miya["portrait"], "https://img/miya.png")
        self.assertEqual(miya["roles"], ["marksman"])
        self.assertEqual(miya["lanes"], ["gold"])
        self.assertAlmostEqual(miya["winRate"], 0.501)
        self.assertAlmostEqual(miya["pickRate"], 0.03)
        self.assertAlmostEqual(miya["banRate"], 0.07)
        self.assertEqual(miya["laneWinRates"], {"gold": 0.515})
        self.assertEqual(estes["roles"], ["support", "mage"])
        self.assertEqual(estes["lanes"], ["roam"])
        self.assertEqual(estes["laneWinRates"], {})

    def test_parse_heroes_uses_lane_body_fallback_and_defaults(self):
        from pipeline.fantasy import parse_heroes

        positions = positions_body()
        positions["data"]["records"][0]["data"]["hero"]["data"]["roadsort"] = []
        lane_bodies = {
            2: api_records(
                [
                    {
                        "data": {
                            "hero_id": 2,
                            "hero": {
                                "data": {
                                    "roadsort": [{"data": {"road_sort_title": "Roamer"}}]
                                }
                            },
                        }
                    }
                ]
            )
        }
        heroes = parse_heroes(
            heroes_body(), positions, api_records([]), {}, lane_bodies=lane_bodies
        )
        estes = next(h for h in heroes if h["id"] == 2)
        self.assertEqual(estes["lanes"], ["roam"])
        self.assertEqual(estes["winRate"], 0.0)
        self.assertEqual(estes["pickRate"], 0.0)
        self.assertEqual(estes["banRate"], 0.0)


class ParsePairMatricesTests(unittest.TestCase):
    def test_pair_matrices_symmetry_and_reliability(self):
        from pipeline.fantasy import parse_pair_matrices

        hero_ids = [1, 2, 3]
        heroes = [
            {"id": 1, "pickRate": 0.002},
            {"id": 2, "pickRate": 0.008},
            {"id": 3, "pickRate": 0.018},
        ]
        teammates = {
            1: api_records(
                [
                    {
                        "data": {
                            "main_heroid": 1,
                            "sub_hero": [
                                {"heroid": 2, "increase_win_rate": 0.02},
                                {"heroid": 3, "increase_win_rate": -0.01},
                                {"heroid": 99, "increase_win_rate": 0.5},
                            ],
                        }
                    }
                ]
            ),
            2: api_records(
                [
                    {
                        "data": {
                            "main_heroid": 2,
                            "sub_hero": [
                                {"heroid": 1, "increase_win_rate": 0.04},
                                {"heroid": 3, "increase_win_rate": 0.03},
                            ],
                        }
                    }
                ]
            ),
            3: api_records(
                [
                    {
                        "data": {
                            "main_heroid": 3,
                            "sub_hero": [
                                {"heroid": 1, "increase_win_rate": 0.01},
                                {"heroid": 2, "increase_win_rate": -0.01},
                            ],
                        }
                    }
                ]
            ),
        }
        counters = {
            1: api_records(
                [
                    {
                        "data": {
                            "main_heroid": 1,
                            "sub_hero": [
                                {"heroid": 2, "increase_win_rate": 0.04},
                                {"heroid": 3, "increase_win_rate": -0.02},
                                {"heroid": 99, "increase_win_rate": 0.9},
                            ],
                        }
                    }
                ]
            ),
            2: api_records(
                [
                    {
                        "data": {
                            "main_heroid": 2,
                            "sub_hero": [{"heroid": 1, "increase_win_rate": -0.01}],
                        }
                    }
                ]
            ),
            3: api_records(
                [
                    {
                        "data": {
                            "main_heroid": 3,
                            "sub_hero": [
                                {"heroid": 1, "increase_win_rate": 0.0},
                                {"heroid": 2, "increase_win_rate": 0.01},
                            ],
                        }
                    }
                ]
            ),
        }
        ally, counter = parse_pair_matrices(hero_ids, heroes, teammates, counters)
        r = [0.5, 0.8, 0.9]
        rp = lambda i, j: math.sqrt(r[i] * r[j])

        self.assertEqual(len(ally), 3)
        self.assertEqual(len(ally[0]), 3)
        for i in range(3):
            self.assertEqual(ally[i][i], 0.0)
            self.assertAlmostEqual(counter[i][i], 0.0)
            for j in range(3):
                self.assertAlmostEqual(ally[i][j], ally[j][i])
                self.assertAlmostEqual(counter[i][j], -counter[j][i])

        self.assertAlmostEqual(ally[0][1], ((0.02 + 0.04) / 2) * rp(0, 1))
        self.assertAlmostEqual(ally[0][2], ((-0.01 + 0.01) / 2) * rp(0, 2))
        self.assertAlmostEqual(ally[1][2], ((0.03 - 0.01) / 2) * rp(1, 2))
        self.assertAlmostEqual(counter[0][1], ((0.04 - (-0.01)) / 2) * rp(0, 1))
        self.assertAlmostEqual(counter[0][2], ((-0.02 - 0.0) / 2) * rp(0, 2))
        # c(2,3) is missing, so c(2,3)=0 while c(3,2)=0.01.
        self.assertAlmostEqual(counter[1][2], ((0.0 - 0.01) / 2) * rp(1, 2))
        self.assertAlmostEqual(counter[2][1], ((0.01 - 0.0) / 2) * rp(1, 2))

    def test_pair_matrices_missing_bodies_are_zero(self):
        from pipeline.fantasy import parse_pair_matrices

        ids = [1, 2]
        heroes = [{"id": 1, "pickRate": 0.05}, {"id": 2, "pickRate": 0.05}]
        ally, counter = parse_pair_matrices(ids, heroes, {}, {})
        self.assertEqual(ally, [[0.0, 0.0], [0.0, 0.0]])
        self.assertEqual(counter, [[0.0, 0.0], [0.0, 0.0]])


def equipment_body():
    return api_records(
        [
            {"data": {"equipid": 3005, "equipname": "Swift Boots", "equipicon": "swift.png"}},
            {"data": {"equipid": 3006, "equipname": "Warrior Boots", "equipicon": "warrior.png"}},
        ]
    )


def spells_body():
    # Real responses wrap the usable values in __data and put "@..." placeholders on the
    # outer fields; parsers must resolve the nested values.
    return api_records(
        [
            {
                "data": {
                    "battleskillid": 20030,
                    "skillname": "@__data.skillname1",
                    "skillicon": "@__data.skillicon",
                    "__data": {
                        "skillname": "Inspire",
                        "skillicon": "inspire.png",
                        "skilldesc": "Enhance Basic Attacks",
                    },
                }
            }
        ]
    )


def emblems_body():
    return api_records(
        [
            {
                "data": {
                    "giftid": 1211,
                    "emblemskill": {"skillname": "Fatal", "skillicon": "fatal.png"},
                }
            },
            {
                "data": {
                    "giftid": 521,
                    "emblemskill": {"skillname": "Bargain Hunter", "skillicon": "bargain.png"},
                }
            },
        ]
    )


def build_entry(
    *,
    pick_rate,
    win_rate,
    equipids,
    runes,
    emblem_name="Marksman",
    spell_id=20030,
    spell_name="Inspire",
    spell_icon="inspire.png",
    icons=True,
):
    return {
        "build_pick_rate": pick_rate,
        "build_win_rate": win_rate,
        "equipid": equipids,
        "new_rune_skill": runes,
        "emblem": {
            "data": {
                "emblemname": emblem_name,
                "attriicon": "emblem.png" if icons else "",
                "emblemattr": {"emblemattr": "+15% Attack Speed\n+16 Adaptive Attack\n"},
            }
        },
        "battleskill": {
            "data": {
                "battleskillid": spell_id,
                "__data": {"skillname": spell_name, "skillicon": spell_icon if icons else ""},
                "skillname": "@__data.skillname1",
                "skillicon": "@__data.skillicon",
            }
        },
    }


def builds_body(builds):
    return api_records([{"data": {"build": builds}}])


class ParseBuildsTests(unittest.TestCase):
    def test_parse_builds_picks_highest_pick_rate_and_maps_names(self):
        from pipeline.fantasy import parse_builds

        heroes = [{"id": 1}, {"id": 2}]
        builds = {
            (1, "gold"): builds_body(
                [
                    build_entry(
                        pick_rate=0.03,
                        win_rate=0.60,
                        equipids=[3006],
                        runes=[1211],
                        spell_id=20030,
                    ),
                    build_entry(
                        pick_rate=0.15,
                        win_rate=0.55,
                        equipids=[3005, 3003],
                        runes=[1211, 521, 7777],
                        spell_id=99999,
                        spell_name="Weird Spell",
                        spell_icon="weird.png",
                    ),
                ]
            ),
            (1, "mid"): builds_body([]),
            (2, "roam"): builds_body([build_entry(pick_rate=0.1, win_rate=0.5, equipids=[3006], runes=[])]),
        }
        result = parse_builds(heroes, builds, equipment_body(), spells_body(), emblems_body())
        self.assertEqual(set(result.keys()), {"1", "2"})
        self.assertEqual(set(result["1"].keys()), {"gold"})
        gold = result["1"]["gold"]
        self.assertEqual(
            gold["items"],
            [
                {"id": "3005", "name": "Swift Boots", "icon": "swift.png"},
                {"id": "3003", "name": "Item 3003", "icon": ""},
            ],
        )
        self.assertEqual(
            gold["emblem"],
            {"name": "Marksman", "attrs": "+15% Attack Speed\n+16 Adaptive Attack\n", "icon": "emblem.png"},
        )
        self.assertEqual(gold["spell"], {"id": "99999", "name": "Weird Spell", "icon": "weird.png"})
        self.assertEqual(
            gold["runes"],
            [
                {"id": "1211", "name": "Fatal"},
                {"id": "521", "name": "Bargain Hunter"},
                {"id": "7777", "name": "Talent 7777"},
            ],
        )
        self.assertAlmostEqual(gold["pickRate"], 0.15)
        self.assertAlmostEqual(gold["winRate"], 0.55)

        # Known spell id is resolved through the spells catalogue.
        roam = result["2"]["roam"]
        self.assertEqual(roam["spell"], {"id": "20030", "name": "Inspire", "icon": "inspire.png"})
        self.assertEqual(roam["runes"], [])

    def test_parse_builds_missing_icon_is_empty_string(self):
        from pipeline.fantasy import parse_builds

        builds = {
            (1, "gold"): builds_body(
                [
                    build_entry(
                        pick_rate=0.2,
                        win_rate=0.5,
                        equipids=[3003],
                        runes=[7777],
                        spell_id=99999,
                        spell_name="Mystery",
                        icons=False,
                    )
                ]
            )
        }
        result = parse_builds([{"id": 1}], builds, api_records([]), api_records([]), api_records([]))
        gold = result["1"]["gold"]
        self.assertEqual(gold["items"][0]["icon"], "")
        self.assertEqual(gold["emblem"]["icon"], "")
        self.assertEqual(gold["spell"]["icon"], "")
        self.assertEqual(gold["spell"]["name"], "Mystery")
        self.assertEqual(gold["runes"], [{"id": "7777", "name": "Talent 7777"}])

    def test_parse_builds_never_leaks_placeholder_spell_strings(self):
        from pipeline.fantasy import parse_builds

        builds = {
            (1, "gold"): builds_body(
                [
                    build_entry(
                        pick_rate=0.2,
                        win_rate=0.5,
                        equipids=[3003],
                        runes=[],
                        spell_id=12345,
                        spell_name="@__data.skillname1",
                        spell_icon="@__data.skillicon",
                    )
                ]
            )
        }
        result = parse_builds([{"id": 1}], builds, api_records([]), spells_body(), api_records([]))
        spell = result["1"]["gold"]["spell"]
        self.assertEqual(spell["name"], "Spell 12345")
        self.assertEqual(spell["icon"], "")
        self.assertFalse(spell["name"].startswith("@"))

    def test_parse_builds_ignores_malformed_build_payload(self):
        from pipeline.fantasy import parse_builds

        builds = {(1, "gold"): {"code": 0, "data": {"records": []}}}
        result = parse_builds([{"id": 1}], builds, api_records([]), api_records([]), api_records([]))
        self.assertEqual(result, {})

    def test_parse_builds_with_alts_sorts_dedups_and_builds_compact_catalog(self):
        from pipeline.fantasy import parse_builds_with_alts

        bodies = {
            (1, "gold"): builds_body(
                [
                    # Lower pick rate -> alt 1
                    build_entry(
                        pick_rate=0.10,
                        win_rate=0.56,
                        equipids=[3006, 3005],
                        runes=[1211, 521],
                        spell_id=20030,
                        emblem_name="Marksman",
                    ),
                    # Highest pick rate -> primary (Build 1)
                    build_entry(
                        pick_rate=0.25,
                        win_rate=0.55,
                        equipids=[3005],
                        runes=[1211],
                        spell_id=20030,
                        emblem_name="Marksman",
                    ),
                    # Exact duplicate of alt 1 -> deduplicated
                    build_entry(
                        pick_rate=0.05,
                        win_rate=0.51,
                        equipids=[3006, 3005],
                        runes=[1211, 521],
                        spell_id=20030,
                        emblem_name="Marksman",
                    ),
                ]
            )
        }
        builds, catalog = parse_builds_with_alts(
            [{"id": 1}],
            bodies,
            equipment_body(),
            spells_body(),
            emblems_body(),
            known_item_ids={"3005"},
        )
        gold = builds["1"]["gold"]
        # Primary keeps exact legacy structure
        self.assertEqual([i["id"] for i in gold["items"]], ["3005"])
        self.assertEqual(gold["pickRate"], 0.25)
        # Exactly 1 distinct alt build
        self.assertEqual(len(gold["alts"]), 1)
        alt = gold["alts"][0]
        self.assertEqual(alt["itemIds"], ["3006", "3005"])
        self.assertEqual(alt["spellId"], "20030")
        self.assertEqual(alt["emblem"], "Marksman")
        self.assertEqual(alt["runeIds"], ["1211", "521"])
        self.assertAlmostEqual(alt["pickRate"], 0.10, places=4)
        self.assertAlmostEqual(alt["winRate"], 0.56, places=4)
        # Catalog omits 3005 (already in known_item_ids), keeps 3006, spell, emblem, and string runes
        self.assertEqual(set(catalog["items"].keys()), {"3006"})
        self.assertEqual(catalog["spells"]["20030"]["name"], "Inspire")
        self.assertIn("Marksman", catalog["emblems"])
        self.assertEqual(catalog["runes"], {"1211": "Fatal", "521": "Bargain Hunter"})

    def test_parse_builds_with_alts_single_build_truncation_and_winrate_tiebreak(self):
        from pipeline.fantasy import parse_builds_with_alts

        # Single build omits alts and yields empty catalog
        single_bodies = {
            (1, "gold"): builds_body(
                [build_entry(pick_rate=0.2, win_rate=0.5, equipids=[3005], runes=[1211], spell_id=20030)]
            )
        }
        s_builds, s_cat = parse_builds_with_alts(
            [{"id": 1}], single_bodies, equipment_body(), spells_body(), emblems_body()
        )
        self.assertNotIn("alts", s_builds["1"]["gold"])
        self.assertEqual(s_cat, {})

        # 4 distinct builds with equal pick_rate tie-broken by win_rate, truncated to max_builds=3
        four_bodies = {
            (1, "gold"): builds_body(
                [
                    build_entry(pick_rate=0.10, win_rate=0.52, equipids=[3005], runes=[], spell_id=20030),
                    build_entry(pick_rate=0.10, win_rate=0.58, equipids=[3006], runes=[], spell_id=20030),
                    build_entry(pick_rate=0.10, win_rate=0.55, equipids=[3005, 3006], runes=[], spell_id=20030),
                    build_entry(pick_rate=0.10, win_rate=0.49, equipids=[3006, 3005], runes=[], spell_id=20030),
                ]
            )
        }
        f_builds, _ = parse_builds_with_alts(
            [{"id": 1}], four_bodies, equipment_body(), spells_body(), emblems_body(), max_builds=3
        )
        gold = f_builds["1"]["gold"]
        self.assertEqual([i["id"] for i in gold["items"]], ["3006"])  # win_rate 0.58 wins tie-break
        self.assertEqual(len(gold["alts"]), 2)
        self.assertEqual([a["winRate"] for a in gold["alts"]], [0.55, 0.52])


class ReliabilityTests(unittest.TestCase):
    def test_hero_reliability(self):
        from pipeline import config
        from pipeline.fantasy import hero_reliability

        self.assertEqual(config.META_PICK_SHRINK, 0.002)
        self.assertAlmostEqual(hero_reliability(0.0), 0.0)
        self.assertAlmostEqual(hero_reliability(0.002), 0.5)
        self.assertAlmostEqual(hero_reliability(0.006), 0.75)
        self.assertAlmostEqual(hero_reliability(0.0058), 0.0058 / (0.0058 + 0.002))
        self.assertAlmostEqual(hero_reliability(0.0014), 0.0014 / (0.0014 + 0.002))


if __name__ == "__main__":
    unittest.main()
