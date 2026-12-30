import json
import tempfile
import unittest
from pathlib import Path


class ScreenClassificationTests(unittest.TestCase):
    def test_result_draft_lobby_other_and_noise(self):
        from pipeline.streamer_vods import classify_screen

        self.assertEqual(classify_screen(["victory!"]), "result")
        self.assertEqual(classify_screen(["Defeat"]), "result")
        self.assertEqual(classify_screen(["Fase Ban Kedua", "12"]), "draft")
        self.assertEqual(
            classify_screen(["semua", "Tank", "Fighter", "Assassin", "Marksman", "Mage", "Support"]),
            "draft",
        )
        self.assertEqual(classify_screen(["Mulai Game", "Rank 10 ★ Mythic"]), "lobby")
        self.assertEqual(classify_screen(["VICTORY"]), "result")  # result beats lobby/draft
        self.assertEqual(classify_screen(["random", "stream"]), "other")
        self.assertEqual(classify_screen([]), "other")


class PairingAndRankedTests(unittest.TestCase):
    def _f(self, t, screen, words):
        return {"t": float(t), "screen": screen, "words": list(words)}

    def test_groups_events_across_gaps_and_ignores_other_frames(self):
        from pipeline.streamer_vods import group_events

        screens = [
            self._f(10, "draft", ["Fase Ban"]),
            self._f(20, "other", []),
            self._f(50, "draft", ["Timmu Memilih"]),
            self._f(200, "draft", ["Fase Ban"]),
        ]
        groups = group_events(screens, "draft", max_gap_s=60.0)
        self.assertEqual([[f["t"] for f in g] for g in groups], [[10.0, 50.0], [200.0]])

    def test_pairs_latest_unpaired_draft_within_gap_bounds(self):
        from pipeline.streamer_vods import group_events, pair_drafts_with_results

        screens = [
            self._f(10, "draft", ["Fase Ban"]),
            self._f(120, "draft", ["Timmu Memilih"]),
            self._f(1300, "result", ["VICTORY"]),
            self._f(2000, "draft", ["Fase Ban"]),
            self._f(2100, "draft", ["Timmu Memilih"]),
            self._f(3300, "result", ["DEFEAT"]),
        ]
        sessions = group_events(screens, "draft")
        results = group_events(screens, "result")
        pairs = pair_drafts_with_results(sessions, results)
        self.assertEqual(len(pairs), 2)
        self.assertEqual(pairs[0]["end_s"], 120.0)
        self.assertEqual(pairs[0]["blue_win"], 1)
        self.assertEqual(pairs[1]["end_s"], 2100.0)
        self.assertEqual(pairs[1]["blue_win"], 0)

    def test_result_pairs_with_latest_draft_not_the_first(self):
        from pipeline.streamer_vods import group_events, pair_drafts_with_results

        screens = [
            self._f(10, "draft", ["Fase Ban"]),
            self._f(120, "draft", ["Timmu Memilih"]),
            self._f(300, "draft", ["Fase Ban"]),
            self._f(360, "draft", ["Timmu Memilih"]),
            self._f(1300, "result", ["VICTORY"]),
        ]
        pairs = pair_drafts_with_results(group_events(screens, "draft"), group_events(screens, "result"))
        self.assertEqual([(p["end_s"], p["blue_win"]) for p in pairs], [(360.0, 1)])

    def test_orphan_result_and_too_close_result_are_not_paired(self):
        from pipeline.streamer_vods import pair_drafts_with_results

        session = [self._f(100, "draft", ["Fase Ban"]), self._f(200, "draft", ["Timmu Memilih"])]
        near = [self._f(230, "result", ["VICTORY"])]  # < 120 s after draft
        self.assertEqual(pair_drafts_with_results([session], [near]), [])
        far = [self._f(3200, "result", ["VICTORY"])]  # > 2700 s after draft
        self.assertEqual(pair_drafts_with_results([session], [far]), [])

    def test_ranked_requires_lobby_rank_signal(self):
        from pipeline.streamer_vods import verify_ranked

        session = [
            self._f(1000, "draft", ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]),
            self._f(1100, "draft", ["Timmu Memilih"]),
        ]
        result = [self._f(2200, "result", ["VICTORY"])]
        ranked_lobby = [self._f(900, "lobby", ["Mulai Game", "Rank 10 ★ Mythic"])]
        ok, ev = verify_ranked(ranked_lobby, session, result)
        self.assertTrue(ok)
        self.assertEqual(ev, "lobby_rank_badge+placeholders")

    def test_custom_room_lobby_and_missing_lobby_are_rejected(self):
        from pipeline.streamer_vods import verify_ranked

        session = [self._f(1000, "draft", ["Fase Ban"])]
        result = [self._f(2200, "result", ["DEFEAT"])]
        custom = [self._f(900, "lobby", ["Mulai Game", "Room ID", "Team 1"])]
        self.assertEqual(verify_ranked(custom, session, result), (False, ""))
        self.assertEqual(verify_ranked([], session, result), (False, ""))
        post = [self._f(2210, "lobby", ["Rank +12", "MMR", "Mythic"])]
        self.assertEqual(verify_ranked(post, session, result), (True, "post_result_rank"))

    def test_stale_lobby_rank_outside_window_is_rejected(self):
        from pipeline.streamer_vods import verify_ranked

        session = [self._f(2000, "draft", ["Fase Ban"])]
        result = [self._f(3000, "result", ["VICTORY"])]
        stale = [self._f(1000, "lobby", ["Mulai Game", "Rank 10 ★ Mythic"])]
        self.assertEqual(verify_ranked(stale, session, result), (False, ""))
