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
    def test_collect_builds_dated_snapshot_history_and_week_diff(self):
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

            history = (external / "rone_weekly_meta" / "history.csv").read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(history), 1 + 25 * 2)
            self.assertIn("snapshotDate,rank,days,heroId,name,winRate,pickRate,banRate", history[0])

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


if __name__ == "__main__":
    unittest.main()
