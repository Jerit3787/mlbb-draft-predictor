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


def _synthetic_icons(n=16):
    import numpy as np

    icons = {}
    for i in range(1, n + 1):
        rng = np.random.default_rng(i)
        img = rng.integers(0, 256, size=(64, 64, 3), dtype=np.uint8)
        img[:8, :] = i * 10 % 255
        icons[i] = img
    return icons


def _synthetic_draft_frame(icon_images, templates, layout, assignment):
    import numpy as np
    from PIL import Image
    from pipeline.streamer_vods import scale_rect

    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    for key, ids in assignment.items():
        for rect, hero_id in zip(layout[key], ids):
            x0, y0, x1, y1 = scale_rect(rect, 1280, 720)
            tile = Image.fromarray(icon_images[hero_id]).resize((x1 - x0, y1 - y0))
            frame[y0:y1, x0:x1] = np.asarray(tile)
    return frame


class MatchingAndValidationTests(unittest.TestCase):
    def test_layout_shape_and_bounds(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P

        self.assertEqual(set(LAYOUT_FULL_720P), {"blue_picks", "red_picks", "blue_bans", "red_bans"})
        for rects in LAYOUT_FULL_720P.values():
            self.assertEqual(len(rects), 5)
            for x0, y0, x1, y1 in rects:
                self.assertTrue(0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1)

    def test_slot_matching_recovers_icons_and_scales(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, extract_slots, prepare_icon

        icons = _synthetic_icons()
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 15],
            "red_bans": [16, 15, 14, 13, 12],
        }
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        slots = extract_slots(frame, templates, names)
        for key, ids in assignment.items():
            self.assertEqual([s["hero_id"] for s in slots[key]], ids, key)
            self.assertTrue(all(s["accepted"] for s in slots[key]), key)

    def test_blank_or_ambiguous_slot_is_not_accepted(self):
        import numpy as np
        from pipeline.streamer_vods import extract_slots, prepare_icon

        icons = _synthetic_icons(4)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        blank = np.zeros((720, 1280, 3), dtype=np.uint8)
        slots = extract_slots(blank, templates, {i: f"Hero{i}" for i in icons})
        self.assertFalse(any(s["accepted"] for group in slots.values() for s in group))
        same = np.zeros((64, 64, 3), dtype=np.uint8)
        twins = {1: prepare_icon(same), 2: prepare_icon(same.copy())}
        slots2 = extract_slots(blank, twins, {1: "A", 2: "B"})
        self.assertFalse(any(s["accepted"] for group in slots2.values() for s in group))

    def test_validate_picks_rules(self):
        from pipeline.streamer_vods import validate_picks

        known = {f"H{i}" for i in range(1, 13)}
        self.assertEqual(
            validate_picks(["H1", "H2", "H3", "H4", "H5"], ["H6", "H7", "H8", "H9", "H10"], known),
            (True, "ok"),
        )
        self.assertEqual(
            validate_picks(["H1", "H1", "H3", "H4", "H5"], ["H6", "H7", "H8", "H9", "H10"], known)[1],
            "dup_pick",
        )
        self.assertEqual(
            validate_picks(["H1", "H2", "H3", "H4", "H5"], ["H5", "H7", "H8", "H9", "H10"], known)[1],
            "pick_both",
        )
        self.assertEqual(
            validate_picks(["H1", "H2", "H3", "H4"], ["H6", "H7", "H8", "H9", "H10"], known)[1],
            "bad_count",
        )
        self.assertEqual(
            validate_picks(["H1", "H2", "H3", "H4", "ZZ"], ["H6", "H7", "H8", "H9", "H10"], known)[1],
            "unresolved_pick",
        )


class HeroEntryTests(unittest.TestCase):
    def test_load_hero_entries_and_template_cache(self):
        from pipeline.streamer_vods import ensure_hero_templates, load_hero_entries
        from PIL import Image
        import io

        entries = load_hero_entries()
        self.assertGreaterEqual(len(entries), 130)
        self.assertIsInstance(entries[0]["id"], int)
        self.assertTrue(entries[0]["name"])
        self.assertTrue(entries[0]["portrait"])

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (120, 40, 200)).save(buf, format="PNG")
        png = buf.getvalue()
        calls = []

        def fetcher(url):
            calls.append(url)
            return png

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = [{"id": 7, "name": "Seven", "portrait": "https://example.invalid/7.png"}]
            first = ensure_hero_templates(root, fixture, fetcher=fetcher)
            self.assertEqual(list(first), [7])
            self.assertEqual(first[7].shape, (4096,))
            self.assertTrue((root / "heroes" / "7.png").is_file())
            second = ensure_hero_templates(root, fixture, fetcher=fetcher)
            self.assertEqual(len(calls), 1)  # second call uses the cache
            self.assertEqual(list(second), [7])
