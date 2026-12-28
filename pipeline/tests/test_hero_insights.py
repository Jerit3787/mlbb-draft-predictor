import unittest


def detail_body(skills, speciality=None):
    return {
        "code": 0,
        "data": {
            "records": [
                {
                    "data": {
                        "hero": {
                            "data": {
                                "name": "Fixture Hero",
                                "speciality": speciality if speciality is not None else [],
                                "heroskilllist": [{"skilllistid": 1, "skilllist": skills}],
                            }
                        }
                    }
                }
            ]
        },
    }


def skill(name, tags=None, desc=""):
    data = {"skillname": name, "skilldesc": desc}
    if tags is not None:
        data["skilltag"] = [{"tagid": i + 1, "tagname": tag} for i, tag in enumerate(tags)]
    return data


AKAI_BODY = detail_body(
    [
        skill(
            "Tai Chi",
            ["Buff"],
            "Akai gains a 25<font color=\"26e407\"> (+0.05 Max HP)</font> shield for 4s on each skill cast.",
        ),
        skill(
            "Headbutt",
            ["Mobility", "CC"],
            "Akai charges in the target direction, dealing 300<font color=\"fba51f\"> damage</font> to enemies along the way.\n\n"
            "Upon hitting an enemy hero, he knocks them airborne for 0.5s.",
        ),
        skill(
            "Body Slam",
            ["AOE"],
            "Akai slams his body into the ground, <font color=\"fb1f1f\">slowing them by 45%</font> for 2s.",
        ),
        skill(
            "Heavy Spin",
            ["CC", "AOE"],
            "Akai spins for 4s, dealing damage to nearby enemies and knocking them back. "
            "Knocked-back enemy heroes also knock back any enemy heroes they collide with.\n\n"
            "This skill can only be interrupted by Suppression.",
        ),
    ],
    ["Guard", "Crowd Control"],
)

MIYA_BODY = detail_body(
    [
        skill("Moon Blessing", ["Buff"], "Each time Miya's Basic Attack hits a target, she gains Attack Speed."),
        skill(
            "Arrow of Eclipse",
            ["CC", "AOE"],
            "Miya calls upon the power of <font color=\"a6aafb\">Moon Eclipse</font> in the target area, dealing Physical Damage "
            "and <font color=\"fb1f1f\">immobilizing</font> them for 1.2s.",
        ),
        skill(
            "Hidden Moonlight",
            ["Conceal", "Remove CC"],
            "Miya removes all debuffs and enters the <font color=\"a6aafb\">Conceal</font> state, gaining Movement Speed.",
        ),
        skill(
            "Frost Shot",
            ["CC"],
            "Fires a chilling arrow that <font color=\"fb1f1f\">slows</font> enemies by 20%.",
        ),
    ],
    ["Finisher", "Damage"],
)


class TraitTests(unittest.TestCase):
    def test_akai_traits(self):
        from pipeline.hero_insights import parse_hero_traits

        traits = parse_hero_traits(AKAI_BODY)
        self.assertEqual(traits["ccSkills"], 2)
        self.assertEqual(traits["hardCcSkills"], 2)
        self.assertEqual(traits["softCcSkills"], 0)
        self.assertIn("airborne", traits["hardCcTypes"])
        self.assertIn("knockback", traits["hardCcTypes"])
        # "interrupted by Suppression" is not Akai applying suppression.
        self.assertNotIn("suppress", traits["hardCcTypes"])
        self.assertEqual([d["name"] for d in traits["ccSkillDetails"]], ["Headbutt", "Heavy Spin"])
        self.assertEqual(traits["speciality"], ["Guard", "Crowd Control"])
        headbutt = traits["ccSkillDetails"][0]
        self.assertEqual(headbutt["tags"], ["Mobility", "CC"])
        self.assertEqual(headbutt["hardCcTypes"], ["airborne"])

    def test_miya_traits(self):
        from pipeline.hero_insights import parse_hero_traits

        traits = parse_hero_traits(MIYA_BODY)
        self.assertEqual(traits["ccSkills"], 2)
        self.assertEqual(traits["hardCcSkills"], 1)
        self.assertEqual(traits["softCcSkills"], 1)
        self.assertEqual(traits["hardCcTypes"], ["immobilize"])
        self.assertEqual([d["name"] for d in traits["ccSkillDetails"]], ["Arrow of Eclipse", "Frost Shot"])
        arrow = traits["ccSkillDetails"][0]
        self.assertEqual(arrow["hardCcTypes"], ["immobilize"])
        self.assertEqual(traits["ccSkillDetails"][1]["hardCcTypes"], [])
        self.assertEqual(traits["speciality"], ["Finisher", "Damage"])

    def test_traits_handle_missing_fields(self):
        from pipeline.hero_insights import parse_hero_traits

        for body in ({}, {"data": {}}, {"data": {"records": []}}, None):
            traits = parse_hero_traits(body)
            self.assertEqual(traits["ccSkills"], 0)
            self.assertEqual(traits["hardCcSkills"], 0)
            self.assertEqual(traits["softCcSkills"], 0)
            self.assertEqual(traits["hardCcTypes"], [])
            self.assertEqual(traits["ccSkillDetails"], [])
            self.assertEqual(traits["speciality"], [])

        odd = detail_body([{"skillname": None, "skilldesc": None, "skilltag": "bad"}, {}, "junk"])
        traits = parse_hero_traits(odd)
        self.assertEqual(traits["ccSkills"], 0)
        self.assertEqual(traits["speciality"], [])


class CurveTests(unittest.TestCase):
    def test_parse_lane_curves_sorted_and_sanitized(self):
        from pipeline.hero_insights import parse_lane_curves

        body = {
            "data": {
                "records": [
                    {
                        "data": {
                            "time_win_rate": [
                                {"time_min": 20, "win_rate": 0.5344},
                                {"time_min": 10, "time_max": 12, "win_rate": 0.4593},
                                {"time_min": 18, "time_max": 20, "win_rate": 0.5336},
                                {"time_min": 12, "time_max": 14, "win_rate": 0.4785},
                                {"time_min": 14, "time_max": 16, "win_rate": 0.5061},
                                {"time_min": 16, "time_max": 18, "win_rate": 0.5216},
                                {"time_min": 22, "time_max": 24, "win_rate": 1.5},
                                {"time_min": 24, "time_max": 26, "win_rate": -0.1},
                                {"time_min": 26, "time_max": 28, "win_rate": "nan"},
                                {"time_min": 28, "time_max": 30, "win_rate": None},
                                {"time_max": 12, "win_rate": 0.5},
                            ]
                        }
                    }
                ]
            }
        }
        curves = parse_lane_curves(body)
        self.assertEqual(
            curves,
            [
                {"min": 10, "max": 12, "winRate": 0.4593},
                {"min": 12, "max": 14, "winRate": 0.4785},
                {"min": 14, "max": 16, "winRate": 0.5061},
                {"min": 16, "max": 18, "winRate": 0.5216},
                {"min": 18, "max": 20, "winRate": 0.5336},
                {"min": 20, "max": None, "winRate": 0.5344},
            ],
        )

    def test_parse_lane_curves_missing(self):
        from pipeline.hero_insights import parse_lane_curves

        self.assertEqual(parse_lane_curves({}), [])
        self.assertEqual(parse_lane_curves(None), [])
        self.assertEqual(parse_lane_curves({"data": {"records": [{"data": {}}]}}), [])


class DamageProfileTest(unittest.TestCase):
    @staticmethod
    def fixture(name):
        import json
        from pathlib import Path

        path = Path(__file__).parent / "fixtures_phase3" / f"detail_{name}.json"
        with path.open("r", encoding="utf-8") as handle:
            return json.load(handle)

    def test_damage_type_from_skill_labels(self):
        from pipeline.hero_insights import parse_hero_traits

        self.assertEqual(parse_hero_traits(self.fixture("miya"), ["marksman"])["damageType"], "physical")
        self.assertEqual(parse_hero_traits(self.fixture("eudora"), ["mage"])["damageType"], "magic")
        self.assertEqual(
            parse_hero_traits(self.fixture("esmeralda"), ["mage", "tank"])["damageType"], "mixed"
        )

    def test_damage_type_fallback_without_labels(self):
        from pipeline.hero_insights import parse_hero_traits

        self.assertEqual(parse_hero_traits({}, ["mage"])["damageType"], "magic")
        self.assertEqual(parse_hero_traits({}, ["tank"])["damageType"], "physical")
        self.assertEqual(parse_hero_traits({})["damageType"], "physical")

    def test_skill_tags_from_official_tags(self):
        from pipeline.hero_insights import parse_hero_traits

        eudora = parse_hero_traits(self.fixture("eudora"), ["mage"])["skillTags"]
        self.assertEqual(eudora, {"heal": False, "shield": False, "burst": True, "mobility": False})
        self.assertTrue(parse_hero_traits(self.fixture("estes"), ["support"])["skillTags"]["heal"])
        self.assertEqual(
            parse_hero_traits({})["skillTags"],
            {"heal": False, "shield": False, "burst": False, "mobility": False},
        )


def _detail_with(abilityshow=None, recommendlevel=None, skill_groups=None):
    hero = {}
    if abilityshow is not None:
        hero["abilityshow"] = abilityshow
    if recommendlevel is not None:
        hero["recommendlevel"] = recommendlevel
    if skill_groups is not None:
        hero["heroskilllist"] = [
            {"skilllist": [{"skillid": sid, "skillname": name} for sid, name in group]}
            for group in skill_groups
        ]
    return {"data": {"records": [{"data": {"hero": {"data": hero}}}]}}


class HeroProfileAndCombosTest(unittest.TestCase):
    def test_parse_hero_profile_standard_four_skill_special_and_no_ult(self):
        from pipeline.hero_insights import parse_hero_profile

        # Standard 3-active hero with -0-1/2 level-1 suffix (Miya)
        miya = parse_hero_profile(
            _detail_with(["10", "70", "40", "10"], ["3", "1", "2", "0", "1/2"])
        )
        self.assertEqual(miya, {"ratings": [10, 70, 40, 10], "skillOrder": ["Ult", "S1", "S2"]})

        # 4-skill hero (Zhask)
        zhask = parse_hero_profile(
            _detail_with(["30", "80", "50", "40"], ["4", "1", "2", "3"])
        )
        self.assertEqual(zhask["skillOrder"], ["Ult", "S1", "S2", "S3"])

        # 3-leveled + 4th-special-skill hero (Pharsa: 5 skills in group 0, recommendlevel 3-2-1)
        pharsa = parse_hero_profile(
            _detail_with(
                ["20", "90", "60", "30"],
                ["3", "2", "1"],
                skill_groups=[
                    [
                        (5240, "Spiritual Unity"),
                        (5210, "Curse of Crow"),
                        (5220, "Energy Impact"),
                        (5230, "Feathered Air Strike"),
                        (5250, "Wings by Wings"),
                    ]
                ],
            )
        )
        self.assertEqual(pharsa["skillOrder"], ["Ult", "S2", "S1"])

        # No-Ult heroes (Julian 1-3-2, Suyou 2-3-1, Hirara 2-1)
        self.assertEqual(
            parse_hero_profile(_detail_with(recommendlevel=["1", "3", "2"]))["skillOrder"],
            ["S1", "S3", "S2"],
        )
        self.assertEqual(
            parse_hero_profile(_detail_with(recommendlevel=["2", "3", "1", "0", "2/1"]))["skillOrder"],
            ["S2", "S3", "S1"],
        )
        self.assertEqual(
            parse_hero_profile(_detail_with(recommendlevel=["2", "1", "0", "0", "2/1"]))["skillOrder"],
            ["S2", "S1"],
        )
        self.assertIsNone(parse_hero_profile({}))
        self.assertIsNone(parse_hero_profile(None))
        # Malformed abilityshow (inf, bool, wrong length) must not crash or emit bogus ratings
        self.assertIsNone(parse_hero_profile(_detail_with(["inf", "70", "40", "10"])))
        self.assertIsNone(parse_hero_profile(_detail_with([True, 70, 40, 10])))
        self.assertIsNone(parse_hero_profile(_detail_with(["10", "20"])))

    def test_parse_skill_combos_resolves_hanzo_guinevere_pharsa_and_orders_phases(self):
        from pipeline.hero_insights import parse_skill_combos

        # Hanzo: demon-form skill IDs 69100 and 69200 are multiples of 100!
        # Exact heroskilllist match MUST run before sid % 100 == 0 -> BA.
        hanzo_detail = _detail_with(
            recommendlevel=["3", "1", "2"],
            skill_groups=[
                [(69040, "Ame no Habakiri"), (69010, "Ninjutsu: Demon Feast"), (69020, "Ninjutsu: Soul Reap"), (69030, "Kinjutsu: Pinnacle Ninja")],
                [(69040, "Ame no Habakiri"), (69100, "Ninjutsu: Demon Thorn"), (69200, "Ninjutsu: Devastator"), (69300, "Kinjutsu: Return")],
            ],
        )
        hanzo_combos = {
            "data": {
                "records": [
                    {
                        "data": {
                            "title": "TEAMFIGHT COMBOS",
                            "skill_id": [{"data": {"skillid": 69030}}, {"data": {"skillid": 69100}}, {"data": {"skillid": 69200}}, {"data": {"skillid": 69000}}],
                            "desc": "Use <b>Ult</b> then demon skills.",
                        }
                    },
                    {
                        "data": {
                            "title": "LANING COMBOS",
                            "skill_id": [{"data": {"skillid": 69010}}, {"data": {"skillid": 69000}}],
                            "desc": "Farm quickly.",
                        }
                    },
                ]
            }
        }
        parsed_hanzo = parse_skill_combos(hanzo_combos, hanzo_detail)
        # Laning ordered before Teamfight
        self.assertEqual([c["title"] for c in parsed_hanzo], ["Laning", "Teamfight"])
        self.assertEqual(parsed_hanzo[0]["steps"], [["S1", "Ninjutsu: Demon Feast"], ["BA"]])
        self.assertEqual(
            parsed_hanzo[1]["steps"],
            [
                ["Ult", "Kinjutsu: Pinnacle Ninja"],
                ["S1", "Ninjutsu: Demon Thorn"],
                ["S2", "Ninjutsu: Devastator"],
                ["BA"],
            ],
        )
        self.assertEqual(parsed_hanzo[1]["desc"], "Use Ult then demon skills.")

        # Guinevere: bare int 8025 resolves via (sid // 10) * 10 -> 8020 (S2 · Spatial Migration)
        guin_detail = _detail_with(
            recommendlevel=["3", "1", "2"],
            skill_groups=[
                [(8040, "Super Magic"), (8010, "Energy Wave"), (8020, "Spatial Migration"), (8030, "Violet Requiem")]
            ],
        )
        guin_combos = {
            "data": {
                "records": [
                    {
                        "data": {
                            "title": "TEAMFIGHT COMBOS",
                            "skill_id": [{"data": {"skillid": 8020}}, {"data": {"skillid": 8030}}, 8025, {"data": {"skillid": 8010}}],
                            "desc": "Jump, Ult, dash out.",
                        }
                    }
                ]
            }
        }
        parsed_guin = parse_skill_combos(guin_combos, guin_detail)
        self.assertEqual(
            parsed_guin[0]["steps"],
            [
                ["S2", "Spatial Migration"],
                ["Ult", "Violet Requiem"],
                ["S2", "Spatial Migration"],
                ["S1", "Energy Wave"],
            ],
        )

        # Pharsa: slot 3 = Ult, slot 4 = S4 (Wings by Wings)
        pharsa_detail = _detail_with(
            recommendlevel=["3", "2", "1"],
            skill_groups=[
                [
                    (5240, "Spiritual Unity"),
                    (5210, "Curse of Crow"),
                    (5220, "Energy Impact"),
                    (5230, "Feathered Air Strike"),
                    (5250, "Wings by Wings"),
                ]
            ],
        )
        pharsa_combos = {
            "data": {
                "records": [
                    {
                        "data": {
                            "title": "TEAMFIGHT COMBOS",
                            "skill_id": [{"data": {"skillid": 5250}}, {"data": {"skillid": 5210}}, {"data": {"skillid": 5230}}],
                            "desc": "Reposition then Ult.",
                        }
                    }
                ]
            }
        }
        parsed_pharsa = parse_skill_combos(pharsa_combos, pharsa_detail)
        self.assertEqual(
            parsed_pharsa[0]["steps"],
            [
                ["S4", "Wings by Wings"],
                ["S1", "Curse of Crow"],
                ["Ult", "Feathered Air Strike"],
            ],
        )

        self.assertEqual(parse_skill_combos({}, {}), [])
        self.assertEqual(parse_skill_combos(None, None), [])

        # Jungler title normalization + tens-digit fallback when skillid is absent from detail
        jungler_combos = {
            "data": {
                "records": [
                    {
                        "data": {
                            "title": "JUNGLER COMBOS",
                            "skill_id": [{"data": {"skillid": 9921}}],
                            "desc": "Clear jungle.",
                        }
                    }
                ]
            }
        }
        parsed_jungler = parse_skill_combos(jungler_combos, {})
        self.assertEqual(parsed_jungler[0]["title"], "Jungler")
        self.assertEqual(parsed_jungler[0]["steps"], [["S2"]])



class MissingSkillTagsTests(unittest.TestCase):
    """Rone stopped sending skill tags in December 2026; tags are the only CC label."""

    UNTAGGED = detail_body(
        [
            skill("Timid Courage", [], "Dori knocks back nearby enemies, dealing 250 Magic Damage."),
            skill("Banner Twirl", [], "Slows enemies by 15% for 1.5s."),
        ],
        ["Burst"],
    )

    def test_known_hero_keeps_its_last_tags(self):
        from pipeline.hero_insights import parse_hero_traits

        previous = parse_hero_traits(AKAI_BODY)
        traits = parse_hero_traits(self.UNTAGGED, ["mage"], previous)
        for key in ("ccSkills", "hardCcSkills", "softCcSkills", "hardCcTypes", "ccSkillDetails", "skillTags"):
            self.assertEqual(traits[key], previous[key], key)
        self.assertEqual(traits["ccSkills"], 2)
        self.assertEqual(traits["speciality"], ["Burst"])  # everything else stays current
        self.assertEqual(traits["damageType"], "magic")

    def test_known_hero_without_cc_is_not_guessed_from_text(self):
        from pipeline.hero_insights import parse_hero_traits

        previous = parse_hero_traits(detail_body([skill("Buff", ["Buff"], "Helps.")]))
        self.assertEqual(parse_hero_traits(self.UNTAGGED, None, previous)["ccSkills"], 0)

    def test_new_hero_gets_hard_cc_from_skill_text(self):
        from pipeline.hero_insights import parse_hero_traits

        traits = parse_hero_traits(self.UNTAGGED)
        self.assertEqual((traits["ccSkills"], traits["hardCcSkills"], traits["softCcSkills"]), (1, 1, 0))
        self.assertEqual(traits["hardCcTypes"], ["knockback"])

    def test_fresh_tags_win_over_previous(self):
        from pipeline.hero_insights import parse_hero_traits

        previous = parse_hero_traits(AKAI_BODY)
        self.assertEqual(parse_hero_traits(MIYA_BODY, None, previous), parse_hero_traits(MIYA_BODY))


if __name__ == "__main__":
    unittest.main()
