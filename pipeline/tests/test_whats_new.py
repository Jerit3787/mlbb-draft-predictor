import contextlib
import io
import tempfile
import unittest
from datetime import date
from pathlib import Path

OLD = "2026-12-29T21:41:07Z"
NEW = "2026-12-30T21:41:07Z"
THURSDAY = date(2026, 12, 31)
SUNDAY = date(2027, 1, 3)


def decide(**changes):
    from pipeline.whats_new import decide

    facts = {
        "rates": OLD,
        "snapshot": {"ratesUpdatedAt": OLD, "capturedAt": "2026-12-30T09:16:49Z"},
        "meta": {"ratesUpdatedAt": OLD, "generatedAt": "2026-12-30T09:31:36Z"},
        "today": THURSDAY,
        "force": False,
    }
    return decide(**{**facts, **changes})


class DecideTests(unittest.TestCase):
    def test_nothing_new_needs_nothing(self):
        self.assertEqual(decide(), (False, []))

    def test_new_rates_need_a_snapshot_and_a_rebuild(self):
        snapshot, reasons = decide(rates=NEW)
        self.assertTrue(snapshot)
        self.assertEqual(len(reasons), 1)
        self.assertIn("new rates", reasons[0])

    def test_a_rebuild_that_failed_last_night_is_tried_again_without_a_second_snapshot(self):
        snapshot, reasons = decide(rates=NEW, snapshot={"ratesUpdatedAt": NEW, "capturedAt": NEW})
        self.assertFalse(snapshot)
        self.assertEqual(len(reasons), 1)

    def test_a_snapshot_from_before_the_stamp_was_stored_counts_by_its_capture_time(self):
        self.assertFalse(decide(snapshot={"capturedAt": "2026-12-31T11:48:03Z"})[0])
        self.assertTrue(decide(snapshot={"capturedAt": "2026-12-29T09:00:00Z"})[0])
        self.assertTrue(decide(snapshot=None)[0])

    def test_app_data_without_the_stamp_is_rebuilt(self):
        self.assertEqual(len(decide(meta={"generatedAt": "2026-12-31T11:52:07Z"})[1]), 1)

    def test_a_source_without_a_stamp_is_treated_as_new(self):
        snapshot, reasons = decide(rates=None)
        self.assertTrue(snapshot)
        self.assertEqual(len(reasons), 1)

    def test_everything_is_rebuilt_on_sundays_and_after_a_week(self):
        self.assertEqual(decide(today=SUNDAY)[0], False)
        self.assertIn("Sunday", decide(today=SUNDAY)[1][0])
        old = {"ratesUpdatedAt": OLD, "generatedAt": "2026-12-24T09:31:36Z"}
        self.assertIn("7 days", decide(meta=old)[1][0])

    def test_a_run_started_by_hand_always_rebuilds(self):
        snapshot, reasons = decide(force=True)
        self.assertFalse(snapshot)
        self.assertIn("by hand", reasons[0])


class LookTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.output = Path(tmp.name) / "output"
        self.watched = Path(tmp.name) / "patch_notes.json"
        self.watched.write_text("old", encoding="utf-8")

    def look(self, meta_stamp=OLD, extras=lambda: []):
        from pipeline.whats_new import look

        calls = []

        def fetch_extras():
            calls.append(1)
            return extras()

        with contextlib.redirect_stdout(io.StringIO()) as printed:
            look(
                rates=OLD,
                snapshot={"ratesUpdatedAt": OLD},
                meta={"ratesUpdatedAt": meta_stamp, "generatedAt": "2026-12-30T09:31:36Z"},
                today=THURSDAY,
                fetch_extras=fetch_extras,
                watched=[self.watched],
                output=self.output,
            )
        return self.output.read_text(encoding="utf-8"), printed.getvalue(), len(calls)

    def test_a_quiet_night(self):
        output, printed, calls = self.look()
        self.assertEqual(output, "snapshot=false\nrebuild=false\n")
        self.assertIn("Nothing new", printed)
        self.assertEqual(calls, 1)

    def test_new_patch_notes_or_pro_matches_start_a_rebuild(self):
        def extras():
            self.watched.write_text("new", encoding="utf-8")
            return []

        output, printed, _ = self.look(extras=extras)
        self.assertEqual(output, "snapshot=false\nrebuild=true\n")
        self.assertIn("patch_notes.json", printed)

    def test_failed_extras_are_named_and_change_nothing(self):
        output, printed, _ = self.look(extras=lambda: [{"path": "/patches", "error": "down"}])
        self.assertIn("rebuild=false", output)
        self.assertIn("/patches (down)", printed)

    def test_extras_are_left_to_the_rebuild_when_there_is_one(self):
        output, _, calls = self.look(meta_stamp="2026-12-20T00:00:00Z")
        self.assertIn("rebuild=true", output)
        self.assertEqual(calls, 0)


if __name__ == "__main__":
    unittest.main()
