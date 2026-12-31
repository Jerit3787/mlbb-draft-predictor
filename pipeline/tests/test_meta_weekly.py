import json
import tempfile
import unittest
from pathlib import Path


def _rank_body(hero_id: int, name: str, win: float, pick: float, ban: float):
    return {
        "code": 0,
        "data": {
            "records": [
                {
                    "data": {
                        "main_heroid": hero_id,
                        "main_hero": {"data": {"name": name}},
                        "main_hero_win_rate": win,
                        "main_hero_appearance_rate": pick,
                        "main_hero_ban_rate": ban,
                    }
                }
            ]
        },
    }


class FakeMetaClient:
    def __init__(self, payloads):
        self.payloads = payloads
        self.calls = []

    def get_json(self, path, params=None, *, cache_name, force=False):
        self.calls.append((path, params, cache_name))
        return self.payloads[(path, (params or {}).get("rank"), (params or {}).get("days"))]


class MetaWeeklyTests(unittest.TestCase):
    def test_collect_builds_dated_snapshot_and_week_diff(self):
        from pipeline.meta_weekly import collect_meta_snapshot

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            external = root / "external"
            processed = root / "processed"
            raw_root = root / "raw"

            def payloads(win, pick, ban):
                data = {("/academy/meta/version", None, None): {
                    "data": {"records": [{"data": {"game_version": "2.1.18"}}]}
                }}
                for rank in ("epic", "legend", "mythic", "honor", "glory"):
                    for days in (1, 3, 7, 15, 30):
                        data[("/heroes/rank", rank, days)] = _rank_body(
                            1, "Miya", win if (rank, days) == ("mythic", 7) else 0.5,
                            pick if (rank, days) == ("mythic", 7) else 0.05,
                            ban if (rank, days) == ("mythic", 7) else 0.01,
                        )
                return data

            first = collect_meta_snapshot(
                snapshot_date="2026-12-08",
                raw_root=raw_root,
                external_dir=external,
                processed_dir=processed,
                client=FakeMetaClient(payloads(0.50, 0.10, 0.02)),
            )
            second = collect_meta_snapshot(
                snapshot_date="2026-12-15",
                raw_root=raw_root,
                external_dir=external,
                processed_dir=processed,
                client=FakeMetaClient(payloads(0.55, 0.12, 0.03)),
            )

            self.assertTrue(Path(second["snapshotPath"]).is_file())
            snapshot = json.loads(Path(second["snapshotPath"]).read_text(encoding="utf-8"))
            self.assertEqual(snapshot["latestVersion"], "2.1.18")
            self.assertEqual(snapshot["counts"]["rankWindows"], 25)
            self.assertEqual(snapshot["counts"]["heroRows"], 25)
            summary = json.loads((processed / "rone_weekly_meta_summary.json").read_text(encoding="utf-8"))
            self.assertEqual(summary["snapshotDates"], ["2026-12-08", "2026-12-15"])
            changes = summary["changesVsPrevious"]
            self.assertEqual(changes["previousDate"], "2026-12-08")
            self.assertEqual(changes["comparedHeroes"], 1)
            self.assertAlmostEqual(changes["winRateRisers"][0]["deltaWinRate"], 0.05)

            files = sorted(path.name for path in (external / "rone_weekly_meta").iterdir())
            self.assertEqual(files, ["2026-12-08.json", "2026-12-15.json"])

    def test_snapshot_keeps_the_time_the_app_rates_were_updated(self):
        from pipeline.meta_weekly import META_RANKS, META_WINDOWS, collect_meta_snapshot

        payloads = {("/academy/meta/version", None, None): {"data": {"records": []}}}
        for rank in META_RANKS:
            for days in META_WINDOWS:
                body = _rank_body(1, "Miya", 0.5, 0.05, 0.01)
                body["sourceUpdatedAt"] = f"2026-12-29T{days:02d}:00:00Z"
                payloads[("/heroes/rank", rank, days)] = body
        with tempfile.TemporaryDirectory() as tmp:
            result = collect_meta_snapshot(
                snapshot_date="2026-12-31",
                raw_root=Path(tmp) / "raw",
                external_dir=Path(tmp) / "external",
                processed_dir=Path(tmp) / "processed",
                client=FakeMetaClient(payloads),
            )
        self.assertEqual(result["snapshot"]["ratesUpdatedAt"], "2026-12-29T07:00:00Z")

    def test_partial_failure_still_writes_snapshot_and_records_error(self):
        from pipeline.meta_weekly import collect_meta_snapshot

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            external = root / "external"
            processed = root / "processed"

            class PartialClient:
                def get_json(self, path, params=None, *, cache_name, force=False):
                    if path == "/academy/meta/version":
                        return {"data": {"records": [{"data": {"game_version": "2.1.18"}}]}}
                    if (params or {}).get("rank") == "mythic" and (params or {}).get("days") == 7:
                        return _rank_body(1, "Miya", 0.51, 0.11, 0.02)
                    raise RuntimeError("503 upstream")

            result = collect_meta_snapshot(
                snapshot_date="2026-12-15",
                raw_root=root / "raw",
                external_dir=external,
                processed_dir=processed,
                client=PartialClient(),
            )
            self.assertEqual(result["snapshot"]["counts"]["rankWindows"], 1)
            self.assertEqual(result["snapshot"]["counts"]["errors"], 24)
            self.assertEqual(result["summary"]["latest"]["counts"]["rankWindows"], 1)

    def test_total_failure_says_why(self):
        from pipeline.meta_weekly import collect_meta_snapshot

        class BusyClient:
            def get_json(self, path, **_kwargs):
                raise RuntimeError("HTTP 429 from the source")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaisesRegex(RuntimeError, "2026-12-30.*HTTP 429 from the source"):
                collect_meta_snapshot(
                    snapshot_date="2026-12-30",
                    raw_root=root / "raw",
                    external_dir=root / "external",
                    processed_dir=root / "processed",
                    client=BusyClient(),
                )
            self.assertFalse((root / "external").exists())

    def test_load_rank_meta_single_snapshot_uses_window_7d_vs_30d_and_pins_mythic(self):
        from pipeline.meta_weekly import load_rank_meta

        with tempfile.TemporaryDirectory() as tmp:
            snap_dir = Path(tmp)
            snap = {
                "snapshotDate": "2026-12-15",
                "latestVersion": "2.1.18",
                "rankSnapshots": {
                    "epic_7": {"rank": "epic", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.54, "pickRate": 0.04, "banRate": 0.01}, {"heroId": 2, "name": "Estes", "winRate": 0.51, "pickRate": 0.02, "banRate": 0.25}]},
                    "epic_30": {"rank": "epic", "days": 30, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.52, "pickRate": 0.03, "banRate": 0.01}, {"heroId": 2, "name": "Estes", "winRate": 0.51, "pickRate": 0.02, "banRate": 0.20}]},
                    "legend_7": {"rank": "legend", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.52, "pickRate": 0.03, "banRate": 0.02}]},
                    "legend_30": {"rank": "legend", "days": 30, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.52, "pickRate": 0.03, "banRate": 0.02}]},
                    "mythic_7": {"rank": "mythic", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.499, "pickRate": 0.029, "banRate": 0.049}]},
                    "mythic_30": {"rank": "mythic", "days": 30, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.489, "pickRate": 0.029, "banRate": 0.039}]},
                    "honor_7": {"rank": "honor", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.48, "pickRate": 0.02, "banRate": 0.03}]},
                    "honor_30": {"rank": "honor", "days": 30, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.48, "pickRate": 0.02, "banRate": 0.03}]},
                    "glory_7": {"rank": "glory", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.46, "pickRate": 0.01, "banRate": 0.005}]},
                    "glory_30": {"rank": "glory", "days": 30, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.44, "pickRate": 0.01, "banRate": 0.055}]},
                },
            }
            (snap_dir / "2026-12-15.json").write_text(json.dumps(snap), encoding="utf-8")
            heroes = [
                {"id": 1, "name": "Miya", "winRate": 0.50, "pickRate": 0.03, "banRate": 0.05},
                {"id": 2, "name": "Estes", "winRate": 0.53, "pickRate": 0.02, "banRate": 0.70},
            ]
            out = load_rank_meta(snap_dir, heroes)
            self.assertIsNotNone(out)
            self.assertEqual(out["rankMeta"]["momentumBasis"]["mode"], "window")
            self.assertEqual(out["rankMeta"]["momentumBasis"]["label"], "7d vs 30d")
            # Mythic is pinned to hero's rank_mythic values even though snapshot mythic_7 differs slightly.
            self.assertEqual(out["rankStatsByHero"][1]["mythic"], {"winRate": 0.5, "pickRate": 0.03, "banRate": 0.05})
            # Glory reads from snapshot; hero 2 absent in glory_7 falls back to its Mythic stats.
            self.assertEqual(out["rankStatsByHero"][1]["glory"], {"winRate": 0.46, "pickRate": 0.01, "banRate": 0.005})
            self.assertEqual(out["rankStatsByHero"][2]["glory"], {"winRate": 0.53, "pickRate": 0.02, "banRate": 0.7})
            # Momentum uses 7d vs 30d within the snapshot.
            self.assertEqual(out["momentumByHero"][1]["glory"]["wrDeltaPp"], 2.0)
            self.assertEqual(out["momentumByHero"][1]["glory"]["banDeltaPp"], -5.0)
            self.assertEqual(out["momentumByHero"][1]["mythic"]["wrDeltaPp"], 1.0)
            self.assertIsNone(out["momentumByHero"][2]["glory"]["wrDeltaPp"])

    def test_load_rank_meta_two_snapshots_uses_weekly_mode_and_null_for_missing_prev(self):
        from pipeline.meta_weekly import load_rank_meta

        with tempfile.TemporaryDirectory() as tmp:
            snap_dir = Path(tmp)
            prev_snap = {
                "snapshotDate": "2026-12-08",
                "latestVersion": "2.1.17",
                "rankSnapshots": {
                    "glory_7": {"rank": "glory", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.45, "pickRate": 0.01, "banRate": 0.02}]},
                },
            }
            curr_snap = {
                "snapshotDate": "2026-12-15",
                "latestVersion": "2.1.18",
                "rankSnapshots": {
                    "glory_7": {"rank": "glory", "days": 7, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.48, "pickRate": 0.02, "banRate": 0.07}, {"heroId": 2, "name": "Estes", "winRate": 0.52, "pickRate": 0.01, "banRate": 0.36}]},
                    "glory_30": {"rank": "glory", "days": 30, "heroes": [{"heroId": 1, "name": "Miya", "winRate": 0.40, "pickRate": 0.01, "banRate": 0.01}, {"heroId": 2, "name": "Estes", "winRate": 0.50, "pickRate": 0.01, "banRate": 0.40}]},
                },
            }
            (snap_dir / "2026-12-08.json").write_text(json.dumps(prev_snap), encoding="utf-8")
            (snap_dir / "2026-12-15.json").write_text(json.dumps(curr_snap), encoding="utf-8")
            heroes = [
                {"id": 1, "name": "Miya", "winRate": 0.50, "pickRate": 0.03, "banRate": 0.05},
                {"id": 2, "name": "Estes", "winRate": 0.53, "pickRate": 0.02, "banRate": 0.70},
            ]
            out = load_rank_meta(snap_dir, heroes)
            self.assertEqual(out["rankMeta"]["momentumBasis"]["mode"], "weekly")
            self.assertEqual(out["rankMeta"]["momentumBasis"]["previousDate"], "2026-12-08")
            self.assertEqual(out["momentumByHero"][1]["glory"]["wrDeltaPp"], 3.0)
            self.assertEqual(out["momentumByHero"][1]["glory"]["banDeltaPp"], 5.0)
            # Hero 2 was absent in prev_7: MUST be None, NOT falling back to 7d vs 30d!
            self.assertIsNone(out["momentumByHero"][2]["glory"]["wrDeltaPp"])
            self.assertIsNone(out["momentumByHero"][2]["glory"]["banDeltaPp"])
            self.assertIsNone(out["momentumByHero"][2]["glory"]["pickDeltaPp"])

    def test_the_comparison_is_the_newest_snapshot_at_least_a_week_old(self):
        from pipeline.meta_weekly import _week_earlier

        def pick(*dates):
            return _week_earlier([(date, {"snapshotDate": date}) for date in dates])[0]

        daily = [f"2026-12-{day:02d}" for day in range(10, 31)]
        self.assertEqual(pick(*daily), "2026-12-23")
        # A missed day falls back to the one before it, never to a shorter gap.
        self.assertEqual(pick(*[date for date in daily if date != "2026-12-23"]), "2026-12-22")
        self.assertEqual(pick("2026-12-21", "2026-12-28", "2026-12-30"), "2026-12-21")
        # Across a year end.
        self.assertEqual(pick("2026-12-27", "2026-12-28", "2027-01-04"), "2026-12-28")
        # Overlapping 7-day windows are not compared.
        self.assertIsNone(pick("2026-12-28", "2026-12-30"))
        self.assertIsNone(pick("2026-12-30"))

    def test_daily_snapshots_still_compare_with_the_week_before(self):
        from pipeline.meta_weekly import build_meta_summary, load_rank_meta

        with tempfile.TemporaryDirectory() as tmp:
            snap_dir = Path(tmp) / "snapshots"
            snap_dir.mkdir()
            for date, win in (("2026-12-23", 0.45), ("2026-12-29", 0.47), ("2026-12-30", 0.48)):
                rows = [{"heroId": 1, "name": "Miya", "winRate": win, "pickRate": 0.01, "banRate": 0.02}]
                windows = {f"{rank}_7": {"rank": rank, "days": 7, "heroes": rows} for rank in ("mythic", "glory")}
                (snap_dir / f"{date}.json").write_text(
                    json.dumps({"snapshotDate": date, "rankSnapshots": windows}), encoding="utf-8"
                )
            heroes = [{"id": 1, "name": "Miya", "winRate": 0.48, "pickRate": 0.01, "banRate": 0.02}]
            out = load_rank_meta(snap_dir, heroes)
            self.assertEqual(out["rankMeta"]["snapshotDate"], "2026-12-30")
            self.assertEqual(out["rankMeta"]["momentumBasis"]["previousDate"], "2026-12-23")
            self.assertEqual(out["momentumByHero"][1]["glory"]["wrDeltaPp"], 3.0)
            summary = build_meta_summary(snap_dir, Path(tmp) / "processed")
            self.assertEqual(summary["changesVsPrevious"]["previousDate"], "2026-12-23")

    def test_trend_has_one_point_a_week_ending_with_the_rate_on_screen(self):
        from pipeline.meta_weekly import _trend_items, load_rank_meta

        def dates(*days):
            return [date for date, _ in _trend_items([(day, {}) for day in days])]

        daily = [f"2026-11-{day:02d}" for day in range(1, 31)] + [f"2026-12-{day:02d}" for day in range(1, 31)]
        self.assertEqual(
            dates(*daily),
            ["2026-11-25", "2026-12-02", "2026-12-09", "2026-12-16", "2026-12-23", "2026-12-30"],
        )
        # Six days is close enough when nothing older fits; two days is not.
        self.assertEqual(
            dates("2026-12-15", "2026-12-21", "2026-12-28", "2026-12-30"),
            ["2026-12-15", "2026-12-21", "2026-12-30"],
        )
        self.assertEqual(dates("2026-12-28", "2026-12-30"), ["2026-12-30"])

        with tempfile.TemporaryDirectory() as tmp:
            for date, win in (("2026-12-16", 0.452), ("2026-12-23", None), ("2026-12-30", 0.4811)):
                rows = [{"heroId": 1, "name": "Miya", "winRate": win, "pickRate": 0.01, "banRate": 0.02}] if win else []
                windows = {f"{rank}_7": {"rank": rank, "days": 7, "heroes": rows} for rank in ("mythic", "glory")}
                (Path(tmp) / f"{date}.json").write_text(
                    json.dumps({"snapshotDate": date, "rankSnapshots": windows}), encoding="utf-8"
                )
            out = load_rank_meta(tmp, [{"id": 1, "name": "Miya", "winRate": 0.5, "pickRate": 0.01, "banRate": 0.02}])
            self.assertEqual(out["rankMeta"]["trendDates"], ["2026-12-16", "2026-12-23", "2026-12-30"])
            self.assertEqual(out["trendByHero"][1]["glory"], [45.2, None, 48.1])
            # Mythic ends with the pinned rate that the table shows.
            self.assertEqual(out["trendByHero"][1]["mythic"], [45.2, None, 50.0])

    def test_load_rank_meta_empty_dir_returns_none(self):
        from pipeline.meta_weekly import _safe_rate, load_rank_meta

        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(load_rank_meta(Path(tmp), []))
        self.assertIsNone(_safe_rate(float("inf")))
        self.assertIsNone(_safe_rate(float("-inf")))
        self.assertIsNone(_safe_rate(float("nan")))


if __name__ == "__main__":
    unittest.main()
