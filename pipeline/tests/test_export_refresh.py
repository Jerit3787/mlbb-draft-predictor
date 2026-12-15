import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pipeline import config
from pipeline.tests.fixtures import api_records


def make_processed(processed: Path):
    processed.mkdir(parents=True, exist_ok=True)
    heroes = [
        {
            "id": 1,
            "name": "Miya",
            "roles": ["marksman"],
            "lanes": ["gold"],
            "laneWinRates": {"gold": 0.51},
            "portrait": "",
            "winRate": 0.5,
            "pickRate": 0.03,
            "banRate": 0.05,
        },
        {
            "id": 2,
            "name": "Estes",
            "roles": ["support", "mage"],
            "lanes": ["roam", "mid"],
            "laneWinRates": {"roam": 0.53},
            "portrait": "",
            "winRate": 0.52,
            "pickRate": 0.02,
            "banRate": 0.01,
        },
    ]
    summary = {
        "builtAt": "2026-12-15T04:05:06Z",
        "snapshotDate": "2026-12-14",
        "dataFetchedOldest": "2026-12-14T20:00:00Z",
        "dataFetchedLatest": "2026-12-15T04:00:00Z",
        "heroCount": 2,
        "proGameCount": 3,
        "proSeriesCount": 2,
        "leagues": {"id": 2, "my": 0, "ph": 1},
        "winnerSources": {"team_flag": 2, "series_inference": 1},
        "skippedGames": 0,
        "unresolvedHeroes": [],
    }
    model = {
        "heroIds": [1, 2],
        "heroPrior": [0.0, 0.01],
        "heroWeights": [0.1, -0.1],
        "allyMatrix": [[0.0, 0.01], [0.01, 0.0]],
        "counterMatrix": [[0.0, 0.02], [-0.02, 0.0]],
        "otherNames": list(config.OTHER_FEATURES),
        "otherScales": [1.0] * 9,
        "otherWeights": [0.0] * 9,
        "temperature": 1.2,
        "training": {"nGames": 3, "nSeries": 2, "seed": 17, "folds": 2, "gamma": 1.0, "l2Hero": 3.0, "l2Other": 10.0},
    }
    metrics = {
        "nGames": 3,
        "nSeries": 2,
        "cv": {"logLoss": 0.6, "brier": 0.2, "accuracy": 0.66, "n": 3},
        "baselines": {
            "constant50": {"logLoss": 0.693, "brier": 0.25, "accuracy": 0.5, "n": 3},
            "metaOnly": {"logLoss": 0.65, "brier": 0.23, "accuracy": 0.6, "n": 3},
            "heroOnly": {"logLoss": 0.64, "brier": 0.22, "accuracy": 0.6, "n": 3},
        },
        "chronological": {"nTrain": 2, "nTest": 1, "logLoss": 0.5, "brier": 0.2, "accuracy": 1.0},
        "calibration": [],
        "selected": {"gamma": 1.0, "l2Hero": 3.0, "l2Other": 10.0},
        "temperature": 1.2,
        "heroCoverage": {"heroesWithAnyPick": 2, "totalHeroes": 2},
    }
    builds = {"1": {"gold": {"items": [], "emblem": {"name": "Marksman", "attrs": "", "icon": ""}, "spell": {"id": "1", "name": "Inspire", "icon": ""}, "runes": [], "pickRate": 0.1, "winRate": 0.55}}}
    for name, payload in (
        ("heroes.json", heroes),
        ("dataset_summary.json", summary),
        ("model.json", model),
        ("model_metrics.json", metrics),
        ("builds.json", builds),
    ):
        (processed / name).write_text(json.dumps(payload), encoding="utf-8")
    return {"heroes": heroes, "summary": summary, "model": model, "metrics": metrics, "builds": builds}


def match(match_id, team1, team2, score1, score2, winner, status="finished"):
    return {
        "match_id": match_id,
        "start_at": "2026-08-21T09:00:00+00:00",
        "team1": {"name": team1},
        "team2": {"name": team2},
        "score1": score1,
        "score2": score2,
        "best_of": 3,
        "status": status,
        "winner": winner,
    }


def schedule(*matches):
    return {"weeks": [{"week": 1, "days": [{"matches": list(matches)}]}]}


def empty_playoffs():
    return {"days": []}


def positions(records):
    return api_records(records)


def position_record(hero_id, name, lanes, roles=("Marksman",)):
    return {
        "data": {
            "hero_id": hero_id,
            "hero": {
                "data": {
                    "name": name,
                    "sortid": [{"data": {"sort_title": role}} for role in roles],
                    "roadsort": [{"data": {"road_sort_title": lane}} for lane in lanes],
                }
            },
        }
    }


class ExportBundleTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.processed = self.root / "processed"
        self.addCleanup(self._tmp.cleanup)
        self.fixture = make_processed(self.processed)

    def test_build_bundle_schema(self):
        from pipeline.export_app import build_bundle

        bundle = build_bundle(self.processed)
        self.assertEqual(set(bundle), {"meta", "lanes", "laneLabels", "roles", "heroes", "model", "builds"})
        meta = bundle["meta"]
        self.assertEqual(
            set(meta),
            {
                "generatedAt",
                "snapshotDate",
                "dataFetchedAt",
                "source",
                "attribution",
                "rank",
                "heroCount",
                "proGameCount",
                "proSeriesCount",
                "leagues",
                "winnerSources",
            },
        )
        self.assertEqual(meta["generatedAt"], "2026-12-15T04:05:06Z")
        self.assertEqual(meta["snapshotDate"], "2026-12-14")
        self.assertEqual(
            meta["dataFetchedAt"],
            {"oldest": "2026-12-14T20:00:00Z", "latest": "2026-12-15T04:00:00Z"},
        )
        self.assertEqual(meta["attribution"], config.ATTRIBUTION)
        self.assertEqual(meta["source"], config.SOURCE_NAME)
        self.assertEqual(meta["rank"], "mythic")
        self.assertEqual(meta["heroCount"], 2)
        self.assertEqual(meta["proGameCount"], 3)
        self.assertEqual(meta["proSeriesCount"], 2)
        self.assertEqual(meta["leagues"], {"id": 2, "my": 0, "ph": 1})
        self.assertEqual(meta["winnerSources"], {"team_flag": 2, "series_inference": 1})
        self.assertEqual(bundle["lanes"], list(config.LANES))
        self.assertEqual(bundle["laneLabels"], dict(config.LANE_LABELS))
        self.assertEqual(bundle["roles"], list(config.ROLES))
        self.assertEqual(bundle["heroes"], self.fixture["heroes"])
        self.assertEqual(bundle["builds"], self.fixture["builds"])
        model = bundle["model"]
        self.assertEqual(model["otherNames"], list(config.OTHER_FEATURES))
        self.assertEqual(model["metrics"], self.fixture["metrics"])
        for key, value in self.fixture["model"].items():
            self.assertEqual(model[key], value)

    def test_export_bundle_atomic_success_and_failure(self):
        from pipeline.export_app import build_bundle, export_bundle

        bundle = build_bundle(self.processed)
        target = self.root / "web" / "data"
        target.mkdir(parents=True)
        (target / "sentinel.txt").write_text("old", encoding="utf-8")

        # A serialisation failure leaves the old bundle untouched and no temp dirs behind.
        bad_bundle = dict(bundle, meta={"generatedAt": object()})
        with self.assertRaises((TypeError, ValueError)):
            export_bundle(bad_bundle, target)
        self.assertEqual((target / "sentinel.txt").read_text(encoding="utf-8"), "old")
        self.assertEqual([p.name for p in target.parent.iterdir()], ["data"])

        # Successful export replaces the old bundle completely.
        result = export_bundle(bundle, target)
        self.assertEqual(result, target)
        self.assertFalse((target / "sentinel.txt").exists())
        self.assertEqual([p.name for p in target.parent.iterdir()], ["data"])
        written = json.loads((target / "draft-data.json").read_text(encoding="utf-8"))
        self.assertEqual(written["meta"]["heroCount"], 2)

        # An os.replace failure during the swap restores the previous target and cleans staging.
        (target / "sentinel.txt").write_text("old-again", encoding="utf-8")
        real_replace = __import__("os").replace
        calls = {"count": 0}

        def flaky_replace(src, dst):
            calls["count"] += 1
            if calls["count"] == 2:
                raise OSError("swap failed")
            return real_replace(src, dst)

        with mock.patch("pipeline.export_app.os.replace", side_effect=flaky_replace):
            with self.assertRaises(OSError):
                export_bundle(bundle, target)
        self.assertTrue((target / "sentinel.txt").exists())
        self.assertEqual((target / "sentinel.txt").read_text(encoding="utf-8"), "old-again")
        self.assertEqual(sorted(p.name for p in target.parent.iterdir()), ["data"])


class FakeClient:
    def __init__(self, bodies):
        self.bodies = bodies
        self.calls = []

    def get_json(self, path, params=None, *, cache_name, force=False):
        self.calls.append({"path": path, "params": params, "cache_name": cache_name, "force": force})
        if cache_name not in self.bodies:
            raise AssertionError(f"unexpected cache_name {cache_name} for {path}")
        return self.bodies[cache_name]


def fetch_bodies():
    return {
        "heroes": api_records([]),
        "positions": positions(
            [
                position_record(1, "Miya", ["Gold", "Exp"]),
                position_record(2, "Estes", []),
            ]
        ),
        "rank_mythic": api_records([]),
        "equipment": api_records([]),
        "spells": api_records([]),
        "emblems": api_records([]),
        "hero_001_teammates": api_records([]),
        "hero_001_counters": api_records([]),
        "hero_001_gold_timeline": api_records([]),
        "hero_001_gold_builds": api_records([]),
        "hero_001_exp_timeline": api_records([]),
        "hero_001_exp_builds": api_records([]),
        "hero_002_teammates": api_records([]),
        "hero_002_counters": api_records([]),
        "hero_002_lane": api_records(
            [
                {
                    "data": {
                        "hero_id": 2,
                        "hero": {"data": {"roadsort": [{"data": {"road_sort_title": "Mid"}}]}},
                    }
                }
            ]
        ),
        "hero_002_mid_timeline": api_records([]),
        "hero_002_mid_builds": api_records([]),
        "esports_id_schedule": schedule(
            match("1", "AAA", "BBB", 2, 0, "team1"),
            match("upcoming", "CCC", "DDD", 0, 0, None, status="upcoming"),
            match(None, "PRO", "GXL", 2, 0, "team1"),
        ),
        "esports_id_playoffs": schedule(match("1", "AAA", "BBB", 2, 0, "team1")),
        "esports_id_match_1": {"games": []},
        "esports_ph_schedule": schedule(match("ph-1", "RORA", "ONIC", 0, 2, "team2")),
        "esports_ph_playoffs": empty_playoffs(),
        "esports_ph_match_ph_1": {"games": []},
        "esports_my_schedule": schedule(match("278", "AC", "BTRM", 1, 2, "team2")),
        "esports_my_playoffs": empty_playoffs(),
        "esports_my_match_278": {"games": []},
    }


class FetchAllTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_fetch_all_endpoint_plan(self):
        from pipeline.refresh import fetch_all

        client = FakeClient(fetch_bodies())
        summary = fetch_all(self.raw_dir, client=client)
        calls = client.calls
        by_name = {c["cache_name"]: c for c in calls}

        # Globals and exact params.
        self.assertEqual(by_name["heroes"]["path"], "/heroes")
        self.assertEqual(by_name["heroes"]["params"], {"size": 300, "order": "asc"})
        self.assertEqual(by_name["positions"]["path"], "/heroes/positions")
        self.assertEqual(
            by_name["rank_mythic"],
            {
                "path": "/heroes/rank",
                "params": {"days": 7, "rank": "mythic", "sort_field": "win_rate", "sort_order": "desc", "size": 300},
                "cache_name": "rank_mythic",
                "force": False,
            },
        )
        self.assertEqual(by_name["equipment"]["path"], "/academy/equipment")
        self.assertEqual(by_name["spells"]["path"], "/academy/spells")
        self.assertEqual(by_name["emblems"]["path"], "/academy/emblems")

        # Hero 1 has two lanes: teammates, counters, timeline+build for each lane.
        for name in ("hero_001_teammates", "hero_001_counters"):
            self.assertEqual(by_name[name]["params"], {"rank": "mythic", "size": 300})
            self.assertEqual(by_name[name]["path"], "/academy/heroes/1/" + ("teammates" if "teammates" in name else "counters"))
        for lane in ("gold", "exp"):
            timeline = by_name[f"hero_001_{lane}_timeline"]
            self.assertEqual(timeline["path"], "/academy/heroes/1/win-rate/timeline")
            self.assertEqual(timeline["params"], {"lane": lane, "rank": "mythic", "size": 1})
            builds = by_name[f"hero_001_{lane}_builds"]
            self.assertEqual(builds["path"], "/academy/heroes/1/builds")
            self.assertEqual(builds["params"], {"lane": lane, "rank": "mythic", "size": 3})

        # Hero 2 had no lanes in positions, so its lane endpoint is fetched first, then mid calls.
        self.assertEqual(by_name["hero_002_lane"]["path"], "/academy/heroes/2/lane")
        self.assertEqual(by_name["hero_002_lane"]["params"], {"size": 1})
        self.assertIn("hero_002_mid_timeline", by_name)
        self.assertIn("hero_002_mid_builds", by_name)
        self.assertNotIn("hero_002_gold_timeline", by_name)

        # Pro calls: three leagues, details deduped, upcoming/null matches skipped, KH omitted.
        for league in ("id", "ph", "my"):
            self.assertEqual(by_name[f"esports_{league}_schedule"]["path"], f"/esports/{league}/schedule")
            self.assertEqual(by_name[f"esports_{league}_playoffs"]["path"], f"/esports/{league}/playoffs")
        self.assertEqual(by_name["esports_id_match_1"]["path"], "/esports/id/matches/1")
        self.assertEqual(by_name["esports_ph_match_ph_1"]["path"], "/esports/ph/matches/ph-1")
        self.assertEqual(by_name["esports_my_match_278"]["path"], "/esports/my/matches/278")
        self.assertFalse(any("kh" in c["path"] or "kh" in c["cache_name"] for c in calls))
        self.assertEqual(sum(1 for c in calls if c["cache_name"].startswith("esports_") and "_match_" in c["cache_name"]), 3)

        self.assertEqual(set(summary), {"requests", "cached", "fetched", "gamesPlanned"})
        self.assertEqual(summary["requests"], len(calls))
        self.assertEqual(summary["cached"], 0)
        self.assertEqual(summary["fetched"], len(calls))
        self.assertEqual(summary["gamesPlanned"], 3)

    def test_fetch_all_counts_cached_items_and_honours_force(self):
        from pipeline.fetch import write_raw
        from pipeline.refresh import fetch_all

        write_raw(
            self.raw_dir,
            "heroes",
            path="/heroes",
            body=api_records([]),
            fetched_at="2026-12-15T00:00:00Z",
        )
        client = FakeClient(fetch_bodies())
        summary = fetch_all(self.raw_dir, client=client)
        self.assertEqual(summary["cached"], 1)
        self.assertEqual(summary["fetched"], summary["requests"] - 1)
        self.assertTrue(all(c["force"] is False for c in client.calls))

        client2 = FakeClient(fetch_bodies())
        summary2 = fetch_all(self.raw_dir, client=client2, force=True)
        self.assertEqual(summary2["cached"], 0)
        self.assertEqual(summary2["fetched"], summary2["requests"])
        self.assertTrue(all(c["force"] is True for c in client2.calls))


class RunRefreshTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.processed = self.root / "processed"
        self.addCleanup(self._tmp.cleanup)
        make_processed(self.processed)

    def _run(self, **kwargs):
        from pipeline import refresh

        with mock.patch.object(refresh.config, "DATA_PROCESSED", self.processed):
            with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
                code = refresh.run_refresh(**kwargs)
        return code, out.getvalue(), err.getvalue()

    def test_run_refresh_calls_stages_in_order_and_exports_once(self):
        calls = []
        exported = []

        def fetch_fn():
            calls.append("fetch")
            return {"requests": 1, "cached": 0, "fetched": 1, "gamesPlanned": 1}

        def build_fn():
            calls.append("build")
            return {"heroCount": 2, "proGameCount": 3}

        def train_fn():
            calls.append("train")
            return {"cv": {"logLoss": 0.6, "brier": 0.2, "accuracy": 0.66, "n": 3}}

        def export_fn(bundle):
            calls.append("export")
            exported.append(bundle)
            return self.processed

        code, out, err = self._run(
            fetch_fn=fetch_fn, build_fn=build_fn, train_fn=train_fn, export_fn=export_fn
        )
        self.assertEqual(code, 0, err)
        self.assertEqual(calls, ["fetch", "build", "train", "export"])
        self.assertEqual(len(exported), 1)
        self.assertEqual(exported[0]["meta"]["heroCount"], 2)
        self.assertEqual(exported[0]["model"]["metrics"]["cv"]["logLoss"], 0.6)
        self.assertIn("Trained", out)
        self.assertIn("Exported", out)

    def test_run_refresh_skips_fetch_and_train_flags(self):
        calls = []
        exported = []

        def fetch_fn():
            calls.append("fetch")
            return {}

        def build_fn():
            calls.append("build")
            return {"heroCount": 2}

        def train_fn():
            calls.append("train")
            return {}

        def export_fn(bundle):
            calls.append("export")
            exported.append(bundle)

        code, _, _ = self._run(
            skip_fetch=True,
            fetch_fn=fetch_fn,
            build_fn=build_fn,
            train_fn=train_fn,
            export_fn=export_fn,
        )
        self.assertEqual(code, 0)
        self.assertEqual(calls, ["build", "train", "export"])

        calls.clear()
        exported.clear()
        code, _, _ = self._run(
            skip_train=True,
            fetch_fn=fetch_fn,
            build_fn=build_fn,
            train_fn=train_fn,
            export_fn=export_fn,
        )
        self.assertEqual(code, 0)
        self.assertEqual(calls, ["fetch", "build", "export"])
        self.assertEqual(len(exported), 1)

    def test_run_refresh_failure_leaves_previous_bundle_and_stale_flag(self):
        calls = []
        exported = []

        def fetch_fn():
            calls.append("fetch")
            return {}

        def build_fn():
            calls.append("build")
            return {"heroCount": 2}

        def train_fn():
            calls.append("train")
            raise RuntimeError("training exploded")

        def export_fn(bundle):
            calls.append("export")
            exported.append(bundle)

        code, out, err = self._run(
            fetch_fn=fetch_fn, build_fn=build_fn, train_fn=train_fn, export_fn=export_fn
        )
        self.assertEqual(code, 1)
        self.assertEqual(calls, ["fetch", "build", "train"])
        self.assertEqual(exported, [])
        self.assertIn("training exploded", err)

        calls.clear()
        code, out, err = self._run(
            allow_stale=True,
            fetch_fn=fetch_fn,
            build_fn=build_fn,
            train_fn=train_fn,
            export_fn=export_fn,
        )
        self.assertEqual(code, 0)
        self.assertEqual(exported, [])
        self.assertIn("training exploded", err)
        self.assertIn("previous bundle", err.lower())


if __name__ == "__main__":
    unittest.main()
