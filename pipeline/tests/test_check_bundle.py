import contextlib
import copy
import io
import json
import tempfile
import unittest
from pathlib import Path


def hero(hero_id, name):
    return {
        "id": hero_id,
        "name": name,
        "lanes": ["gold"],
        "winRate": 0.5,
        "combos": [{"title": "Laning"}],
        "itemAffinity": {"builds": 12},
    }


def bundle():
    return {
        "meta": {"snapshotDate": "2026-12-28", "itemData": {"proGames": 510}},
        "heroes": [hero(1, "Miya"), hero(2, "Sun")],
        "model": {
            "heroIds": [1, 2],
            "lenses": {"pro": {"heroWeights": [0.1, -0.2], "temperature": 0.16}},
        },
        "builds": {"1": {"gold": {"items": []}}, "2": {"gold": {"items": []}}},
    }


def snapshot(ids=(1, 2), day="2026-12-28"):
    rows = [{"heroId": i, "name": f"Hero {i}"} for i in ids]
    return {"snapshotDate": day, "rankSnapshots": {"mythic_7": {"rank": "mythic", "days": 7, "heroes": rows}}}


class CheckBundleTests(unittest.TestCase):
    def problems(self, change=None, snap=None):
        from pipeline.check_bundle import check_bundle

        new = bundle()
        if change:
            change(new)
        return check_bundle(new, bundle(), snap or snapshot())

    def assertProblem(self, text, change=None, snap=None):
        problems = self.problems(change, snap)
        self.assertEqual(len(problems), 1, problems)
        self.assertIn(text, problems[0])

    def test_clean_bundle_passes(self):
        self.assertEqual(self.problems(), [])

    def test_added_hero_and_large_rate_moves_pass(self):
        def change(new):
            new["heroes"][1]["winRate"] = 0.43
            new["heroes"].append(hero(3, "Dori"))
            new["model"]["heroIds"].append(3)
            new["model"]["lenses"]["pro"]["heroWeights"].append(0.0)
            new["builds"]["3"] = {"gold": {}}

        self.assertEqual(self.problems(change, snapshot((1, 2, 3))), [])

    def test_lost_pair_data(self):
        from pipeline.check_bundle import check_bundle

        def with_pairs():
            result = bundle()
            result["model"]["allyMatrix"] = [[0.0, 0.01], [0.01, 0.0]]
            result["model"]["counterMatrix"] = [[0.0, 0.02], [-0.02, 0.0]]
            return result

        self.assertEqual(check_bundle(with_pairs(), with_pairs(), snapshot()), [])
        for key, label in (("allyMatrix", "Teammate"), ("counterMatrix", "Counter")):
            new = with_pairs()
            new["model"][key] = [[0.0, 0.0], [0.0, 0.0]]
            problems = check_bundle(new, with_pairs(), snapshot())
            self.assertEqual(len(problems), 1, problems)
            self.assertIn(f"{label} data", problems[0])
            self.assertIn("2 heroes", problems[0])

    def test_missing_heroes(self):
        def drop_sun(new):
            new["heroes"].pop()
            new["model"]["heroIds"].pop()

        self.assertProblem("Sun", drop_sun, snapshot((1,)))
        self.assertProblem("Hero 3", snap=snapshot((1, 2, 3)))

        def drop_from_model(new):
            new["model"]["heroIds"].pop()

        self.assertProblem("Sun", drop_from_model)

    def test_hero_without_lane_or_win_rate(self):
        self.assertProblem("no lane", lambda new: new["heroes"][0].update(lanes=[]))
        # A hero missing from the rate table is parsed as a 0% win rate.
        self.assertProblem("no win rate", lambda new: new["heroes"][0].update(winRate=0.0))

    def test_lost_details(self):
        self.assertProblem("builds", lambda new: new["builds"].update({"1": {}}))
        self.assertProblem("combos", lambda new: new["heroes"][0].pop("combos"))
        self.assertProblem("item data", lambda new: new["heroes"][0].update(itemAffinity={"builds": 0}))

    def test_field_that_collapses_across_heroes(self):
        from pipeline.check_bundle import check_bundle

        def big(hard_cc_heroes):
            body = bundle()
            body["heroes"] = [
                {**hero(i, f"H{i}"), "traits": {"hardCcSkills": 2 if i <= hard_cc_heroes else 0}}
                for i in range(1, 101)
            ]
            ids = [h["id"] for h in body["heroes"]]
            body["model"]["heroIds"] = ids
            body["model"]["lenses"]["pro"]["heroWeights"] = [0.0] * len(ids)
            body["builds"] = {str(i): {"gold": {"items": []}} for i in ids}
            return body

        self.assertEqual(check_bundle(big(60), big(70), snapshot()), [])
        problems = check_bundle(big(0), big(70), snapshot())
        self.assertEqual(problems, ["traits.hardCcSkills is filled for 0 heroes, down from 70"])

    def test_shrinking_item_evidence(self):
        self.assertProblem("510 to 509", lambda new: new["meta"]["itemData"].update(proGames=509))

    def test_changed_pro_lens(self):
        self.assertProblem("Pro", lambda new: new["model"]["lenses"]["pro"]["heroWeights"].__setitem__(0, 0.11))
        self.assertProblem("Pro", lambda new: new["model"]["lenses"]["pro"].update(temperature=0.2))

    def test_snapshot_date_allows_one_day(self):
        self.assertEqual(self.problems(snap=snapshot(day="2026-12-29")), [])
        self.assertProblem("2026-12-30", snap=snapshot(day="2026-12-30"))

    def test_every_problem_is_listed(self):
        def change(new):
            new["heroes"][0].update(lanes=[], winRate=0.0)
            new["meta"]["itemData"]["proGames"] = 1

        self.assertEqual(len(self.problems(change)), 3)


class CheckBundleCliTests(unittest.TestCase):
    def test_exit_codes(self):
        from pipeline import check_bundle as module

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            broken = copy.deepcopy(bundle())
            broken["heroes"][0]["lanes"] = []
            for name, body in (("old", bundle()), ("good", bundle()), ("bad", broken)):
                (root / f"{name}.json").write_text(json.dumps(body), encoding="utf-8")
            weekly = root / "weekly"
            weekly.mkdir()
            (weekly / "2026-12-21.json").write_text(json.dumps(snapshot((1, 2, 99), "2026-12-21")), encoding="utf-8")
            (weekly / "2026-12-28.json").write_text(json.dumps(snapshot()), encoding="utf-8")

            def run(name):
                out = io.StringIO()
                args = ["--baseline", str(root / "old.json"), "--bundle", str(root / f"{name}.json"), "--weekly", str(weekly)]
                with contextlib.redirect_stdout(out):
                    return module.main(args), out.getvalue()

            self.assertEqual(run("good")[0], 0)
            code, output = run("bad")
            self.assertEqual(code, 1)
            self.assertIn("Miya has no lane", output)


if __name__ == "__main__":
    unittest.main()
