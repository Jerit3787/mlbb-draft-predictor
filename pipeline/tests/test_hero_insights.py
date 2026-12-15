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


if __name__ == "__main__":
    unittest.main()
