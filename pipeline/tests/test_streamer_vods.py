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


def _synthetic_draft_frame(icon_images, templates, layout, assignment, size=(1280, 720)):
    import numpy as np
    from PIL import Image
    from pipeline.streamer_vods import scale_rect

    width, height = size
    frame = np.zeros((height, width, 3), dtype=np.uint8)
    for key, ids in assignment.items():
        for rect, hero_id in zip(layout[key], ids):
            x0, y0, x1, y1 = scale_rect(rect, width, height)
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

    def test_slot_quality_accepts_confident_low_score_but_rejects_blank_like(self):
        import numpy as np
        from pipeline.streamer_vods import _slot_quality_ok, _slot_texture_ok

        self.assertTrue(_slot_quality_ok(0.90, 0.20))
        self.assertTrue(_slot_quality_ok(0.70, 0.20))   # Gloo/Saber/Minotaur-style
        self.assertTrue(_slot_quality_ok(0.62, 0.15))
        self.assertFalse(_slot_quality_ok(0.70, 0.10))  # low-score + close runner-up
        self.assertFalse(_slot_quality_ok(0.82, 0.06))  # HIKARI placeholder-like
        self.assertFalse(_slot_quality_ok(0.58, 0.30))  # too low overall
        gradient = np.tile(np.linspace(80, 90, 28, dtype=np.float32), (28, 1))[:, :, None]
        self.assertFalse(_slot_texture_ok(np.repeat(gradient, 3, axis=2)))
        noisy = np.random.default_rng(1).integers(0, 256, size=(28, 28, 3), dtype=np.uint8)
        self.assertTrue(_slot_texture_ok(noisy))

    def test_setup_overlay_detection_ignores_normal_draft_battle_setup_button(self):
        from pipeline.streamer_vods import _looks_like_setup_overlay

        self.assertTrue(_looks_like_setup_overlay(["ALLY TEAM PICK", "MY SETUPS", "PRO SETUPS"]))
        self.assertFalse(_looks_like_setup_overlay(["ALLY TEAM PICK", "Battle Setup", "Heroes"]))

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


class ExtractionTests(unittest.TestCase):
    def _fixture(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 15],
            "red_bans": [16, 15, 14, 13, 12],
        }
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        return templates, names, frame

    def _header(self, **kw):
        base = {
            "game_id": "youtube:vid:1100",
            "date": "2026-12-30",
            "blue_team": "Sorman",
            "channel": "Sorman",
            "channel_id": "UCxxx",
            "video_id": "vid",
            "game_number": 1,
            "source_url": "https://www.youtube.com/watch?v=vid&t=1100s",
            "ranked_evidence": "lobby_rank_badge+placeholders",
            "blue_win": 1,
            "draft_end_s": 1100.0,
        }
        base.update(kw)
        return base

    def test_extracts_complete_ranked_game(self):
        from pipeline.streamer_vods import extract_games

        templates, names, frame = self._fixture()
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {
                "t": 1000.0,
                "screen": "draft",
                "words": ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"],
            },
            {"t": 1100.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
        )
        self.assertEqual(len(out["games"]), 1)
        g = out["games"][0]
        self.assertEqual(g["blue_heroes"], ["Hero1", "Hero2", "Hero3", "Hero4", "Hero5"])
        self.assertEqual(g["red_heroes"], ["Hero6", "Hero7", "Hero8", "Hero9", "Hero10"])
        self.assertEqual(g["blue_bans"], ["Hero11", "Hero12", "Hero13", "Hero14", "Hero15"])
        self.assertEqual(g["red_bans"], ["Hero16", "Hero15", "Hero14", "Hero13", "Hero12"])
        self.assertEqual((g["blue_win"], g["mode"], g["bans_complete"]), (1, "ranked", True))
        self.assertEqual(g["game_id"], "youtube:vid:1100")
        self.assertEqual(g["source_url"], "https://www.youtube.com/watch?v=vid&t=1100s")

    def test_unverified_mode_is_dropped(self):
        from pipeline.streamer_vods import extract_games

        templates, names, frame = self._fixture()
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Room ID"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban"]},
            {"t": 1050.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
        )
        self.assertEqual(out["games"], [])
        self.assertEqual(out["skipped"].get("unranked_or_unverified_mode"), 1)

    def test_conflicting_ban_is_dropped_and_marked_incomplete(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, extract_game_from_candidates, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 1],
            "red_bans": [16, 15, 14, 13, 12],
        }
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        candidate = [{"t": 1100.0, "screen": "draft", "words": []}]
        game, reason = extract_game_from_candidates(
            candidate, lambda t: frame, templates, names, {f"Hero{i}" for i in range(1, 17)}, self._header()
        )
        self.assertIsNotNone(game, reason)
        self.assertNotIn("Hero1", game["blue_bans"])
        self.assertFalse(game["bans_complete"])

    def test_ambiguous_icon_falls_back_to_earlier_candidate(self):
        import numpy as np
        from pipeline.streamer_vods import extract_game_from_candidates

        templates, names, frame = self._fixture()
        blank = np.zeros((720, 1280, 3), dtype=np.uint8)
        candidates = [
            {"t": 1100.0, "screen": "draft", "words": []},
            {"t": 1080.0, "screen": "draft", "words": []},
        ]
        frames = {1100.0: blank, 1080.0: frame}
        game, reason = extract_game_from_candidates(
            candidates, lambda t: frames[t], templates, names, {f"Hero{i}" for i in range(1, 17)}, self._header()
        )
        self.assertIsNotNone(game, reason)
        self.assertEqual(game["blue_heroes"][0], "Hero1")

    def test_review_sheet_is_written(self):
        from pipeline.streamer_vods import extract_games, write_review_sheets

        templates, names, frame = self._fixture()
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban"]},
            {"t": 1100.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
        )
        with tempfile.TemporaryDirectory() as tmp:
            paths = write_review_sheets(Path(tmp), out["games"], lambda t: frame, templates, names)
            self.assertEqual(len(paths), 1)
            self.assertTrue(paths[0].is_file())


class BuildDatasetTests(unittest.TestCase):
    def _game(self, **kw):
        g = {
            "game_id": "youtube:v1:1100",
            "source": "youtube",
            "date": "2026-12-30",
            "blue_team": "Sorman",
            "red_team": "",
            "blue_heroes": ["H1", "H2", "H3", "H4", "H5"],
            "red_heroes": ["H6", "H7", "H8", "H9", "H10"],
            "blue_bans": ["H11", "H12", "H13", "H14", "H15"],
            "red_bans": ["H16", "H15", "H14", "H13", "H12"],
            "blue_win": 1,
            "tournament": "Ranked",
            "tier": "",
            "page": "",
            "series_id": "v1",
            "game_number": 1,
            "duration_seconds": "",
            "best_of": "",
            "map_name": "",
            "source_url": "https://www.youtube.com/watch?v=v1&t=1100s",
            "channel": "Sorman",
            "channel_id": "UCx",
            "video_id": "v1",
            "timestamp_s": 1100.0,
            "mode": "ranked",
            "ranked_evidence": "lobby_rank_badge",
            "bans_complete": True,
            "match_confidence": 0.91,
        }
        g.update(kw)
        return g

    def _write_video(self, root, vid, games, upload_date="2026-12-30"):
        d = Path(root) / "videos" / vid
        d.mkdir(parents=True, exist_ok=True)
        (d / "games.json").write_text(
            json.dumps(
                {
                    "video_id": vid,
                    "meta": {
                        "video_id": vid,
                        "upload_date": upload_date,
                        "channel": "Sorman",
                        "channel_id": "UCx",
                    },
                    "games": games,
                    "skipped": {},
                    "draft_sessions": len(games),
                    "result_events": len(games),
                    "screenFrames": 10,
                }
            ),
            encoding="utf-8",
        )

    def _heroes_file(self, root):
        path = Path(root) / "heroes.json"
        path.write_text(
            json.dumps([{"id": i, "name": f"H{i}", "portrait": ""} for i in range(1, 17)]),
            encoding="utf-8",
        )
        return path

    def test_build_writes_csv_and_summary_and_dedupes(self):
        from pipeline.streamer_vods import CSV_COLUMNS, build_dataset

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._write_video(root / "raw", "v1", [self._game()])
            dup = self._game(game_id="youtube:v2:500", video_id="v2", series_id="v2")
            self._write_video(root / "raw", "v2", [dup], upload_date="2026-12-29")
            summary = build_dataset(root / "raw", root / "external", heroes_path=self._heroes_file(root))
            csv_path = root / "external" / "youtube_streamer_games.csv"
            self.assertTrue(csv_path.is_file())
            header = csv_path.read_text(encoding="utf-8").splitlines()[0].split(",")
            self.assertEqual(header, CSV_COLUMNS)
            rows = csv_path.read_text(encoding="utf-8").splitlines()[1:]
            self.assertEqual(len(rows), 1)
            self.assertEqual(summary["gamesWritten"], 1)
            self.assertEqual(summary["duplicates"], 1)
            self.assertEqual(summary["blueWinRate"], 1.0)
            self.assertTrue(summary["csvSha256"])
            self.assertTrue((root / "external" / "youtube_streamer_summary.json").is_file())

    def test_invalid_rows_are_skipped_by_reason(self):
        from pipeline.streamer_vods import validate_game_row

        known = {f"H{i}" for i in range(1, 17)}
        self.assertEqual(validate_game_row(self._game(), known), (True, "ok"))
        self.assertEqual(
            validate_game_row(self._game(blue_bans=["H1", "H12", "H13", "H14", "H15"]), known)[1],
            "pick_and_ban",
        )
        self.assertEqual(
            validate_game_row(self._game(blue_bans=["H11", "H11", "H13", "H14", "H15"]), known)[1],
            "dup_ban",
        )
        self.assertEqual(validate_game_row(self._game(blue_win=2), known)[1], "bad_result")
        self.assertEqual(validate_game_row(self._game(date="30-12-2026"), known)[1], "bad_date")
        self.assertEqual(
            validate_game_row(self._game(red_heroes=["H5", "H7", "H8", "H9", "H10"]), known)[1],
            "pick_both",
        )

    def test_empty_raw_dir_writes_header_only(self):
        from pipeline.streamer_vods import build_dataset

        with tempfile.TemporaryDirectory() as tmp:
            summary = build_dataset(
                Path(tmp) / "raw", Path(tmp) / "external", heroes_path=self._heroes_file(tmp)
            )
            self.assertEqual(summary["gamesWritten"], 0)
            lines = (Path(tmp) / "external" / "youtube_streamer_games.csv").read_text(
                encoding="utf-8"
            ).splitlines()
            self.assertEqual(len(lines), 1)


class FakeRunner:
    def __init__(self, outputs):
        self.outputs = list(outputs)
        self.calls = []

    def __call__(self, cmd):
        import subprocess

        self.calls.append(list(cmd))
        out = self.outputs.pop(0)
        stdout, stderr, code = out if isinstance(out, tuple) else (out, b"", 0)
        if isinstance(stdout, str):
            stdout = stdout.encode()
        if isinstance(stderr, str):
            stderr = stderr.encode()
        return subprocess.CompletedProcess(cmd, code, stdout, stderr)


class AdapterTests(unittest.TestCase):
    def test_list_channel_streams_filters_short_and_parses(self):
        from pipeline.streamer_vods import list_channel_streams

        tsv = "v1\tUCabc\t9000\tMLBB Ranked Live\nv2\tUCabc\t600\tshort\nv3\tUCabc\t13000\tAnother stream\n"
        runner = FakeRunner([(tsv, "", 0)])
        res = list_channel_streams("https://www.youtube.com/channel/UCabc/streams", limit=5, runner=runner)
        self.assertEqual(res["channel_id"], "UCabc")
        self.assertEqual([e["video_id"] for e in res["entries"]], ["v1", "v3"])
        self.assertIn("--flat-playlist", runner.calls[0])
        self.assertIn("streams", runner.calls[0][-1])

    def test_fetch_meta_and_download_cache(self):
        from pipeline.streamer_vods import download_video, fetch_video_meta

        runner = FakeRunner([b"Title\t20261230\t13566\tSorman\tUCabc\n"])
        meta = fetch_video_meta("v1", runner=runner)
        self.assertEqual(meta["upload_date"], "2026-12-30")
        self.assertEqual(meta["duration_s"], 13566.0)
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            r2 = FakeRunner([])
            p = d / "video.mp4"
            p.write_bytes(b"x")
            self.assertEqual(download_video("v1", d, runner=r2), p)
            self.assertEqual(r2.calls, [])  # cached, no command run

    def test_sample_frames_uses_fixed_4s_sampling(self):
        from pipeline.streamer_vods import sample_frames

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            frames = d / "frames"
            video = d / "video.mp4"
            video.write_bytes(b"x")
            calls = []

            def runner(cmd):
                import subprocess
                from PIL import Image

                calls.append(cmd)
                frames.mkdir(parents=True, exist_ok=True)
                times = [0.0, 4.0, 8.0, 12.0]
                for i, t in enumerate(times, 1):
                    Image.new("RGB", (32, 18)).save(frames / f"frame_{i:06d}.jpg")
                info = "".join(f"[Parsed_showinfo_1] n:{i} pts_time:{t}\n" for i, t in enumerate(times))
                return subprocess.CompletedProcess(cmd, 0, b"", info.encode())

            out = sample_frames(video, frames, duration_s=100, runner=runner)
            self.assertEqual([t for t, _ in out], [0.0, 4.0, 8.0, 12.0])
            self.assertEqual(len(calls), 1)
            self.assertIn("fps=1/4", " ".join(calls[0]))

    def test_sample_frames_chunks_long_videos_with_global_timestamps(self):
        import subprocess
        import threading
        import time

        from PIL import Image

        from pipeline.streamer_vods import sample_frames

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            frames = d / "frames"
            frames.mkdir()
            (frames / "stale.jpg").write_bytes(b"old")
            video = d / "video.mp4"
            video.write_bytes(b"x")
            lock = threading.Lock()
            calls = []
            active = 0
            max_active = 0

            def runner(cmd):
                nonlocal active, max_active
                out_dir = Path(cmd[-1]).parent
                start = float(cmd[cmd.index("-ss") + 1])
                length = float(cmd[cmd.index("-t") + 1]) if "-t" in cmd else None
                with lock:
                    calls.append((start, length))
                    active += 1
                    max_active = max(max_active, active)
                time.sleep(0.05)
                times = []
                t = 0.0
                while start + t < 800.0 and (length is None or t < length):
                    times.append(t)
                    t += 4.0
                for i, t in enumerate(times, 1):
                    out_dir.mkdir(parents=True, exist_ok=True)
                    Image.new("RGB", (8, 8)).save(out_dir / f"frame_{i:06d}.jpg")
                info = "".join(
                    f"[Parsed_showinfo_1] n:{i} pts_time:{t}\n" for i, t in enumerate(times)
                )
                with lock:
                    active -= 1
                return subprocess.CompletedProcess(cmd, 0, b"", info.encode())

            out = sample_frames(video, frames, duration_s=800.0, runner=runner, sample_workers=3)
            self.assertEqual([round(t, 1) for t, _ in out], [float(t) for t in range(0, 800, 4)])
            self.assertEqual(sorted(calls, key=lambda item: item[0]), [(0, 268), (268, 268), (536, None)])
            self.assertGreaterEqual(max_active, 2)
            self.assertEqual([p.name for _, p in out], [f"frame_{i:06d}.jpg" for i in range(1, 201)])
            self.assertEqual(len(list(frames.glob("*.jpg"))), 200)
            self.assertFalse((frames / "stale.jpg").exists())
            self.assertEqual([p.name for p in d.iterdir() if p.name.startswith(".frames-")], [])

    def test_sample_frames_serial_when_sample_workers_is_one(self):
        import subprocess

        from pipeline.streamer_vods import sample_frames

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            frames = d / "frames"
            video = d / "video.mp4"
            video.write_bytes(b"x")
            calls = []

            def runner(cmd):
                calls.append(cmd)
                return subprocess.CompletedProcess(cmd, 0, b"", b"")

            sample_frames(video, frames, duration_s=800.0, runner=runner, sample_workers=1)
            self.assertEqual(len(calls), 1)
            self.assertNotIn("-ss", calls[0])
            self.assertIn("-i", calls[0])

    def test_scan_video_screens_uses_cache_and_force(self):
        from pipeline.streamer_vods import scan_video_screens

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "screens.jsonl").write_text(
                json.dumps({"t": 10.0, "screen": "draft", "words": ["Fase Ban"]}) + "\n",
                encoding="utf-8",
            )

            class Boom:
                def read_words(self, img):
                    raise AssertionError("ocr must not run when cached")

            screens = scan_video_screens(d / "video.mp4", d, Boom(), duration_s=100, force=False)
            self.assertEqual(screens[0]["screen"], "draft")

    def test_cli_bad_args_exit_code(self):
        from pipeline.streamer_vods import main

        with self.assertRaises(SystemExit) as cm:
            main(["build", "--bogus"])
        self.assertEqual(cm.exception.code, 2)


class FullFidelityTests(unittest.TestCase):
    def test_postgame_screen_classified(self):
        from pipeline.streamer_vods import classify_screen

        self.assertEqual(classify_screen(["MVP", "KDA", "Total Gold"]), "postgame")
        self.assertEqual(classify_screen(["Match Result", "Damage Dealt"]), "postgame")

    def test_ocr_lines_and_small_result_filter(self):
        from pipeline.streamer_vods import _ocr_lines_from_result, _words_from_lines

        txts = ("VICTORY", "Fase Ban", "tiny", "VICTORY")
        scores = (0.99, 0.90, 0.2, 0.95)
        boxes = (
            [[10, 20], [300, 20], [300, 120], [10, 120]],
            [[0, 0], [50, 0], [50, 15], [0, 15]],
            [[0, 0], [10, 0], [10, 10], [0, 10]],
            [[0, 0], [20, 0], [20, 10], [0, 10]],
        )
        lines = _ocr_lines_from_result(txts, scores, boxes, height=360)
        self.assertEqual(len(lines), 3)  # score 0.2 dropped
        self.assertEqual(lines[0]["text"], "VICTORY")
        self.assertEqual(lines[0]["raw"], "VICTORY")
        self.assertEqual(lines[0]["score"], 0.99)
        self.assertEqual(lines[0]["box"], [10.0, 20.0, 300.0, 120.0])
        words = _words_from_lines(lines, 360)
        self.assertEqual(words, ["VICTORY", "FASE BAN"])  # small VICTORY (10px) dropped

    def test_scan_stores_lines_frame_and_postgame(self):
        from pipeline.streamer_vods import scan_video_screens

        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            frames_dir = d / "frames"
            video = d / "video.mp4"
            video.write_bytes(b"x")
            times = [float(i * 12) for i in range(8)]

            def runner(cmd):
                import subprocess
                from PIL import Image

                if frames_dir.exists():
                    for p in frames_dir.iterdir():
                        p.unlink()
                frames_dir.mkdir(parents=True, exist_ok=True)
                for i, t in enumerate(times, 1):
                    Image.new("RGB", (32, 18)).save(frames_dir / f"frame_{i:06d}.jpg")
                info = "".join(f"[Parsed_showinfo_1] n:{i} pts_time:{t}\n" for i, t in enumerate(times))
                return subprocess.CompletedProcess(cmd, 0, b"", info.encode())

            class FakeOcr:
                def read_lines(self, image):
                    return [{"text": "MVP", "raw": "MVP", "score": 0.99, "box": [0.0, 0.0, 10.0, 10.0]}]

                def read_words(self, image):
                    return ["MVP"]

            screens = scan_video_screens(video, d, FakeOcr(), duration_s=100, runner=runner, force=True)
            self.assertEqual(len(screens), 8)
            self.assertEqual(screens[0]["screen"], "postgame")
            self.assertEqual(screens[0]["lines"][0]["text"], "MVP")
            self.assertEqual(screens[0]["frame"], "frame_000001.jpg")
            self.assertTrue((d / "screens.jsonl").is_file())

    def test_estimate_pick_orders_follows_first_seen(self):
        from pipeline.streamer_vods import (
            LAYOUT_FULL_720P,
            estimate_pick_orders,
            prepare_icon,
        )

        icons = _synthetic_icons(12)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}

        def frame_for(blue_ids, red_ids):
            return _synthetic_draft_frame(
                icons,
                templates,
                LAYOUT_FULL_720P,
                {"blue_picks": blue_ids, "red_picks": red_ids, "blue_bans": [], "red_bans": []},
            )

        session = [{"t": t} for t in (1000.0, 1010.0, 1020.0, 1030.0, 1040.0)]
        frames = {
            1000.0: frame_for([3], [6]),
            1010.0: frame_for([3, 1], [6, 7]),
            1020.0: frame_for([3, 1], [6, 7, 8]),
            1030.0: frame_for([3, 1, 2], [6, 7, 8, 9]),
            1040.0: frame_for([3, 1, 2, 4, 5], [6, 7, 8, 9, 10]),
        }
        blue_final = [f"Hero{i}" for i in (3, 1, 2, 4, 5)]
        red_final = [f"Hero{i}" for i in (6, 7, 8, 9, 10)]
        blue_order, red_order = estimate_pick_orders(
            session, lambda t: frames[t], templates, names, blue_final, red_final
        )
        self.assertEqual(blue_order, ["Hero3", "Hero1", "Hero2", "Hero4", "Hero5"])
        self.assertEqual(red_order, ["Hero6", "Hero7", "Hero8", "Hero9", "Hero10"])
        partial_blue, _ = estimate_pick_orders(
            session[:3], lambda t: frames[t], templates, names, blue_final, red_final
        )
        self.assertEqual(partial_blue, [])

    def test_extract_games_adds_full_fields_and_events(self):
        from pipeline.streamer_vods import extract_games, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 15],
            "red_bans": [16, 15, 14, 13, 12],
        }
        frame = _synthetic_draft_frame(icons, templates, __import__("pipeline.streamer_vods", fromlist=["LAYOUT_FULL_720P"]).LAYOUT_FULL_720P, assignment)
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]},
            {"t": 1050.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
            {"t": 2350.0, "screen": "postgame", "words": ["MVP", "KDA"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
        )
        g = out["games"][0]
        self.assertEqual(g["draft_start_s"], 1000.0)
        self.assertEqual(g["draft_duration_s"], 50.0)
        self.assertEqual(g["result_t"], 2300.0)
        self.assertEqual(g["result_words"], ["VICTORY"])
        self.assertEqual(g["blue_pick_order"], ["Hero1", "Hero2", "Hero3", "Hero4", "Hero5"])
        self.assertEqual(g["red_pick_order"], ["Hero6", "Hero7", "Hero8", "Hero9", "Hero10"])
        self.assertEqual(g["postgame_t"], [2350.0])
        self.assertEqual(out["events"][0]["outcome"], "game")
        self.assertTrue(out["events"][0]["ranked"])
        self.assertEqual(out["unmatched_results"], [])

    def test_unranked_event_is_recorded(self):
        from pipeline.streamer_vods import extract_games, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 15],
            "red_bans": [16, 15, 14, 13, 12],
        }
        layout = __import__("pipeline.streamer_vods", fromlist=["LAYOUT_FULL_720P"]).LAYOUT_FULL_720P
        frame = _synthetic_draft_frame(icons, templates, layout, assignment)
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Room ID"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban"]},
            {"t": 1050.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
        )
        self.assertEqual(out["events"][0]["outcome"], "unranked_or_unverified_mode")
        self.assertFalse(out["events"][0]["ranked"])
        self.assertEqual(out["events"][0]["result_t"], 2300.0)

    def test_build_serializes_extended_columns_and_archive_stats(self):
        import csv as csvmod
        from pipeline.streamer_vods import build_dataset

        builder = BuildDatasetTests()

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            game = builder._game(
                draft_start_s=1000.0,
                draft_duration_s=100.0,
                result_t=2300.0,
                blue_pick_order=["H1", "H2", "H3", "H4", "H5"],
                red_pick_order=["H6", "H7", "H8", "H9", "H10"],
                result_words=["VICTORY"],
            )
            builder._write_video(root / "raw", "v1", [game])
            payload_path = root / "raw" / "videos" / "v1" / "games.json"
            payload = json.loads(payload_path.read_text(encoding="utf-8"))
            payload.update({"ocrLines": 42, "frameFiles": 9, "videoBytes": 1234})
            payload_path.write_text(json.dumps(payload), encoding="utf-8")
            summary = build_dataset(root / "raw", root / "external", heroes_path=builder._heroes_file(root))
            with (root / "external" / "youtube_streamer_games.csv").open(newline="", encoding="utf-8") as fh:
                rows = list(csvmod.DictReader(fh))
            self.assertEqual(len(rows), 1)
            row = rows[0]
            self.assertEqual(row["draft_start_s"], "1000")
            self.assertEqual(row["draft_duration_s"], "100")
            self.assertEqual(row["result_t"], "2300")
            self.assertEqual(json.loads(row["blue_pick_order"]), ["H1", "H2", "H3", "H4", "H5"])
            self.assertEqual(json.loads(row["red_pick_order"]), ["H6", "H7", "H8", "H9", "H10"])
            # The result screen shows other players' nicknames, so its text stays out of the public file.
            self.assertNotIn("result_words", row)
            self.assertEqual(summary["ocrLines"], 42)
            self.assertEqual(summary["frameFiles"], 9)
            self.assertEqual(summary["rawVideoBytes"], 1234)


class VideoMetaCacheTests(unittest.TestCase):
    def test_get_video_meta_reuses_cached_meta_json(self):
        from pipeline.streamer_vods import get_video_meta

        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp)
            d = raw / "videos" / "v1"
            d.mkdir(parents=True)
            cached = {"video_id": "v1", "title": "T", "upload_date": "2026-12-30", "duration_s": 100.0, "channel": "Sorman", "channel_id": "UCx"}
            (d / "meta.json").write_text(json.dumps(cached), encoding="utf-8")
            runner = FakeRunner([])
            self.assertEqual(get_video_meta("v1", raw, runner=runner), cached)
            self.assertEqual(runner.calls, [])
            runner2 = FakeRunner([b"Title\t20261231\t200\tOther\tUCy\n"])
            fetched = get_video_meta("v2", raw, runner=runner2)
            self.assertEqual(fetched["upload_date"], "2026-12-31")
            self.assertTrue((raw / "videos" / "v2" / "meta.json").is_file())


class VideoRetentionTests(unittest.TestCase):
    def _meta(self):
        return {
            "video_id": "v1",
            "title": "T",
            "upload_date": "2026-12-30",
            "duration_s": 100.0,
            "channel": "Channel",
            "channel_id": "UCx",
        }

    def _out(self):
        return {
            "games": [],
            "skipped": {},
            "draft_sessions": 0,
            "result_events": 0,
            "events": [],
            "unmatched_results": [],
        }

    def test_process_video_removes_video_by_default_and_keeps_with_flag(self):
        from unittest import mock
        from pipeline.streamer_vods import process_video

        for keep in (False, True):
            with self.subTest(keep_video=keep), tempfile.TemporaryDirectory() as tmp:
                raw = Path(tmp)

                def fake_download(video_id, video_dir, runner=None, redownload=False):
                    path = Path(video_dir) / "video.mp4"
                    path.write_bytes(b"video-bytes")
                    return path

                with (
                    mock.patch("pipeline.streamer_vods.download_video", side_effect=fake_download),
                    mock.patch("pipeline.streamer_vods.scan_video_screens", return_value=[]),
                    mock.patch("pipeline.streamer_vods.extract_games", return_value=self._out()),
                ):
                    payload = process_video(
                        "v1",
                        self._meta(),
                        raw,
                        ocr=object(),
                        templates={},
                        names_by_id={},
                        known_names=set(),
                        channel_name="Channel",
                        keep_video=keep,
                    )
                video = raw / "videos" / "v1" / "video.mp4"
                self.assertEqual(video.exists(), keep)
                self.assertEqual(payload["videoBytes"], len(b"video-bytes"))
                stored = json.loads((raw / "videos" / "v1" / "games.json").read_text())
                self.assertEqual(stored["videoBytes"], len(b"video-bytes"))

    def test_process_video_reuses_cached_screens_without_redownloading(self):
        from unittest import mock
        from pipeline.streamer_vods import process_video

        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp)
            video_dir = raw / "videos" / "v1"
            (video_dir / "frames").mkdir(parents=True)
            (video_dir / "frames" / "frame_000001.jpg").write_bytes(b"jpg")
            (video_dir / "screens.jsonl").write_text(
                json.dumps({"t": 4.0, "screen": "lobby", "words": ["RANKED"], "frame": "frame_000001.jpg"}) + "\n",
                encoding="utf-8",
            )
            (video_dir / "games.json").write_text(json.dumps({"videoBytes": 4321}), encoding="utf-8")

            with (
                mock.patch("pipeline.streamer_vods.download_video", side_effect=AssertionError("must not download")),
                mock.patch("pipeline.streamer_vods.extract_games", return_value=self._out()),
            ):
                payload = process_video(
                    "v1",
                    self._meta(),
                    raw,
                    ocr=object(),
                    templates={},
                    names_by_id={},
                    known_names=set(),
                    channel_name="Channel",
                )
            self.assertEqual(payload["videoBytes"], 4321)
            self.assertFalse((video_dir / "video.mp4").exists())
            self.assertEqual(payload["screenFrames"], 1)


class VisionOcrTests(unittest.TestCase):
    def test_vision_box_conversion_and_lines(self):
        from pipeline.streamer_vods import _vision_box_to_pixels, _vision_lines_from_results

        self.assertEqual(
            _vision_box_to_pixels((0.1, 0.2, 0.5, 0.1), 1000, 500), [100.0, 350.0, 600.0, 400.0]
        )
        lines = _vision_lines_from_results(
            [("VICTORY!", 0.99, (0.1, 0.2, 0.5, 0.1)), ("low", 0.2, (0.0, 0.0, 0.1, 0.1))],
            1000,
            500,
        )
        self.assertEqual(len(lines), 1)
        self.assertEqual(lines[0]["text"], "VICTORY")
        self.assertEqual(lines[0]["box"], [100.0, 350.0, 600.0, 400.0])

    def test_make_ocr_returns_vision_on_mac_with_read_lines(self):
        import sys
        from pipeline.streamer_vods import AppleVisionOcr, make_ocr

        if sys.platform == "darwin":
            try:
                import Vision  # noqa: F401
            except Exception:
                self.skipTest("pyobjc Vision not installed")
            ocr = make_ocr()
            self.assertIsInstance(ocr, AppleVisionOcr)
            self.assertTrue(hasattr(ocr, "read_lines") and hasattr(ocr, "read_words"))
        else:
            ocr = make_ocr()
            self.assertTrue(hasattr(ocr, "read_lines") and hasattr(ocr, "read_words"))


class LoadingScreenTests(unittest.TestCase):
    def _loading_lines(self):
        # Boxes in a 640x360 sampled frame: hero-name rows at ~y 102-110 (enemy)
        # and ~y 261-270 (ally); skin/player rows sit outside those bands.
        top = ["Belerick", "Hylos", "Gusion", "Hanabi", "Cyclops"]
        bottom = ["Fredrinn", "Angela", "Karrie", "X Borg", "Valir"]
        lines = []
        for i, name in enumerate(top):
            x = 30 + i * 80
            lines.append({"text": "SKIN NAME", "raw": "Skin Name", "score": 1.0, "box": [x, 90.0, x + 40, 98.0]})
            lines.append({"text": name.upper(), "raw": name, "score": 1.0, "box": [x, 102.0, x + 40, 110.0]})
            lines.append({"text": "PLAYER", "raw": "Player", "score": 1.0, "box": [x, 113.0, x + 40, 121.0]})
        for i, name in enumerate(bottom):
            x = 200 + i * 80
            lines.append({"text": "SKIN NAME", "raw": "Skin Name", "score": 1.0, "box": [x, 243.0, x + 40, 251.0]})
            lines.append({"text": name.upper(), "raw": name, "score": 1.0, "box": [x, 261.0, x + 40, 270.0]})
            lines.append({"text": "H31Y YT SORM", "raw": "H31Y YT Sorman", "score": 1.0, "box": [x, 272.0, x + 40, 280.0]})
        return lines

    def test_parse_loading_picks_reads_both_rows_and_ignores_skins_and_players(self):
        from pipeline.streamer_vods import parse_loading_picks

        known = {
            "Belerick", "Hylos", "Gusion", "Hanabi", "Cyclops",
            "Fredrinn", "Angela", "Karrie", "X.Borg", "Valir",
        }
        picks = parse_loading_picks(self._loading_lines(), 360, known)
        self.assertIsNotNone(picks)
        top, bottom = picks
        self.assertEqual(top, ["Belerick", "Hylos", "Gusion", "Hanabi", "Cyclops"])
        self.assertEqual(bottom, ["Fredrinn", "Angela", "Karrie", "X.Borg", "Valir"])

    def _shifted_loading_lines(
        self,
        top_rel,
        bottom_rel,
        top_players=None,
        bottom_players=None,
        width=854.0,
        height=480.0,
    ):
        top = ["Yu Zhong", "Kaja", "Dori", "Fanny", "Moskov"]
        bottom = ["Lapu-Lapu", "Julian", "Pharsa", "Layla", "Tigreal"]
        top_players = top_players or [f"TOP{i}" for i in range(5)]
        bottom_players = bottom_players or [f"BOT{i}" for i in range(5)]
        lines = []
        for names, players, rel, x_start, step in (
            (top, top_players, top_rel, 60.0, 150.0),
            (bottom, bottom_players, bottom_rel, 260.0, 110.0),
        ):
            cy = rel * height
            for i, (name, player) in enumerate(zip(names, players)):
                x = x_start + i * step
                lines.append({"text": "SKIN", "raw": "Skin", "score": 1.0, "box": [x, cy - 22, x + 60, cy - 12]})
                lines.append({"text": name.upper(), "raw": name, "score": 1.0, "box": [x, cy - 6, x + 50, cy + 6]})
                lines.append({"text": player.upper(), "raw": player, "score": 1.0, "box": [x, cy + 12, x + 50, cy + 22]})
        return lines

    def test_parse_loading_picks_accepts_soloz_and_makdi_row_positions(self):
        from pipeline.streamer_vods import parse_loading_picks

        known = {"Yu Zhong", "Kaja", "Dori", "Fanny", "Moskov", "Lapu-Lapu", "Julian", "Pharsa", "Layla", "Tigreal"}
        for top_rel, bottom_rel in ((0.304, 0.766), (0.345, 0.777)):
            picks = parse_loading_picks(self._shifted_loading_lines(top_rel, bottom_rel), 480, known, width=854)
            self.assertIsNotNone(picks, (top_rel, bottom_rel))
            self.assertEqual(picks[0], ["Yu Zhong", "Kaja", "Dori", "Fanny", "Moskov"])
            self.assertEqual(picks[1], ["Lapu-Lapu", "Julian", "Pharsa", "Layla", "Tigreal"])

    def test_find_loading_picks_handles_delayed_shifted_loading_screen(self):
        from pipeline.streamer_vods import find_loading_picks

        known = {"Yu Zhong", "Kaja", "Dori", "Fanny", "Moskov", "Lapu-Lapu", "Julian", "Pharsa", "Layla", "Tigreal"}
        lines = self._shifted_loading_lines(
            0.345,
            0.777,
            top_players=["PAK JABIT", "SITI ARQYY", "RATAKIEE", "KYOYO", "6AJ2"],
            bottom_players=["7GL MAKDY", "NXT O KING", "NXT 35283", "OL WOLFY", "HWAVEN"],
        )
        # MAKDI loading screens can appear ~148 s after the draft ends.
        frame = {"t": 504.0, "screen": "other", "words": [], "lines": lines, "size": [854, 480]}
        found = find_loading_picks(
            [frame],
            376.0,
            known,
            draft_words=["7GL MAKDY", "NXT O KING", "NXT 35283", "OL WOLFY", "HWAVEN"],
        )
        self.assertIsNotNone(found)
        blue, red, t = found
        self.assertEqual(blue, ["Lapu-Lapu", "Julian", "Pharsa", "Layla", "Tigreal"])
        self.assertEqual(red, ["Yu Zhong", "Kaja", "Dori", "Fanny", "Moskov"])
        self.assertEqual(t, 504.0)

    def test_find_loading_picks_window_and_size(self):
        from pipeline.streamer_vods import find_loading_picks

        known = {
            "Belerick", "Hylos", "Gusion", "Hanabi", "Cyclops",
            "Fredrinn", "Angela", "Karrie", "X.Borg", "Valir",
        }
        good = {"t": 410.0, "screen": "other", "words": [], "lines": self._loading_lines(), "size": [640, 360]}
        before = {"t": 200.0, "screen": "other", "words": [], "lines": self._loading_lines(), "size": [640, 360]}
        too_late = {"t": 520.0, "screen": "other", "words": [], "lines": self._loading_lines(), "size": [640, 360]}
        found = find_loading_picks(
            [before, good, too_late], 371.0, known,
            draft_words=["H31Y YT SORM", "ALLYNAMEA", "ALLY B C D", "ALLY C D E F", "ALLYNAMED"],
        )
        self.assertIsNotNone(found)
        blue, red, t = found
        self.assertEqual(blue, ["Fredrinn", "Angela", "Karrie", "X.Borg", "Valir"])
        self.assertEqual(red, ["Belerick", "Hylos", "Gusion", "Hanabi", "Cyclops"])
        self.assertEqual(t, 410.0)

    def test_extract_games_uses_loading_picks_when_icon_picks_are_blank(self):
        from pipeline.streamer_vods import extract_games

        from pipeline.streamer_vods import LAYOUT_FULL_720P, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        # Draft frame has bans only (pick slots blank), so only the loading screen can give picks.
        assignment = {"blue_bans": [11, 12, 13, 14, 15], "red_bans": [16, 15, 14, 13, 12]}
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        loading_lines = []
        for i, name in enumerate(["Hero6", "Hero7", "Hero8", "Hero9", "Hero10"]):
            x = 30 + i * 80
            loading_lines.append({"text": name.upper(), "raw": name, "score": 1.0, "box": [x, 102.0, x + 40, 110.0]})
        for i, name in enumerate(["Hero1", "Hero2", "Hero3", "Hero4", "Hero5"]):
            x = 200 + i * 80
            loading_lines.append({"text": name.upper(), "raw": name, "score": 1.0, "box": [x, 261.0, x + 40, 270.0]})
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]},
            {"t": 1050.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 1080.0, "screen": "other", "words": [], "lines": loading_lines, "size": [640, 360]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
        )
        self.assertEqual(len(out["games"]), 1, out)
        g = out["games"][0]
        self.assertEqual(g["blue_heroes"], ["Hero1", "Hero2", "Hero3", "Hero4", "Hero5"])
        self.assertEqual(g["red_heroes"], ["Hero6", "Hero7", "Hero8", "Hero9", "Hero10"])
        self.assertEqual(g["blue_bans"], ["Hero11", "Hero12", "Hero13", "Hero14", "Hero15"])
        self.assertEqual(g["picks_source"], "loading_ocr")
        self.assertEqual(g["loading_t"], 1080.0)


class LoadingLayoutVariantsTests(unittest.TestCase):
    def test_english_draft_phrases_and_all_tab(self):
        from pipeline.streamer_vods import classify_screen

        self.assertEqual(
            classify_screen(["ALLY TEAM PICK", "ALL", "TANK", "FIGHTER", "ASSASSIN", "MARKSMAN", "MAGE", "SUPPORT"]),
            "draft",
        )
        self.assertEqual(
            classify_screen(["ENEMY TEAM PICK", "ALL", "TANK", "FIGHTER", "ASSASSIN", "MARKSMAN", "MAGE", "SUPPORT"]),
            "draft",
        )

    def _hikari_lines(self):
        # 854x480 loading screen: top row ally (RZ party), bottom row enemy.
        lines = []
        top = ["Aulus", "Claude", "Valir", "Lukas", "Kalea"]
        top_players = ["RZ MATEONE", "RZ Hikari", "RZ MATETWO", "MATETHREE", "AMG Raph"]
        for i, (hero, player) in enumerate(zip(top, top_players)):
            x = 40 + i * 105
            lines.append({"text": "SKIN", "raw": "Skin", "score": 1.0, "box": [x, 118.0, x + 50, 128.0]})
            lines.append({"text": hero.upper(), "raw": hero, "score": 1.0, "box": [x, 132.0, x + 40, 142.0]})
            lines.append({"text": player.upper(), "raw": player, "score": 1.0, "box": [x, 144.0, x + 50, 156.0]})
        bottom = ["Arlott", "Edith", "Suyou", "Natan", "Chang'e"]
        bottom_players = ["MR Louis", "Man of God", "Koteen", "Alcest", "Sandy"]
        for i, (hero, player) in enumerate(zip(bottom, bottom_players)):
            x = 280 + i * 105
            lines.append({"text": "SKIN", "raw": "Skin", "score": 1.0, "box": [x, 320.0, x + 50, 330.0]})
            lines.append({"text": hero.upper(), "raw": hero, "score": 1.0, "box": [x, 332.0, x + 40, 342.0]})
            lines.append({"text": player.upper(), "raw": player, "score": 1.0, "box": [x, 346.0, x + 50, 358.0]})
        return lines

    def test_parse_hikari_band_and_ally_row_top(self):
        from pipeline.streamer_vods import choose_ally_row, parse_loading_picks

        known = {"Aulus", "Claude", "Valir", "Lukas", "Kalea", "Arlott", "Edith", "Suyou", "Natan", "Chang'e"}
        lines = self._hikari_lines()
        parsed = parse_loading_picks(lines, 480, known)
        self.assertIsNotNone(parsed)
        top, bottom = parsed
        self.assertEqual(top, ["Aulus", "Claude", "Valir", "Lukas", "Kalea"])
        self.assertEqual(bottom, ["Arlott", "Edith", "Suyou", "Natan", "Chang'e"])
        draft_words = ["RZ MATEONE", "RZ HIKARI", "MATETHREE", "RZ MATETWO", "MATE FOUR LONG NAM", "ENEMY TEAM PICK"]
        self.assertEqual(choose_ally_row(draft_words, lines, 480, known), "top")
        sorman_words = ["H31Y YT SORM", "ALLYNAMEA", "ALLY B C D", "ALLY C D E F", "ALLYNAMED", "PLAYER 1"]
        self.assertEqual(choose_ally_row(sorman_words, lines, 480, known), "bottom")

    def test_find_loading_picks_maps_top_row_to_blue_when_ally_names_are_top(self):
        from pipeline.streamer_vods import find_loading_picks

        known = {"Aulus", "Claude", "Valir", "Lukas", "Kalea", "Arlott", "Edith", "Suyou", "Natan", "Chang'e"}
        frame = {"t": 1560.0, "screen": "other", "words": [], "lines": self._hikari_lines(), "size": [854, 480]}
        found = find_loading_picks(
            [frame], 1511.0, known,
            draft_words=["RZ MATEONE", "RZ HIKARI", "MATETHREE", "RZ MATETWO", "MATE FOUR LONG NAML"],
        )
        self.assertIsNotNone(found)
        blue, red, t = found
        self.assertEqual(blue, ["Aulus", "Claude", "Valir", "Lukas", "Kalea"])
        self.assertEqual(red, ["Arlott", "Edith", "Suyou", "Natan", "Chang'e"])
        self.assertEqual(t, 1560.0)

    def test_find_loading_picks_retries_at_2x_with_ocr_when_names_missing(self):
        from pipeline.streamer_vods import find_loading_picks

        known = {"Aulus", "Claude", "Valir", "Lukas", "Kalea", "Arlott", "Edith", "Suyou", "Natan", "Chang'e"}
        with tempfile.TemporaryDirectory() as tmp:
            frames_dir = Path(tmp)
            from PIL import Image

            Image.new("RGB", (32, 18)).save(frames_dir / "frame_000001.jpg")
            # Native frame has no readable hero names; the 2x OCR pass returns all ten.
            native_lines = [
                {"text": "TIP VALIR", "raw": "Tip Valir", "score": 1.0, "box": [2.0, 5.0, 10.0, 6.0]},
                {"text": "PLAYER", "raw": "Player", "score": 1.0, "box": [12.0, 5.0, 20.0, 6.0]},
                {"text": "START", "raw": "Start", "score": 1.0, "box": [20.0, 5.0, 28.0, 6.0]},
            ]
            frame = {
                "t": 1560.0,
                "screen": "other",
                "words": ["TIP VALIR", "PLAYER", "START"],
                "lines": native_lines,
                "frame": "frame_000001.jpg",
                "size": [32, 18],
            }
            full_2x = []
            # 2x image is 64x36: top hero row mid ~10.3, bottom mid ~26.5.
            for i, name in enumerate(["AULUS", "CLAUDE", "VALIR", "LUKAS", "KALEA"]):
                x = 2 + i * 5
                full_2x.append({"text": name, "raw": name, "score": 1.0, "box": [x, 9.0, x + 4, 11.5]})
            for i, name in enumerate(["ARLOTT", "EDITH", "SUYOU", "NATAN", "CHANG E"]):
                x = 28 + i * 5
                full_2x.append({"text": name, "raw": name, "score": 1.0, "box": [x, 25.0, x + 4, 28.0]})

            class FakeOcr:
                def read_lines(self, image):
                    return full_2x

            found = find_loading_picks(
                [frame], 1511.0, known,
                draft_words=["H31Y YT SORM", "ALLYNAMEA", "ALLY B", "ALLY C", "ALLYNAMED"],
                ocr=FakeOcr(), frames_dir=frames_dir,
            )
            self.assertIsNotNone(found)
            blue, red, _ = found
            self.assertEqual(blue, ["Arlott", "Edith", "Suyou", "Natan", "Chang'e"])
            self.assertEqual(red, ["Aulus", "Claude", "Valir", "Lukas", "Kalea"])


class DagonVariantsTests(unittest.TestCase):
    def test_parse_loading_picks_fuzzy_matches_ocr_typos(self):
        from pipeline.streamer_vods import parse_loading_picks

        known = {"Valir", "Natan", "Angela", "Zilong", "Roger", "Minotaur", "Selena", "Layla", "Jawhead", "Karina", "Clint"}
        lines = []
        top = ["VALIT", "NATAN", "ANGELA", "ZIONG", "ROGER"]  # OCR typos for Valir, Zilong
        for i, name in enumerate(top):
            x = 80 + i * 160
            lines.append({"text": name, "raw": name, "score": 1.0, "box": [x, 132.0, x + 40, 142.0]})
        bottom = ["MINOTAUR", "SELENA", "LAYLA", "JAWHEAD", "KARINA"]
        for i, name in enumerate(bottom):
            x = 400 + i * 160
            lines.append({"text": name, "raw": name, "score": 1.0, "box": [x, 332.0, x + 40, 342.0]})
        # skin name inside the bottom band must not be accepted as a hero
        lines.append({"text": "TAURUS", "raw": "Taurus", "score": 1.0, "box": [410.0, 320.0, 460.0, 330.0]})
        parsed = parse_loading_picks(lines, 480, known)
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed[0], ["Valir", "Natan", "Angela", "Zilong", "Roger"])
        self.assertEqual(parsed[1], ["Minotaur", "Selena", "Layla", "Jawhead", "Karina"])
        from pipeline.streamer_vods import resolve_hero_text

        self.assertEqual(resolve_hero_text("VAIR", known), "Valir")
        self.assertEqual(resolve_hero_text("CINT", known), "Clint")
        # ambiguous two-edit typos stay unresolved instead of guessing
        self.assertIsNone(resolve_hero_text("YAIR", known | {"Yin"}))

    def test_verify_ranked_accepts_lobby_ranked_mode_label(self):
        from pipeline.streamer_vods import verify_ranked

        def f(t, screen, words):
            return {"t": float(t), "screen": screen, "words": list(words)}

        session = [f(1000, "draft", ["Fase Ban"]), f(1100, "draft", ["Timmu Memilih"])]
        result = [f(2200, "result", ["VICTORY"])]
        lobby = [f(900, "lobby", ["MODE", "RANKED", "RETURN TO LOBBY"])]
        self.assertEqual(verify_ranked(lobby, session, result), (True, "lobby_ranked_mode"))
        lobby_badge = [f(900, "lobby", ["Mulai Game", "Rank 10 ★ Mythic"])]
        self.assertEqual(verify_ranked(lobby_badge, session, result), (True, "lobby_rank_badge"))

    def test_result_events_merge_across_mvp_gap_in_extract_games(self):
        from pipeline.streamer_vods import extract_games, LAYOUT_FULL_720P, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        frame = _synthetic_draft_frame(
            icons, templates, LAYOUT_FULL_720P,
            {"blue_picks": [1, 2, 3, 4, 5], "red_picks": [6, 7, 8, 9, 10],
             "blue_bans": [11, 12, 13, 14, 15], "red_bans": [16, 15, 14, 13, 12]},
        )
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["MODE", "RANKED"]},
            {"t": 1000.0, "screen": "draft", "words": ["ALLY TEAM PICK", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]},
            {"t": 1050.0, "screen": "draft", "words": ["ENEMY TEAM PICK"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
            {"t": 2384.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens, {"upload_date": "2026-12-30", "channel_id": "UCxxx"}, "Dagon", "vid",
            lambda t: frame, templates, names, {f"Hero{i}" for i in range(1, 17)},
        )
        self.assertEqual(len(out["games"]), 1, out)
        self.assertEqual(out["result_events"], 1)
        self.assertEqual(out["unmatched_results"], [])
        self.assertEqual(out["games"][0]["ranked_evidence"], "lobby_ranked_mode+placeholders")


class LayoutDetectionTests(unittest.TestCase):
    def test_detect_layout_selects_the_matching_ui_scale(self):
        from pipeline.streamer_vods import (
            LAYOUT_COMPACT_480P,
            LAYOUT_FULL_720P,
            detect_layout,
            prepare_icon,
        )

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {"blue_bans": [11, 12, 13, 14, 15], "red_bans": [16, 15, 14, 13, 12]}
        full = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        compact = _synthetic_draft_frame(icons, templates, LAYOUT_COMPACT_480P, assignment)
        self.assertIs(detect_layout(full, templates, names), LAYOUT_FULL_720P)
        self.assertIs(detect_layout(compact, templates, names), LAYOUT_COMPACT_480P)

    def test_low_resolution_frames_do_not_accept_ban_slots(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, extract_slots, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {"blue_bans": [11, 12, 13, 14, 15], "red_bans": [16, 15, 14, 13, 12]}
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment, size=(640, 360))
        slots = extract_slots(frame, templates, names)
        self.assertFalse(
            any(s["accepted"] for key in ("blue_bans", "red_bans") for s in slots[key])
        )

    def test_detect_layout_selects_wide_and_shifted_ban_layouts(self):
        from pipeline.streamer_vods import (
            LAYOUT_COMPACT_480P,
            LAYOUT_DJY_480P,
            LAYOUT_FREDO_480P,
            LAYOUT_FULL_720P,
            LAYOUT_SHIFTED_3BAN,
            LAYOUT_SHIFTED_480P,
            LAYOUT_WIDE_3BAN,
            LAYOUT_WIDE_480P,
            detect_layout,
            prepare_icon,
        )

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 15],
            "red_bans": [16, 15, 14, 13, 12],
        }
        for layout, size in (
            (LAYOUT_FULL_720P, (1280, 720)),
            (LAYOUT_COMPACT_480P, (854, 480)),
            (LAYOUT_WIDE_480P, (854, 480)),
            (LAYOUT_SHIFTED_480P, (854, 480)),
            (LAYOUT_SHIFTED_3BAN, (854, 480)),
            (LAYOUT_WIDE_3BAN, (854, 480)),
            (LAYOUT_DJY_480P, (854, 480)),
            (LAYOUT_FREDO_480P, (854, 480)),
        ):
            frame = _synthetic_draft_frame(icons, templates, layout, assignment, size=size)
            self.assertIs(detect_layout(frame, templates, names), layout)


class LoadingRowClusteringTests(unittest.TestCase):
    def test_parse_loading_picks_ignores_skin_row_fuzzy_collision(self):
        from pipeline.streamer_vods import parse_loading_picks

        known = {
            "Valir", "Natan", "Angela", "Zilong", "Roger",
            "Minotaur", "Selena", "Layla", "Jawhead", "Karina", "Aulus",
        }
        height, width = 720.0, 1280.0
        lines = [{"text": "TAURUS", "box": [409.0, 0.686 * height - 10, 463.0, 0.686 * height + 10], "score": 1.0}]
        for i, name in enumerate(["VALIR", "NATAN", "ANGELA", "ZIONG", "ROGER"]):
            x = 104.0 + i * 158.0
            lines.append({"text": name, "box": [x - 20, 0.286 * height - 10, x + 20, 0.286 * height + 10], "score": 1.0})
        for i, name in enumerate(["MINOTAUR", "SELENA", "LAYLA", "JAWHEAD", "KARINA"]):
            x = 439.0 + i * 158.0
            lines.append({"text": name, "box": [x - 20, 0.714 * height - 10, x + 20, 0.714 * height + 10], "score": 1.0})
        parsed = parse_loading_picks(lines, height, known, width=width)
        self.assertEqual(
            parsed,
            (
                ["Valir", "Natan", "Angela", "Zilong", "Roger"],
                ["Minotaur", "Selena", "Layla", "Jawhead", "Karina"],
            ),
        )


class AllyRowDetectionTests(unittest.TestCase):
    def test_choose_ally_row_ignores_chat_overlay_tokens(self):
        from pipeline.streamer_vods import choose_ally_row

        draft_words = [
            "MYA MYLES",
            "8K JAYISCT",
            "ABC NAMEEE",
            "SHORT LIVE",
            "PLAYER 1",
        ]

        def line(text, rel):
            return {"text": text, "box": [80.0, rel * 720 - 8, 240.0, rel * 720 + 8]}

        lines = [
            line("TO MYLES", 0.314),
            line("AYA NAMEEE", 0.315),
            line("8K JAYISCT", 0.313),
            line("ROYALBOY", 0.743),
            line("MURAA", 0.743),
            line("SHORT LIVE ON KARO", 0.91),
        ]
        self.assertEqual(
            choose_ally_row(draft_words, lines, 720.0, {"Moskov"}, top_rel=0.286, bottom_rel=0.714),
            "top",
        )
        # Without row positions the chat overlay still must not flip a real name match.
        self.assertEqual(choose_ally_row(draft_words, lines, 720.0, {"Moskov"}), "top")

    def test_draft_ally_tokens_reads_left_column_only(self):
        from pipeline.streamer_vods import draft_ally_tokens

        session = [
            {
                "t": 10.0,
                "size": [1000, 500],
                "lines": [
                    {"text": "H31Y SORMAN", "box": [40.0, 100.0, 180.0, 120.0]},
                    {"text": "FREDRINN", "box": [60.0, 150.0, 140.0, 170.0]},
                    {"text": "PLAYER 1", "box": [820.0, 100.0, 900.0, 120.0]},
                    {"text": "ENEMYNAME", "box": [800.0, 150.0, 940.0, 170.0]},
                ],
            }
        ]
        tokens = draft_ally_tokens(session, {"Fredrinn"})
        self.assertIn("SORMAN", tokens)
        self.assertNotIn("PLAYER", tokens)
        self.assertNotIn("FREDRINN", tokens)
        self.assertNotIn("ENEMYNAME", tokens)


class SpeedOptimizationTests(unittest.TestCase):
    def test_cached_frame_loader_reads_saved_frame_and_falls_back(self):
        import numpy as np
        from PIL import Image
        from pipeline.streamer_vods import cached_frame_loader

        with tempfile.TemporaryDirectory() as tmp:
            frames_dir = Path(tmp)
            Image.new("RGB", (8, 6), (10, 20, 30)).save(frames_dir / "frame_000001.jpg")
            screens = [{"t": 10.0, "frame": "frame_000001.jpg"}]
            fallback_calls = []

            def fallback(t):
                fallback_calls.append(t)
                return np.full((6, 8, 3), 7, dtype=np.uint8)

            loader = cached_frame_loader(screens, frames_dir, fallback=fallback)
            arr = loader(10.0)
            self.assertEqual(tuple(arr.shape), (6, 8, 3))
            self.assertEqual(fallback_calls, [])
            far = loader(20.0)
            self.assertEqual(fallback_calls, [20.0])
            self.assertEqual(int(far[0, 0, 0]), 7)
            with self.assertRaises(FileNotFoundError):
                cached_frame_loader(screens, frames_dir)(30.0)

    def test_find_loading_picks_caches_2x_ocr_and_skips_setup_screens(self):
        from PIL import Image
        from pipeline.streamer_vods import find_loading_picks

        known = {"Aulus", "Claude", "Valir", "Lukas", "Kalea", "Arlott", "Edith", "Suyou", "Natan", "Chang'e"}
        with tempfile.TemporaryDirectory() as tmp:
            frames_dir = Path(tmp)
            Image.new("RGB", (32, 18)).save(frames_dir / "frame_000001.jpg")
            Image.new("RGB", (32, 18)).save(frames_dir / "frame_000002.jpg")
            native_lines = [
                {"text": "TIP VALIR", "raw": "Tip Valir", "score": 1.0, "box": [2.0, 5.0, 10.0, 6.0]},
                {"text": "PLAYER", "raw": "Player", "score": 1.0, "box": [12.0, 5.0, 20.0, 6.0]},
                {"text": "START", "raw": "Start", "score": 1.0, "box": [20.0, 5.0, 28.0, 6.0]},
            ]
            setup_frame = {
                "t": 1556.0,
                "screen": "other",
                "words": ["BATTLE SETUP", "MY SETUPS", "PRO SETUPS"],
                "lines": native_lines,
                "frame": "frame_000002.jpg",
                "size": [32, 18],
            }
            loading_frame = {
                "t": 1560.0,
                "screen": "other",
                "words": ["TIP VALIR", "PLAYER", "START"],
                "lines": native_lines,
                "frame": "frame_000001.jpg",
                "size": [32, 18],
            }
            full_2x = []
            for i, name in enumerate(["AULUS", "CLAUDE", "VALIR", "LUKAS", "KALEA"]):
                x = 2 + i * 5
                full_2x.append({"text": name, "raw": name, "score": 1.0, "box": [x, 9.0, x + 4, 11.5]})
            for i, name in enumerate(["ARLOTT", "EDITH", "SUYOU", "NATAN", "CHANG E"]):
                x = 28 + i * 5
                full_2x.append({"text": name, "raw": name, "score": 1.0, "box": [x, 25.0, x + 4, 28.0]})
            calls = []

            class FakeOcr:
                def read_lines(self, image):
                    calls.append(1)
                    return full_2x

            cache = {}
            found = find_loading_picks(
                [setup_frame, loading_frame],
                1511.0,
                known,
                ocr=FakeOcr(),
                frames_dir=frames_dir,
                ocr_2x_cache=cache,
            )
            self.assertIsNotNone(found)
            self.assertEqual(len(calls), 1)
            self.assertIn("frame_000001.jpg", cache)
            self.assertNotIn("frame_000002.jpg", cache)
            found2 = find_loading_picks(
                [setup_frame, loading_frame],
                1511.0,
                known,
                ocr=FakeOcr(),
                frames_dir=frames_dir,
                ocr_2x_cache=cache,
            )
            self.assertEqual(found2, found)
            self.assertEqual(len(calls), 1)

    def test_extract_games_can_skip_pick_order_estimation(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, extract_games, prepare_icon

        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        frame = _synthetic_draft_frame(
            icons,
            templates,
            LAYOUT_FULL_720P,
            {
                "blue_picks": [1, 2, 3, 4, 5],
                "red_picks": [6, 7, 8, 9, 10],
                "blue_bans": [11, 12, 13, 14, 15],
                "red_bans": [16, 15, 14, 13, 12],
            },
        )
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]},
            {"t": 1050.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(
            screens,
            {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
            "Sorman",
            "vid",
            lambda t: frame,
            templates,
            names,
            {f"Hero{i}" for i in range(1, 17)},
            estimate_orders=False,
        )
        game = out["games"][0]
        self.assertEqual(game["blue_pick_order"], [])
        self.assertEqual(game["red_pick_order"], [])
        self.assertEqual(game["blue_heroes"], ["Hero1", "Hero2", "Hero3", "Hero4", "Hero5"])

    def test_ocr_worker_defaults_and_vision_config(self):
        from pipeline.streamer_vods import AppleVisionOcr, _resolve_ocr_workers

        self.assertEqual(_resolve_ocr_workers(1), 1)
        self.assertEqual(_resolve_ocr_workers(4), 4)
        self.assertGreaterEqual(_resolve_ocr_workers(0), 1)
        ocr = AppleVisionOcr()
        self.assertEqual(
            ocr.config(),
            {"languages": ("en-US",), "use_language_correction": True},
        )
        self.assertIn("corr1", ocr.cache_tag)
