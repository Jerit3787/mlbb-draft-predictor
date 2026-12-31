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
            "traits": {
                "ccSkills": 1,
                "hardCcSkills": 1,
                "softCcSkills": 0,
                "hardCcTypes": ["stun"],
                "ccSkillDetails": [],
                "speciality": ["Finisher"],
            },
            "laneCurves": {
                "gold": [
                    {"min": 10, "max": 12, "winRate": 0.45},
                    {"min": 20, "max": None, "winRate": 0.54},
                ]
            },
            "pro": {
                "picks": 2,
                "wins": 1,
                "winRate": 0.5,
                "pickRate": 0.66,
                "bans": 1,
                "banRate": 0.33,
                "presence": 0.99,
            },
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
            "traits": {
                "ccSkills": 0,
                "hardCcSkills": 0,
                "softCcSkills": 0,
                "hardCcTypes": [],
                "ccSkillDetails": [],
                "speciality": [],
            },
            "laneCurves": {},
            "pro": {
                "picks": 0,
                "wins": 0,
                "winRate": None,
                "pickRate": 0.0,
                "bans": 3,
                "banRate": 1.0,
                "presence": 1.0,
            },
        },
    ]
    pro_data = {
        "source": "Liquipedia Mobile Legends",
        "mirrorUrl": config.LIQUIPEDIA_CSV_URL,
        "license": "CC BY-SA 3.0",
        "attribution": config.PRO_DATA_ATTRIBUTION,
        "seasons": {"16": 2, "17": 1},
        "leagues": {"Philippines": 2, "Indonesia": 1},
        "games": 3,
        "series": 2,
        "skippedRows": 1,
        "skippedReasons": {"pick_and_ban": 1},
        "unresolvedBanNames": ["val"],
        "unresolvedPicks": [],
        "dateRange": {"oldest": "2025-08-22", "latest": "2026-09-06"},
        "blueWinRate": 0.66666667,
        "csvSha256": "a" * 64,
        "csvRetrievedAt": "2026-12-15",
    }
    summary = {
        "builtAt": "2026-12-15T04:05:06Z",
        "snapshotDate": "2026-12-14",
        "dataFetchedOldest": "2026-12-14T20:00:00Z",
        "dataFetchedLatest": "2026-12-15T04:00:00Z",
        "heroCount": 2,
        "proGameCount": 3,
        "proSeriesCount": 2,
        "proData": pro_data,
        "skippedGames": 1,
        "unresolvedHeroes": [],
    }
    model = {
        "heroIds": [1, 2],
        "heroPrior": [0.0, 0.01],
        "heroWeights": [0.1, -0.1],
        "allyMatrix": [[0.0, 0.01], [0.01, 0.0]],
        "counterMatrix": [[0.0, 0.02], [-0.02, 0.0]],
        "otherNames": list(config.OTHER_FEATURES),
        "otherScales": [1.0] * len(config.OTHER_FEATURES),
        "otherWeights": [0.0] * len(config.OTHER_FEATURES),
        "temperature": 1.2,
        "training": {"nGames": 3, "nSeries": 2, "seed": 17, "folds": 2, "gamma": 1.0, "l2Hero": 3.0, "l2Other": 10.0, "dataSource": "liquipedia-mpl-s16-s18", "modelKind": "full"},
    }
    metrics = {
        "nGames": 3,
        "nSeries": 2,
        "modelKind": "full",
        "cv": {"logLoss": 0.6, "brier": 0.2, "accuracy": 0.66, "n": 3},
        "variants": {
            "full": {"logLoss": 0.6, "brier": 0.2, "accuracy": 0.66, "n": 3},
            "tunedHeroOnly": {"logLoss": 0.61, "brier": 0.21, "accuracy": 0.66, "n": 3},
        },
        "baselines": {
            "constant50": {"logLoss": 0.693, "brier": 0.25, "accuracy": 0.5, "n": 3},
            "metaOnly": {"logLoss": 0.65, "brier": 0.23, "accuracy": 0.6, "n": 3},
            "heroOnly": {"logLoss": 0.64, "brier": 0.22, "accuracy": 0.6, "n": 3},
        },
        "chronological": {"nTrain": 2, "nTest": 1, "logLoss": 0.5, "brier": 0.2, "accuracy": 1.0},
        "calibration": [],
        "selected": {"kind": "full", "gamma": 1.0, "l2Hero": 3.0, "l2Other": 10.0},
        "temperature": 1.2,
        "heroCoverage": {"heroesWithAnyPick": 2, "totalHeroes": 2},
        "blueWinRate": 0.66666667,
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

    def test_build_bundle_passes_through_optional_pro_intel_and_strips_supplement_files(self):
        from pipeline.export_app import build_bundle

        bundle_without = build_bundle(self.processed)
        self.assertNotIn("proIntel", bundle_without["meta"])

        pro_intel = {
            "matchups": {"games": 100, "minDate": "2025-01-01", "minGames": 20, "shrinkK": 25.0},
            "laneSplits": {
                "source": "MPL Indonesia S18 (id-mpl.com via MPLAnalisis)",
                "license": "CC BY 4.0",
                "games": 215,
                "heroesCovered": 64,
            },
        }
        summary = {
            **self.fixture["summary"],
            "proData": {
                **self.fixture["summary"]["proData"],
                "supplement": {
                    "games": 10,
                    "files": [{"tier": "S", "file": "s.csv", "csvSha256": "f" * 64}],
                },
            },
            "proIntel": pro_intel,
        }
        (self.processed / "dataset_summary.json").write_text(json.dumps(summary), encoding="utf-8")
        bundle_with = build_bundle(self.processed)
        self.assertEqual(bundle_with["meta"]["proIntel"], pro_intel)
        self.assertEqual(bundle_with["meta"]["proData"]["supplement"], {"games": 10})

    def test_build_bundle_passes_through_optional_build_catalog(self):
        from pipeline.export_app import build_bundle

        bundle_without = build_bundle(self.processed)
        self.assertNotIn("buildCatalog", bundle_without)

        catalog = {
            "items": {"3006": {"name": "Warrior Boots", "icon": "warrior.png"}},
            "spells": {"20030": {"name": "Inspire", "icon": "inspire.png"}},
            "emblems": {"Marksman": {"attrs": "+15% AS", "icon": "mm.png"}},
            "runes": {"1211": "Fatal"},
        }
        (self.processed / "build_catalog.json").write_text(json.dumps(catalog), encoding="utf-8")
        bundle_with = build_bundle(self.processed)
        self.assertEqual(bundle_with["buildCatalog"], catalog)

    def test_build_bundle_schema(self):
        from pipeline.export_app import build_bundle

        bundle = build_bundle(self.processed)
        self.assertEqual(
            set(bundle),
            {"meta", "lanes", "laneLabels", "roles", "heroes", "model", "builds", "items", "counterEvidence"},
        )
        # Processed dirs from before Phase 3 have no item files: empty, not a failure.
        self.assertEqual(bundle["items"], {})
        self.assertEqual(bundle["counterEvidence"], {})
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
                "proData",
                "itemData",
            },
        )
        self.assertEqual(meta["itemData"], {})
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
        self.assertEqual(meta["proData"], self.fixture["summary"]["proData"])
        self.assertEqual(meta["proData"]["attribution"], config.PRO_DATA_ATTRIBUTION)
        self.assertEqual(meta["proData"]["license"], "CC BY-SA 3.0")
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

    def test_build_bundle_forwards_the_time_moonton_updated_the_rates(self):
        from pipeline.export_app import build_bundle

        self.assertNotIn("ratesUpdatedAt", build_bundle(self.processed)["meta"])
        path = self.processed / "dataset_summary.json"
        summary = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(json.dumps({**summary, "ratesUpdatedAt": "2026-12-29T21:41:07Z"}), encoding="utf-8")
        self.assertEqual(build_bundle(self.processed)["meta"]["ratesUpdatedAt"], "2026-12-29T21:41:07Z")

    def test_build_bundle_forwards_optional_rank_meta(self):
        from pipeline.export_app import build_bundle

        summary_path = self.processed / "dataset_summary.json"
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        summary["rankMeta"] = {
            "tiers": ["epic", "legend", "mythic", "honor", "glory"],
            "defaultTier": "mythic",
            "latestVersion": "2.1.18",
            "snapshotDate": "2026-12-15",
            "momentumBasis": {"mode": "window", "currentDate": "2026-12-15", "previousDate": None, "label": "7d vs 30d"},
        }
        summary_path.write_text(json.dumps(summary), encoding="utf-8")
        bundle = build_bundle(self.processed)
        self.assertEqual(bundle["meta"]["rankMeta"]["latestVersion"], "2.1.18")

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


def full_hero_record(hero_id, name, lanes=("Gold", "Exp")):
    return {
        "data": {
            "hero_id": hero_id,
            "hero": {
                "data": {
                    "name": name,
                    "head": f"https://img/{hero_id}.png",
                    "sortid": [{"data": {"sort_title": "Marksman"}}],
                    "roadsort": [{"data": {"road_sort_title": lane}} for lane in lanes],
                    "heroskilllist": [{"skilllistid": 1, "skilllist": []}],
                }
            },
        }
    }


class FakeMoontonClient:
    def __init__(self, bodies, raw_dir=None):
        self.bodies = bodies
        self.raw_dir = raw_dir
        self.calls = []

    def _store(self, cache_name, body, path="/test"):
        if self.raw_dir is not None:
            from pipeline.fetch import write_raw

            write_raw(Path(self.raw_dir), cache_name, path=path, body=body, fetched_at="2026-12-15T00:00:00Z")
        return body

    def get_json(self, path, params=None, *, cache_name, force=False):
        self.calls.append({"method": "get_json", "path": path, "params": params, "cache_name": cache_name, "force": force})
        if cache_name not in self.bodies:
            raise AssertionError(f"unexpected cache_name {cache_name} for {path}")
        return self._store(cache_name, self.bodies[cache_name], path=path)

    def post_source(self, source, endpoint, payload, *, cache_name, force=False):
        self.calls.append(
            {
                "method": "post_source",
                "source": source,
                "endpoint": endpoint,
                "payload": payload,
                "cache_name": cache_name,
                "force": force,
            }
        )
        if cache_name not in self.bodies:
            raise AssertionError(f"unexpected cache_name {cache_name} for {source}/{endpoint}")
        return self._store(cache_name, self.bodies[cache_name], path=f"/gms/source/{source}/{endpoint}")

    def collect(self, source, endpoint, payload, **kwargs):
        self.calls.append({"method": "collect", "source": source, "endpoint": endpoint, "payload": payload})
        key = f"collect:{source}:{endpoint}"
        if key not in self.bodies:
            raise AssertionError(f"unexpected collect {source}/{endpoint}")
        return self.bodies[key]


def fetch_bodies():
    return {
        "heroes": api_records([
            full_hero_record(1, "Miya", ["Gold", "Exp"]),
            full_hero_record(2, "Estes", []),
        ]),
        "rank_mythic": api_records([]),
        "equipment": api_records([]),
        "spells": api_records([]),
        "emblems": api_records([]),
        "hero_002_lane": api_records([
            {
                "data": {
                    "hero_id": 2,
                    "hero": {"data": {"roadsort": [{"data": {"road_sort_title": "Mid"}}]}},
                }
            }
        ]),
        "collect:2713644:2777391": [
            {"data": {"main_heroid": 1, "camp_type": "1", "kind": "t1"}},
            {"data": {"main_heroid": 1, "camp_type": 0, "kind": "c1"}},
            {"data": {"main_heroid": 2, "camp_type": "1", "kind": "t2"}},
            {"data": {"main_heroid": 2, "camp_type": 0, "kind": "c2"}},
        ],
        "collect:2713644:2777027": [
            {"data": {"heroid": 1, "real_road": 5, "kind": "tl1g"}},
            {"data": {"heroid": 1, "real_road": 1, "kind": "tl1e"}},
            {"data": {"heroid": 2, "real_road": 2, "kind": "tl2m"}},
        ],
        "collect:2713644:2776688": [
            {"data": {"heroid": 1, "real_road": 5, "kind": "b1g"}},
            {"data": {"heroid": 1, "real_road": 1, "kind": "b1e"}},
            {"data": {"heroid": 2, "real_road": 2, "kind": "b2m"}},
        ],
    }


class NoNetworkMoontonClient:
    def __getattr__(self, name):
        raise AssertionError(f"network used: {name}")


class FetchAllTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_fetch_all_endpoint_plan(self):
        from pipeline.fetch import load_raw
        from pipeline.refresh import fetch_all

        client = FakeMoontonClient(fetch_bodies(), self.raw_dir)
        summary = fetch_all(self.raw_dir, client=client)
        calls = client.calls

        post_calls = [c for c in calls if c["method"] == "post_source"]
        self.assertEqual(len(post_calls), 1)
        self.assertEqual(post_calls[0]["source"], "2669606")
        self.assertEqual(post_calls[0]["endpoint"], "2756564")
        self.assertEqual(post_calls[0]["cache_name"], "heroes")
        self.assertEqual(post_calls[0]["payload"]["filters"], [])
        self.assertNotIn("fields", post_calls[0]["payload"])

        by_name = {c["cache_name"]: c for c in calls if c["method"] == "get_json"}
        self.assertEqual(
            by_name["rank_mythic"]["params"],
            {"days": 7, "rank": "mythic", "sort_field": "win_rate", "sort_order": "desc", "size": 300},
        )
        for name, path in (
            ("rank_mythic", "/heroes/rank"),
            ("equipment", "/academy/equipment"),
            ("spells", "/academy/spells"),
            ("emblems", "/academy/emblems"),
            ("hero_002_lane", "/academy/heroes/2/lane"),
        ):
            self.assertEqual(by_name[name]["path"], path)
        self.assertEqual(by_name["hero_002_lane"]["params"], {"size": 1})
        self.assertNotIn("hero_001_detail", by_name)
        self.assertFalse(any(c["path"].startswith("/heroes/1") for c in by_name.values()))

        collects = {c["endpoint"]: c for c in calls if c["method"] == "collect"}
        self.assertEqual(set(collects), {"2777391", "2777027", "2776688"})
        for endpoint, call in collects.items():
            self.assertEqual(call["source"], "2713644")
            self.assertEqual(call["payload"]["filters"], [{"field": "big_rank", "operator": "eq", "value": "7"}])

        self.assertEqual(load_raw(self.raw_dir, "hero_001_detail")["data"]["records"][0]["data"]["hero_id"], 1)
        self.assertEqual(load_raw(self.raw_dir, "hero_002_detail")["data"]["records"][0]["data"]["hero_id"], 2)
        self.assertEqual(len(load_raw(self.raw_dir, "positions")["data"]["records"]), 2)
        self.assertEqual(load_raw(self.raw_dir, "hero_001_teammates")["data"]["records"][0]["data"]["kind"], "t1")
        self.assertEqual(load_raw(self.raw_dir, "hero_001_counters")["data"]["records"][0]["data"]["kind"], "c1")
        self.assertEqual(load_raw(self.raw_dir, "hero_002_teammates")["data"]["records"][0]["data"]["kind"], "t2")
        self.assertEqual(load_raw(self.raw_dir, "hero_001_gold_timeline")["data"]["records"][0]["data"]["kind"], "tl1g")
        self.assertEqual(load_raw(self.raw_dir, "hero_001_exp_builds")["data"]["records"][0]["data"]["kind"], "b1e")
        self.assertEqual(load_raw(self.raw_dir, "hero_002_mid_timeline")["data"]["records"][0]["data"]["kind"], "tl2m")
        self.assertFalse(any(c["path"].startswith("/esports") for c in calls if c["method"] == "get_json"))
        self.assertFalse((self.raw_dir / "hero_002_gold_timeline.json").exists())

        self.assertEqual(set(summary), {"requests", "cached", "fetched"})
        self.assertEqual(summary["requests"], 19)
        self.assertEqual(summary["cached"], 0)
        self.assertEqual(summary["fetched"], 19)

    def test_fetch_all_second_run_uses_cache_and_force_refetches(self):
        from pipeline.refresh import fetch_all

        fetch_all(self.raw_dir, client=FakeMoontonClient(fetch_bodies(), self.raw_dir))
        cached = fetch_all(self.raw_dir, client=NoNetworkMoontonClient())
        self.assertEqual(cached, {"requests": 19, "cached": 19, "fetched": 0})

        client = FakeMoontonClient(fetch_bodies(), self.raw_dir)
        forced = fetch_all(self.raw_dir, client=client, force=True)
        self.assertEqual(forced, {"requests": 19, "cached": 0, "fetched": 19})
        self.assertTrue(all(c["force"] is True for c in client.calls if c["method"] in ("get_json", "post_source")))

    def test_fetch_all_uses_positions_endpoint_for_legacy_minimal_hero_cache(self):
        from pipeline.fetch import write_raw
        from pipeline.refresh import fetch_all

        write_raw(
            self.raw_dir,
            "heroes",
            path="/heroes",
            body=api_records([
                {"data": {"hero_id": 1, "hero": {"data": {"name": "Miya", "head": "x"}}}},
            ]),
            fetched_at="2026-12-15T00:00:00Z",
        )
        bodies = fetch_bodies()
        bodies["positions"] = positions([position_record(1, "Miya", ["Gold"])])
        bodies["hero_001_detail"] = api_records([{"data": {"hero_id": 1, "hero": {"data": {"name": "Miya"}}}}])
        bodies["collect:2713644:2777391"] = [{"data": {"main_heroid": 1, "camp_type": "1", "kind": "t1"}}]
        bodies["collect:2713644:2777027"] = [{"data": {"heroid": 1, "real_road": 5, "kind": "tl1g"}}]
        bodies["collect:2713644:2776688"] = [{"data": {"heroid": 1, "real_road": 5, "kind": "b1g"}}]
        client = FakeMoontonClient(bodies, self.raw_dir)
        summary = fetch_all(self.raw_dir, client=client)
        self.assertEqual(summary["cached"], 1)
        paths = [c["path"] for c in client.calls if c["method"] == "get_json"]
        self.assertIn("/heroes/positions", paths)
        self.assertIn("/heroes/1", paths)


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
            return {"requests": 1, "cached": 0, "fetched": 1}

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
            ranked_fn=lambda: calls.append("ranked"),
            export_fn=export_fn,
        )
        self.assertEqual(code, 0)
        self.assertEqual(calls, ["fetch", "build", "ranked", "export"])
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


class ItemDataBundleTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.processed = Path(self._tmp.name) / "processed"
        self.addCleanup(self._tmp.cleanup)
        make_processed(self.processed)

    def test_bundle_has_items_and_evidence(self):
        from pipeline.export_app import build_bundle

        items = {"3212": {"id": 3212, "name": "Chastise Pauldron", "icon": "", "type": "Defense", "stats": [], "tags": ["antiAttackSpeed"]}}
        evidence = {"games": 1, "gamesWithWinner": 1, "counterTag": {}, "threats": {}, "antiHeal": {}}
        (self.processed / "items.json").write_text(json.dumps(items), encoding="utf-8")
        (self.processed / "counter_evidence.json").write_text(json.dumps(evidence), encoding="utf-8")
        summary_path = self.processed / "dataset_summary.json"
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        summary["itemData"] = {"items": 1, "guideBuilds": 0, "proGames": 1, "proGamesWithWinner": 1, "unmatchedHeroRows": 0}
        summary_path.write_text(json.dumps(summary), encoding="utf-8")

        bundle = build_bundle(self.processed)
        self.assertEqual(bundle["items"], items)
        self.assertEqual(bundle["counterEvidence"], evidence)
        self.assertEqual(bundle["meta"]["itemData"]["proGames"], 1)
        self.assertIn("MPL league sites", bundle["meta"]["attribution"])


class FetchItemSourcesTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def bodies(self):
        heroes = api_records([{"data": {"hero_id": 1}}, {"data": {"hero_id": 2}}])
        schedule = {"weeks": [{"matches": [{"match_id": "m1"}]}]}
        out = {
            "heroes": heroes,
            "extra_global_academy_equipment_expanded": api_records([]),
            "extra_hero_001_academy_recommended": api_records([]),
            "extra_hero_002_academy_recommended": api_records([]),
            "extra_hero_001_skill_combos": api_records([]),
            "extra_hero_002_skill_combos": api_records([]),
        }
        for league in ("id", "ph", "my"):
            out[f"extra_esports_{league}_schedule"] = schedule
            out[f"extra_esports_{league}_playoffs"] = {}
            out[f"extra_esports_{league}_match_m1"] = {"games": []}
        return out

    def test_fetch_item_sources_plan(self):
        from pipeline.fetch import write_raw
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        write_raw(self.raw_dir, "heroes", path="/heroes", body=bodies["heroes"], fetched_at="2026-12-15T00:00:00Z")
        client = FakeClient(bodies)
        summary = fetch_item_sources(self.raw_dir, client=client)
        by_name = {c["cache_name"]: c for c in client.calls}
        self.assertEqual(by_name["extra_global_academy_equipment_expanded"]["path"], "/academy/equipment/expanded")
        self.assertEqual(by_name["extra_hero_002_academy_recommended"]["path"], "/academy/heroes/2/recommended")
        self.assertEqual(by_name["extra_hero_002_academy_recommended"]["params"], {"size": 50})
        self.assertEqual(by_name["extra_hero_002_skill_combos"]["path"], "/heroes/2/skill-combos")
        self.assertEqual(by_name["extra_esports_ph_match_m1"]["path"], "/esports/ph/matches/m1")
        self.assertFalse(any("_kh_" in c["cache_name"] for c in client.calls))
        self.assertEqual(summary["requests"], len(client.calls))
        self.assertEqual(summary["requests"], 1 + 2 * 2 + 3 * 3)

    def test_fetch_pro_matches_asks_for_nothing_else(self):
        from pipeline.rone_expand import fetch_pro_matches

        client = FakeClient(self.bodies())
        summary = fetch_pro_matches(self.raw_dir, client=client)
        self.assertEqual(len(client.calls), 3 * 3)
        self.assertTrue(all(call["path"].startswith("/esports/") for call in client.calls))
        self.assertEqual(summary["errors"], [])

    def test_fetch_item_sources_skips_unplayed_matches(self):
        from pipeline.fetch import write_raw
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        for league in ("id", "ph", "my"):
            bodies[f"extra_esports_{league}_schedule"] = {
                "weeks": [{"matches": [{"match_id": "m1", "status": "finished"}, {"match_id": "m2", "status": "scheduled"}]}]
            }
        write_raw(self.raw_dir, "heroes", path="/heroes", body=bodies["heroes"], fetched_at="2026-12-15T00:00:00Z")
        client = FakeClient(bodies)
        fetch_item_sources(self.raw_dir, client=client)
        names = {c["cache_name"] for c in client.calls}
        self.assertIn("extra_esports_id_match_m1", names)
        self.assertFalse(any(name.endswith("_match_m2") for name in names))

    def test_fetch_item_sources_is_cache_first(self):
        from pipeline.fetch import write_raw
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        for name, body in bodies.items():
            write_raw(self.raw_dir, name, path=f"/{name}", body=body, fetched_at="2026-12-15T00:00:00Z")

        from pipeline.fetch import RoneClient

        class NoNetwork:
            calls = 0

            def __getattr__(self, name):
                NoNetwork.calls += 1
                raise AssertionError(f"network used: {name}")

        client = RoneClient(raw_dir=self.raw_dir, session=NoNetwork())
        summary = fetch_item_sources(self.raw_dir, client=client)
        self.assertEqual(NoNetwork.calls, 0)
        self.assertEqual(summary["fetched"], 0)
        self.assertEqual(summary["cached"], summary["requests"])

    def test_fetch_item_sources_skips_settled_matches_even_when_forced(self):
        from pipeline.fetch import write_raw
        from pipeline.pro_item_archive import save_archive
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        write_raw(self.raw_dir, "heroes", path="/heroes", body=bodies["heroes"], fetched_at="2026-12-15T00:00:00Z")
        game = {"n": 1, "teams": [{"win": None, "players": []}, {"win": None, "players": []}]}
        archive = self.raw_dir / "archive.json"
        save_archive(
            archive,
            {
                "extra_esports_id_match_m1": {"date": "2020-01-01", "games": [game]},
                "extra_esports_ph_match_m1": {"date": "2999-01-01", "games": [game]},
            },
        )
        client = FakeClient(bodies)
        fetch_item_sources(self.raw_dir, client=client, force=True, archive_path=archive)
        names = {c["cache_name"] for c in client.calls}
        self.assertNotIn("extra_esports_id_match_m1", names)
        self.assertIn("extra_esports_ph_match_m1", names)
        self.assertIn("extra_esports_my_match_m1", names)

    def test_fetch_item_sources_reports_failed_downloads(self):
        from pipeline.fetch import write_raw
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        write_raw(self.raw_dir, "heroes", path="/heroes", body=bodies["heroes"], fetched_at="2026-12-15T00:00:00Z")

        class FlakyClient(FakeClient):
            def get_json(self, path, params=None, **kwargs):
                if path == "/esports/ph/matches/m1":
                    raise RuntimeError("HTTP 503")
                return super().get_json(path, params=params, **kwargs)

        summary = fetch_item_sources(self.raw_dir, client=FlakyClient(bodies))
        self.assertEqual(summary["failed"], 1)
        self.assertEqual([e["path"] for e in summary["errors"]], ["/esports/ph/matches/m1"])
        self.assertIn("HTTP 503", summary["errors"][0]["error"])

    def test_fetch_item_sources_bulk_collects_skill_combos(self):
        from pipeline.fetch import load_raw, write_raw
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        for name in ("extra_hero_001_skill_combos", "extra_hero_002_skill_combos"):
            bodies.pop(name)
        write_raw(self.raw_dir, "heroes", path="/heroes", body=bodies["heroes"], fetched_at="2026-12-15T00:00:00Z")

        class CollectClient(FakeClient):
            def __init__(self, payloads):
                super().__init__(payloads)
                self.collects = []

            def collect(self, source, endpoint, payload, **kwargs):
                self.collects.append({"source": source, "endpoint": endpoint, "payload": payload})
                return [
                    {"data": {"hero_id": 1, "title": "one"}},
                    {"data": {"hero_id": 1, "title": "one-alt"}},
                    {"data": {"hero_id": 2, "title": "two"}},
                ]

        client = CollectClient(bodies)
        summary = fetch_item_sources(self.raw_dir, client=client)
        self.assertEqual(len(client.collects), 1)
        self.assertEqual(client.collects[0]["source"], "2669606")
        self.assertEqual(client.collects[0]["endpoint"], "2674711")
        self.assertEqual(client.collects[0]["payload"]["object"], [2684183])
        self.assertFalse(any("/skill-combos" in call["path"] for call in client.calls))
        self.assertEqual(
            [r["data"]["title"] for r in load_raw(self.raw_dir, "extra_hero_001_skill_combos")["data"]["records"]],
            ["one", "one-alt"],
        )
        self.assertEqual(
            [r["data"]["title"] for r in load_raw(self.raw_dir, "extra_hero_002_skill_combos")["data"]["records"]],
            ["two"],
        )
        self.assertEqual(summary["failed"], 0)

    def test_fetch_item_sources_bulk_combo_failure_does_not_cache_empty(self):
        from pipeline.fetch import raw_exists, write_raw
        from pipeline.rone_expand import fetch_item_sources

        bodies = self.bodies()
        for name in ("extra_hero_001_skill_combos", "extra_hero_002_skill_combos"):
            bodies.pop(name)
        write_raw(self.raw_dir, "heroes", path="/heroes", body=bodies["heroes"], fetched_at="2026-12-15T00:00:00Z")

        class FailingClient(FakeClient):
            def collect(self, source, endpoint, payload, **kwargs):
                raise RuntimeError("HTTP 503")

        summary = fetch_item_sources(self.raw_dir, client=FailingClient(bodies))
        self.assertFalse(raw_exists(self.raw_dir, "extra_hero_001_skill_combos"))
        self.assertFalse(raw_exists(self.raw_dir, "extra_hero_002_skill_combos"))
        self.assertEqual(summary["failed"], 2)
        self.assertIn("HTTP 503", summary["errors"][0]["error"])

    def test_refresh_prints_failed_downloads(self):
        from pipeline import refresh

        fetched = {"fetched": 1, "cached": 0, "requests": 1, "errors": [{"path": "/esports/ph/matches/m1", "error": "HTTP 503"}]}
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            refresh._print_fetch_summary(fetched)
        self.assertIn("1 extra download failed", out.getvalue())
        self.assertIn("/esports/ph/matches/m1", out.getvalue())


if __name__ == "__main__":
    unittest.main()
