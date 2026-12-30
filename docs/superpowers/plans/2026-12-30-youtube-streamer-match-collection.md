# YouTube Streamer Match Collection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collect ranked MLBB drafts (picks, bans, winner) from streamers' YouTube past streams and write `data/external/youtube_streamer_games.csv` + summary.

**Architecture:** New `pipeline/streamer_vods.py` (pure classification/grouping/matching/validation/build functions + thin subprocess/OCR adapters + CLI). `yt-dlp` lists/downloads low-res video, `ffmpeg` samples keyframes, RapidOCR classifies screens, Rone portraits are matched against fixed slot rectangles; only ranked-verified drafts with a result are written. Raw video/cache lives under git-ignored `data/raw/youtube/`.

**Tech Stack:** Python 3.12+ (local venv 3.14), numpy, Pillow, rapidocr + onnxruntime, yt-dlp + ffmpeg (system tools), unittest.

**Spec:** `docs/superpowers/specs/2026-12-30-youtube-streamer-match-collection-design.md`

## Global Constraints

- Only matches verified as ranked are kept (lobby rank indicator within 10 min before the draft, or post-result rank/MMR signal within 3 min; `Player 1..5` placeholders are corroboration only); everything else is dropped as `unranked_or_unverified_mode`.
- Raw video, frames, OCR dumps and review images stay under `data/raw/youtube/` (already git-ignored). Committed outputs are only the CSV, summary, docs and code/tests (no copyrighted frames in tests; use synthetic images).
- Do not change `pipeline/build_dataset.py`, `pipeline/external_data.py`, the Ranked lens or training code.
- Unit tests are offline: no network, no yt-dlp/ffmpeg/video files; inject fakes. Existing Python and Node suites must stay green.
- `pipeline/requirements.txt` gains `onnxruntime`, `rapidocr`, `Pillow` (opencv-python-headless comes with rapidocr); numpy is already required. Code must run on Python 3.12 (CI) and 3.14 (local).
- Blue = left/ally side (streamer's team); VICTORY → `blue_win=1`, DEFEAT → `blue_win=0`. `date` = video upload date (`YYYY-MM-DD`).
- CSV columns in this exact order (Task 10 appends the six full-fidelity columns):
  `game_id, source, date, blue_team, red_team, blue_heroes, red_heroes, blue_bans, red_bans, blue_win, tournament, tier, page, series_id, game_number, duration_seconds, best_of, map_name, source_url, channel, channel_id, video_id, timestamp_s, mode, ranked_evidence, bans_complete, match_confidence, draft_start_s, draft_duration_s, result_t, blue_pick_order, red_pick_order, result_words`
- Accuracy gate: every extracted game in the first (Sorman) VOD hand-checked, 100% correct on picks/bans/winner/mode before moving on; then 10 random games per later channel all 100% correct; recall reported, not gated.
- Local macOS commands use `.venv/bin/python`; repo `npm` scripts keep the existing Windows `.venv\Scripts\python` convention (document the macOS equivalent).

## Review Focus

1. **Result/draft mispairing** — a VICTORY/DEFEAT frame from another match or an orphan result must never attach to the wrong draft; only the latest unpaired draft ending 2–45 min before a result event pairs, mixed/orphan results are counted and dropped.
2. **Unranked/custom draft accepted** — a perfect draft with no ranked lobby evidence (or only a custom-room lobby) must be dropped, not written as `tournament=Ranked`.
3. **OCR noise** — lowercase/punctuated/spaced OCR text must classify the same as clean text; unrelated text must be `other`.
4. **Conflicting/occluded slots** — a frame with duplicate picks, picks on both sides, or a ban colliding with a pick must not produce a schema-invalid row; conflicting bans are dropped (`bans_complete=false`) and invalid picks reject the candidate frame.
5. **Ambiguous hero icon** — a low-confidence or runner-up-close match must be rejected rather than guessed, falling back to an earlier candidate frame or dropping the draft.

---

### Task 1: Environment, dependencies and npm script

**Files:**
- Modify: `pipeline/requirements.txt`
- Modify: `package.json`

**Interfaces:**
- Produces: working `.venv` with numpy, scipy, requests, onnxruntime, rapidocr, Pillow; `npm run data:streams` mapped to `pipeline.streamer_vods`.

- [ ] **Step 1: Add dependencies**

Append to `pipeline/requirements.txt`:
```
onnxruntime>=1.20
rapidocr>=3.0
Pillow>=10
```

- [ ] **Step 2: Add npm script**

In `package.json` `"scripts"`, add:
```json
"data:streams": ".venv\\Scripts\\python -m pipeline.streamer_vods"
```

- [ ] **Step 3: Create the local venv and install**

Run:
```bash
/opt/homebrew/bin/python3.14 -m venv .venv
.venv/bin/python -m pip install -U pip
.venv/bin/python -m pip install -r pipeline/requirements.txt
```
Expected: install succeeds; `.venv/bin/python -c "import numpy, PIL, onnxruntime, rapidocr"` prints nothing and exits 0.

- [ ] **Step 4: Existing suite still passes**

Run: `.venv/bin/python -m unittest discover -s pipeline/tests`
Expected: all existing tests pass (model-dependent tests may skip/fail only if LFS weights are absent — record the baseline output; do not change unrelated tests).

- [ ] **Step 5: Commit**

```bash
git add pipeline/requirements.txt package.json
git commit -m "build: add streamer-vods dependencies and data:streams script"
```

---

### Task 2: Screen classification, session/result pairing, ranked verification

**Files:**
- Create: `pipeline/streamer_vods.py`
- Create: `pipeline/tests/test_streamer_vods.py`

**Interfaces:**
- Test module header: `import json`, `import tempfile`, `import unittest`, `from pathlib import Path`.
- Frame dict: `{"t": float, "screen": str, "words": list[str]}`
- `classify_screen(words: list[str]) -> str` → `"result" | "draft" | "lobby" | "other"` (priority in that order).
- `group_events(screens: list[dict], screen: str, max_gap_s: float = 60.0) -> list[list[dict]]` — filter frames with that screen, split when consecutive `t` gap > `max_gap_s`.
- `pair_drafts_with_results(sessions: list[list[dict]], results: list[list[dict]], min_gap_s: float = 120.0, max_gap_s: float = 2700.0) -> list[dict]` — each `{"session": [...], "result": [...], "start_s": float, "end_s": float, "result_s": float, "blue_win": int}`. For each result event (sorted by first frame `t`), take the latest unpaired session with `session[-1]["t"] <= result[0]["t"]` and `min_gap_s <= result[0]["t"] - session[-1]["t"] <= max_gap_s`; `blue_win` from the last result frame whose words contain VICTORY (1) or DEFEAT (0).
- `verify_ranked(screens: list[dict], session: list[dict], result: list[dict]) -> tuple[bool, str]` — evidence codes `"lobby_rank_badge"`, `"post_result_rank"`, each with `"+placeholders"` appended when the draft session's words contain all of `PLAYER 1`..`PLAYER 5` (case-insensitive substring). Lobby window: frames with `screen == "lobby"` and `session[0]["t"] - 600 <= t < session[0]["t"]`; accepted when their words match a rank tier token (`MYTHIC|IMMORTAL|LEGEND|EPIC|GRANDMASTER|MASTER|ELITE|WARRIOR|GLORY|HONOR` as whole words) or `RANK <n>` / `<n> STAR` / `<n> ★` / `MMR`. Fallback: lobby frames with `result[-1]["t"] <= t <= result[-1]["t"] + 180` matching the same rank signal. Else `(False, "")`.

Constants pinned in the module: `RESULT_TOKENS = ("VICTORY", "DEFEAT")`, `DRAFT_PHRASES = ("FASE BAN", "TIM LAWAN MEMILIH", "TIMMU MEMILIH", "MUSUH MEMILIH", "HARUS BAN", "PERLIHATKAN DAHULU", "BAN PHASE", "ENEMY IS PICKING", "YOUR TEAM IS PICKING")`, `GRID_TABS = ("SEMUA","TANK","FIGHTER","ASSASSIN","MARKSMAN","MAGE","SUPPORT")`, `LOBBY_PHRASES = ("MULAI GAME","MULAI","RANKED","PERINGKAT","MENCARI LAWAN")`, `RANK_TIERS` as above. Normalization: uppercase, strip punctuation to spaces/collapse whitespace before matching.

- [ ] **Step 1: Write failing tests** in `pipeline/tests/test_streamer_vods.py`

```python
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
        self.assertEqual(classify_screen(["semua", "Tank", "Fighter", "Assassin", "Marksman", "Mage", "Support"]), "draft")
        self.assertEqual(classify_screen(["Mulai Game", "Rank 10 ★ Mythic"]), "lobby")
        self.assertEqual(classify_screen(["VICTORY"]), "result")  # result beats lobby/draft
        self.assertEqual(classify_screen(["random", "stream"]), "other")
        self.assertEqual(classify_screen([]), "other")

class PairingAndRankedTests(unittest.TestCase):
    def _f(self, t, screen, words):
        return {"t": float(t), "screen": screen, "words": list(words)}

    def test_groups_events_across_gaps_and_ignores_other_frames(self):
        from pipeline.streamer_vods import group_events
        screens = [self._f(10, "draft", ["Fase Ban"]), self._f(20, "other", []),
                   self._f(50, "draft", ["Timmu Memilih"]), self._f(200, "draft", ["Fase Ban"])]
        groups = group_events(screens, "draft", max_gap_s=60.0)
        self.assertEqual([[f["t"] for f in g] for g in groups], [[10.0, 50.0], [200.0]])

    def test_pairs_latest_unpaired_draft_within_gap_bounds(self):
        from pipeline.streamer_vods import group_events, pair_drafts_with_results
        screens = [self._f(10, "draft", ["Fase Ban"]), self._f(120, "draft", ["Timmu Memilih"]),
                   self._f(1300, "result", ["VICTORY"]),
                   self._f(2000, "draft", ["Fase Ban"]), self._f(2100, "draft", ["Timmu Memilih"]),
                   self._f(3300, "result", ["DEFEAT"])]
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
        screens = [self._f(10, "draft", ["Fase Ban"]), self._f(120, "draft", ["Timmu Memilih"]),
                   self._f(300, "draft", ["Fase Ban"]), self._f(360, "draft", ["Timmu Memilih"]),
                   self._f(1300, "result", ["VICTORY"])]
        pairs = pair_drafts_with_results(group_events(screens, "draft"), group_events(screens, "result"))
        self.assertEqual([(p["end_s"], p["blue_win"]) for p in pairs], [(360.0, 1)])

    def test_orphan_result_and_too_close_result_are_not_paired(self):
        from pipeline.streamer_vods import group_events, pair_drafts_with_results
        session = [self._f(100, "draft", ["Fase Ban"]), self._f(200, "draft", ["Timmu Memilih"])]
        near = [self._f(230, "result", ["VICTORY"])]      # < 120 s after draft
        self.assertEqual(pair_drafts_with_results([session], [near]), [])
        far = [self._f(3200, "result", ["VICTORY"])]      # > 2700 s after draft
        self.assertEqual(pair_drafts_with_results([session], [far]), [])

    def test_ranked_requires_lobby_rank_signal(self):
        from pipeline.streamer_vods import verify_ranked
        session = [self._f(1000, "draft", ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]),
                   self._f(1100, "draft", ["Timmu Memilih"])]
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
        self.assertEqual(verify_ranked([], session, post_result := post), (True, "post_result_rank"))

    def test_stale_lobby_rank_outside_window_is_rejected(self):
        from pipeline.streamer_vods import verify_ranked
        session = [self._f(2000, "draft", ["Fase Ban"])]
        result = [self._f(3000, "result", ["VICTORY"])]
        stale = [self._f(1000, "lobby", ["Mulai Game", "Rank 10 ★ Mythic"])]
        self.assertEqual(verify_ranked(stale, session, result), (False, ""))
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: FAIL (`ModuleNotFoundError: pipeline.streamer_vods`).

- [ ] **Step 3: Implement** constants + `classify_screen`, `group_events`, `pair_drafts_with_results`, `verify_ranked` in `pipeline/streamer_vods.py` (standard library + `re` only; module docstring explains the collection). Normalize words with a helper `_norm(text) -> str` (uppercase, replace non-alphanumeric except spaces/★/digits with space, collapse spaces). Tier/tab matches use word-boundary regex on the normalized joined text.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py
git commit -m "feat: classify streamer frames and verify ranked drafts"
```

---

### Task 3: Layout, hero templates, icon matching, pick validation

**Files:**
- Modify: `pipeline/streamer_vods.py`
- Modify: `pipeline/tests/test_streamer_vods.py`

**Interfaces:**
- `LAYOUT_FULL_720P: dict[str, list[tuple[float, float, float, float]]]` — keys `"blue_picks"`, `"red_picks"`, `"blue_bans"`, `"red_bans"`, each 5 normalized `(x0, y0, x1, y1)` rects. Initial values (calibrated in Task 9):
  - blue_picks `x 0.0375–0.1156`, y bands `0.0833–0.2222`, `0.2153–0.3542`, `0.3472–0.4861`, `0.4792–0.6181`, `0.6111–0.7500`
  - red_picks `x 0.8844–0.9625`, same y bands
  - blue_bans `y 0.0042–0.0681`, x bands `0.0289–0.0648`, `0.0734–0.1094`, `0.1180–0.1539`, `0.1625–0.1984`, `0.2070–0.2430`
  - red_bans `y 0.0042–0.0681`, x bands `0.7570–0.7930`, `0.8016–0.8375`, `0.8461–0.8820`, `0.8906–0.9266`, `0.9352–0.9711`
- `scale_rect(rect, width: int, height: int) -> tuple[int, int, int, int]`
- `crop_rect(image_rgb, rect_scaled) -> np.ndarray`
- `prepare_icon(image_rgb) -> np.ndarray` — resize 64×64 RGB→grayscale float32, zero-mean and L2-normalize over a centred circular mask (radius 28).
- `ensure_hero_templates(root: Path, entries: list[dict], fetcher=None) -> dict[int, np.ndarray]` — `entries` items `{"id": int, "name": str, "portrait": str}`; cache `root/"heroes"/f"{id}.png"`; default fetcher `requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=30).content`; returns prepared templates. `root` is `data/raw/youtube` (use `config.DATA_RAW / "youtube"` default only in CLI, not in pure functions).
- `load_hero_entries(heroes_path: Path | None = None) -> list[dict]` — reads `data/processed/heroes.json` (`id` may be string → int, keep `name`, `portrait`).
- `match_icon(crop_rgb, templates: dict[int, np.ndarray]) -> tuple[int, float, float]` — best `(hero_id, score, margin)` where score = dot product of prepared crop and template, margin = best − second best.
- `SLOT_MIN_SCORE = 0.75`, `SLOT_MIN_MARGIN = 0.08`.
- `extract_slots(frame_rgb, templates, names_by_id: dict[int, str], layout=LAYOUT_FULL_720P) -> dict[str, list[dict]]` — for each of the four keys, 5 items `{"hero_id": int, "hero": str, "score": float, "margin": float, "accepted": bool}`; `accepted = score >= SLOT_MIN_SCORE and margin >= SLOT_MIN_MARGIN`.
- `validate_picks(blue_picks: list[str], red_picks: list[str], known_names: set[str]) -> tuple[bool, str]` — reasons `"unresolved_pick"`, `"bad_count"`, `"dup_pick"`, `"pick_both"`, `"ok"`.

- [ ] **Step 1: Write failing tests** (append to `pipeline/tests/test_streamer_vods.py`)

```python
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
        from pipeline.streamer_vods import extract_slots, prepare_icon
        icons = _synthetic_icons()
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {
            "blue_picks": [1, 2, 3, 4, 5],
            "red_picks": [6, 7, 8, 9, 10],
            "blue_bans": [11, 12, 13, 14, 15],
            "red_bans": [16, 15, 14, 13, 12],
        }
        from pipeline.streamer_vods import LAYOUT_FULL_720P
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
        self.assertEqual(validate_picks(["H1", "H2", "H3", "H4", "H5"], ["H6", "H7", "H8", "H9", "H10"], known), (True, "ok"))
        self.assertEqual(validate_picks(["H1", "H1", "H3", "H4", "H5"], ["H6", "H7", "H8", "H9", "H10"], known)[1], "dup_pick")
        self.assertEqual(validate_picks(["H1", "H2", "H3", "H4", "H5"], ["H5", "H7", "H8", "H9", "H10"], known)[1], "pick_both")
        self.assertEqual(validate_picks(["H1", "H2", "H3", "H4"], ["H6", "H7", "H8", "H9", "H10"], known)[1], "bad_count")
        self.assertEqual(validate_picks(["H1", "H2", "H3", "H4", "ZZ"], ["H6", "H7", "H8", "H9", "H10"], known)[1], "unresolved_pick")
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: FAIL (`ImportError` for the new names).

- [ ] **Step 3: Implement** the layout constants and functions above in `pipeline/streamer_vods.py` using numpy + `PIL.Image` only (resize via Pillow). `ensure_hero_templates` accepts an injectable `fetcher(url) -> bytes` and writes/reads the PNG cache with Pillow. Keep `match_icon` as a vectorised dot product over an `(N, 4096)` matrix for speed.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py
git commit -m "feat: match draft hero icons against Rone portraits"
```

---

### Task 4: Draft candidate extraction, game assembly, review sheets, end-to-end extraction

**Files:**
- Modify: `pipeline/streamer_vods.py`
- Modify: `pipeline/tests/test_streamer_vods.py`

**Interfaces:**
- `choose_candidate_frames(session: list[dict], max_tail_s: float = 30.0) -> list[dict]` — frames with `t >= session[-1]["t"] - max_tail_s`, newest first (always non-empty for a non-empty session).
- `filter_bans(bans: list[dict], picks_both: set[str], known_names: set[str]) -> tuple[list[str], bool]` — from accepted ban slots in slot order, keep known hero names not in `picks_both` and not already kept on that side; second value True only if all 5 accepted bans were kept unchanged.
- `extract_game_from_candidates(candidate_frames, load_frame, templates, names_by_id, known_names, header: dict, layout=LAYOUT_FULL_720P) -> tuple[dict | None, str]`
  - `load_frame(t: float) -> np.ndarray` (1280×720 or any 16:9 RGB frame) is injected.
  - `header` keys: `game_id, date, blue_team, channel, channel_id, video_id, game_number, source_url, ranked_evidence, blue_win, draft_end_s`.
  - For each candidate newest→oldest: `slots = extract_slots(load_frame(t), templates, names_by_id, layout)`; picks = accepted slots' heroes; require all 10 accepted and `validate_picks` ok, else remember reason and continue. Then `blue_bans, b1 = filter_bans(slots["blue_bans"]...)`, `red_bans, b2 = filter_bans(...)`; build game dict with all CSV fields (`source="youtube"`, `red_team=""`, `tournament="Ranked"`, `tier=""`, `page=""`, `series_id=video_id`, `duration_seconds=""`, `best_of=""`, `map_name=""`, `timestamp_s=round(draft_end_s, 1)`, `mode="ranked"`, `bans_complete=(b1 and b2)`, `match_confidence=round(min score over accepted picks and kept bans, 3)`, internal `draft_end_s`, `result_t` deferred to `extract_games`). Return `(game, "")`. If none: `(None, last_reason or "no_candidate")`.
- `extract_games(screens: list[dict], meta: dict, channel: str, video_id: str, load_frame, templates, names_by_id, known_names, layout=LAYOUT_FULL_720P) -> dict`
  - Uses Task 2 functions; `meta` has `upload_date` (`YYYY-MM-DD`), `channel_id`.
  - Returns `{"games": [...], "skipped": {...}, "draft_sessions": int, "result_events": int}`; skipped keys: `"unranked_or_unverified_mode"`, `"no_result"`, `"unmatched_result"`, plus extraction reasons; docs `game_number` 1..N in video order, `draft_end_s = pair["end_s"]`, `result_t = pair["result_s"]`, `date = meta["upload_date"]`, `channel_id = meta["channel_id"]`, `source_url = f"https://www.youtube.com/watch?v={video_id}&t={int(draft_end_s)}s"`, `blue_win` from pair.
- `write_review_sheets(review_dir: Path, games: list[dict], load_frame, templates, names_by_id, layout=LAYOUT_FULL_720P) -> list[Path]` — for each game loads the frame at `draft_end_s`, crops the 20 slots, tiles them (5 columns × 4 rows) on a contact sheet with PIL `ImageDraw` text labels `"<side><pick|ban><n>: <hero> <score>"` and writes `review_dir/f"{game['game_number']:02d}.png"`.

- [ ] **Step 1: Write failing tests**

```python
class ExtractionTests(unittest.TestCase):
    def _fixture(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, prepare_icon
        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {"blue_picks": [1, 2, 3, 4, 5], "red_picks": [6, 7, 8, 9, 10],
                      "blue_bans": [11, 12, 13, 14, 15], "red_bans": [16, 15, 14, 13, 12]}
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        return templates, names, frame

    def _header(self, **kw):
        base = {"game_id": "youtube:vid:1100", "date": "2026-12-30", "blue_team": "Sorman",
                "channel": "Sorman", "channel_id": "UCxxx", "video_id": "vid", "game_number": 1,
                "source_url": "https://www.youtube.com/watch?v=vid&t=1100s",
                "ranked_evidence": "lobby_rank_badge+placeholders", "blue_win": 1, "draft_end_s": 1100.0}
        base.update(kw)
        return base

    def test_extracts_complete_ranked_game(self):
        from pipeline.streamer_vods import extract_games
        templates, names, frame = self._fixture()
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban", "Player 1", "Player 2", "Player 3", "Player 4", "Player 5"]},
            {"t": 1100.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(screens, {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
                            "Sorman", "vid", lambda t: frame, templates, names, {f"Hero{i}" for i in range(1, 17)})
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
            {"t": 1100.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(screens, {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
                            "Sorman", "vid", lambda t: frame, templates, names, {f"Hero{i}" for i in range(1, 17)})
        self.assertEqual(out["games"], [])
        self.assertEqual(out["skipped"].get("unranked_or_unverified_mode"), 1)

    def test_conflicting_ban_is_dropped_and_marked_incomplete(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, extract_game_from_candidates, prepare_icon
        icons = _synthetic_icons(16)
        templates = {i: prepare_icon(img) for i, img in icons.items()}
        names = {i: f"Hero{i}" for i in icons}
        assignment = {"blue_picks": [1, 2, 3, 4, 5], "red_picks": [6, 7, 8, 9, 10],
                      "blue_bans": [11, 12, 13, 14, 1], "red_bans": [16, 15, 14, 13, 12]}
        frame = _synthetic_draft_frame(icons, templates, LAYOUT_FULL_720P, assignment)
        candidate = [{"t": 1100.0, "screen": "draft", "words": []}]
        game, reason = extract_game_from_candidates(
            candidate, lambda t: frame, templates, names, {f"Hero{i}" for i in range(1, 17)}, self._header())
        self.assertIsNotNone(game, reason)
        self.assertNotIn("Hero1", game["blue_bans"])
        self.assertFalse(game["bans_complete"])

    def test_ambiguous_icon_falls_back_to_earlier_candidate(self):
        from pipeline.streamer_vods import LAYOUT_FULL_720P, extract_game_from_candidates, prepare_icon
        import numpy as np
        templates, names, frame = self._fixture()
        blank = np.zeros((720, 1280, 3), dtype=np.uint8)
        candidates = [{"t": 1100.0, "screen": "draft", "words": []},
                      {"t": 1080.0, "screen": "draft", "words": []}]
        frames = {1100.0: blank, 1080.0: frame}
        game, reason = extract_game_from_candidates(
            candidates, lambda t: frames[t], templates, names, {f"Hero{i}" for i in range(1, 17)}, self._header())
        self.assertIsNotNone(game, reason)
        self.assertEqual(game["blue_heroes"][0], "Hero1")

    def test_review_sheet_is_written(self):
        import tempfile
        from pathlib import Path
        from pipeline.streamer_vods import extract_games, write_review_sheets
        templates, names, frame = self._fixture()
        screens = [
            {"t": 900.0, "screen": "lobby", "words": ["Mulai Game", "Rank 10 ★ Mythic"]},
            {"t": 1000.0, "screen": "draft", "words": ["Fase Ban"]},
            {"t": 1100.0, "screen": "draft", "words": ["Timmu Memilih"]},
            {"t": 2300.0, "screen": "result", "words": ["VICTORY"]},
        ]
        out = extract_games(screens, {"upload_date": "2026-12-30", "channel_id": "UCxxx"},
                            "Sorman", "vid", lambda t: frame, templates, names, {f"Hero{i}" for i in range(1, 17)})
        with tempfile.TemporaryDirectory() as tmp:
            paths = write_review_sheets(Path(tmp), out["games"], lambda t: frame, templates, names)
            self.assertEqual(len(paths), 1)
            self.assertTrue(paths[0].is_file())
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: FAIL (`ImportError` for the new names).

- [ ] **Step 3: Implement** the functions above. `extract_games` counts skipped drafts by first reason; for each drafted pair it verifies ranked first (drop unverified), then extracts; drafts without paired result count `no_result`; unpaired results count `unmatched_result`. `write_review_sheets` uses `PIL.Image`, `ImageDraw` and `ImageFont.load_default()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py
git commit -m "feat: extract ranked drafts and write review sheets"
```

---

### Task 5: Dataset build — row validation, dedupe, CSV + summary

**Files:**
- Modify: `pipeline/streamer_vods.py`
- Modify: `pipeline/tests/test_streamer_vods.py`

**Interfaces:**
- `validate_game_row(game: dict, known_names: set[str]) -> tuple[bool, str]` — date `YYYY-MM-DD`; 5 picks per side, known, distinct per side, disjoint across sides; bans known, distinct within a side, disjoint from all picks (duplicate bans across sides allowed); `blue_win in (0, 1)`; reasons `"bad_date"`, `"unresolved_pick"`, `"bad_count"`, `"dup_pick"`, `"pick_both"`, `"pick_and_ban"`, `"dup_ban"`, `"bad_result"`, `"ok"`.
- `game_key(game: dict) -> tuple` — `(date, tuple(sorted(blue_heroes)), tuple(sorted(red_heroes)), blue_win)`.
- `build_dataset(raw_root: Path, external_dir: Path, heroes_path: Path | None = None, generated_at: str | None = None) -> dict` — reads `raw_root/videos/*/games.json`, orders videos by `meta.upload_date` descending then `video_id`, validates rows, dedupes by `game_key` (first wins), writes `external_dir/youtube_streamer_games.csv` and `external_dir/youtube_streamer_summary.json`, returns the summary. Summary keys: `source: "youtube-streams"`, `generatedAt`, `channels` (`[{id, name, videos, games}]`), `videosScanned`, `sampledFrames` (sum of `screenFrames` from games.json when present, else 0), `draftSessions`, `resultEvents`, `gamesWritten`, `duplicates`, `skippedReasons`, `dateRange: {oldest, latest}`, `blueWinRate`, `heroesWithPicks`, `csvSha256`.
- Empty input still writes a header-only CSV and a zeroed summary.

- [ ] **Step 1: Write failing tests**

```python
class BuildDatasetTests(unittest.TestCase):
    def _game(self, **kw):
        g = {"game_id": "youtube:v1:1100", "source": "youtube", "date": "2026-12-30",
             "blue_team": "Sorman", "red_team": "", "blue_heroes": ["H1", "H2", "H3", "H4", "H5"],
             "red_heroes": ["H6", "H7", "H8", "H9", "H10"],
             "blue_bans": ["H11", "H12", "H13", "H14", "H15"],
             "red_bans": ["H16", "H15", "H14", "H13", "H12"],
             "blue_win": 1, "tournament": "Ranked", "tier": "", "page": "", "series_id": "v1",
             "game_number": 1, "duration_seconds": "", "best_of": "", "map_name": "",
             "source_url": "https://www.youtube.com/watch?v=v1&t=1100s", "channel": "Sorman",
             "channel_id": "UCx", "video_id": "v1", "timestamp_s": 1100.0, "mode": "ranked",
             "ranked_evidence": "lobby_rank_badge", "bans_complete": True, "match_confidence": 0.91}
        g.update(kw)
        return g

    def _write_video(self, root, vid, games, upload_date="2026-12-30"):
        import json
        d = Path(root) / "videos" / vid
        d.mkdir(parents=True, exist_ok=True)
        (d / "games.json").write_text(json.dumps({
            "video_id": vid, "meta": {"video_id": vid, "upload_date": upload_date, "channel": "Sorman", "channel_id": "UCx"},
            "games": games, "skipped": {}, "draft_sessions": len(games), "result_events": len(games), "screenFrames": 10,
        }), encoding="utf-8")

    def _heroes_file(self, root):
        import json
        path = Path(root) / "heroes.json"
        path.write_text(json.dumps([{"id": i, "name": f"H{i}", "portrait": ""} for i in range(1, 17)]), encoding="utf-8")
        return path

    def test_build_writes_csv_and_summary_and_dedupes(self):
        import json, tempfile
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
        self.assertEqual(validate_game_row(self._game(blue_bans=["H1", "H12", "H13", "H14", "H15"]), known)[1], "pick_and_ban")
        self.assertEqual(validate_game_row(self._game(blue_bans=["H11", "H11", "H13", "H14", "H15"]), known)[1], "dup_ban")
        self.assertEqual(validate_game_row(self._game(blue_win=2), known)[1], "bad_result")
        self.assertEqual(validate_game_row(self._game(date="30-12-2026"), known)[1], "bad_date")
        self.assertEqual(validate_game_row(self._game(red_heroes=["H5", "H7", "H8", "H9", "H10"]), known)[1], "pick_both")

    def test_empty_raw_dir_writes_header_only(self):
        import tempfile
        from pipeline.streamer_vods import build_dataset
        with tempfile.TemporaryDirectory() as tmp:
            summary = build_dataset(Path(tmp) / "raw", Path(tmp) / "external", heroes_path=self._heroes_file(tmp))
            self.assertEqual(summary["gamesWritten"], 0)
            lines = (Path(tmp) / "external" / "youtube_streamer_games.csv").read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 1)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: FAIL (`ImportError` for the new names).

- [ ] **Step 3: Implement** `CSV_COLUMNS`, validation, dedupe and `build_dataset`. CSV serialization: lists via `json.dumps(lst, ensure_ascii=False)`, `blue_win` as int, `timestamp_s` as number without trailing `.0` when integral (`f"{t:g}"`), `bans_complete` as lowercase `true`/`false`, `match_confidence` as `f"{x:.3f}"`. CSV newline `"\n"`, UTF-8. `csvSha256` over the written bytes; `generatedAt` UTC `YYYY-MM-DDTHH:MM:SSZ`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py
git commit -m "feat: build deduplicated CSV and summary from cached streamer games"
```

---

### Task 6: YouTube/ffmpeg adapters, RapidOCR wrapper, screen scan, CLI

**Files:**
- Modify: `pipeline/streamer_vods.py`
- Modify: `pipeline/tests/test_streamer_vods.py`

**Interfaces:**
- `run_cmd(cmd: list[str]) -> subprocess.CompletedProcess` — default `subprocess.run(cmd, capture_output=True, check=False)` (bytes stdout/stderr). Every function below takes `runner=run_cmd` last.
- `list_channel_streams(channel: str, limit: int = 10, runner=run_cmd) -> dict` — runs `yt-dlp --flat-playlist --print "%(id)s\t%(channel_id)s\t%(duration)s\t%(title)s" <url>` where `<url>` is `<channel>/streams` for `UC…` ids / channel URLs / `@handle`; keeps entries with numeric duration ≥ `MIN_DURATION_S` (1200), preserves order, caps at `limit`; returns `{"channel_id", "channel_arg", "entries": [{"video_id", "title", "duration_s", "url"}]}`. Raises `RuntimeError` when yt-dlp fails or no entries.
- `fetch_video_meta(video_id: str, runner=run_cmd) -> dict` — `yt-dlp --skip-download --print "%(title)s\t%(upload_date)s\t%(duration)s\t%(channel)s\t%(channel_id)s" URL`; returns `{"video_id", "title", "upload_date": "YYYY-MM-DD", "duration_s": float, "channel", "channel_id"}`.
- `download_video(video_id: str, video_dir: Path, runner=run_cmd, redownload: bool = False) -> Path` — `yt-dlp -f "bv*[height<=480][ext=mp4]/bv*[height<=480]/b[height<=480]" --no-playlist -o <video_dir>/video.mp4 URL`; skip when `video.mp4` exists and non-empty unless `redownload`.
- `sample_frames(video_path: Path, frames_dir: Path, duration_s: float, runner=run_cmd) -> list[tuple[float, Path]]` — keyframe pass `ffmpeg -hide_banner -v info -skip_frame nokey -i <video> -vf "scale=640:-2,showinfo" -fps_mode vfr -q:v 4 <frames_dir>/frame_%06d.jpg`; parse `n:(\d+).*pts_time:([0-9.]+)` from stderr; if parsed count < `duration_s / 15` rerun with `-i <video> -vf "fps=1/2,scale=640:-2,showinfo"` (clearing frames dir first). Return timestamps zipped with sorted frame paths.
- `load_frame_rgb(video_path: Path, t: float, runner=run_cmd) -> np.ndarray` — `ffmpeg -v error -ss <t> -i <video> -frames:v 1 -f image2pipe -vcodec png -`; decode bytes with Pillow → RGB `np.ndarray`.
- `class RapidOcr` — lazy `from rapidocr import RapidOCR` on first use; `read_words(image) -> list[str]` accepts a file path/Path or RGB `np.ndarray`; returns normalized uppercase texts for lines with score ≥ 0.5, filtering result tokens to lines whose box height ≥ 6% of image height (so small overlay text can't trigger `result`).
- `scan_video_screens(video_path: Path, video_dir: Path, ocr, duration_s: float, runner=run_cmd, force: bool = False) -> list[dict]` — loads cached `video_dir/"screens.jsonl"` unless `force`; otherwise samples frames into `video_dir/"frames"`, runs OCR on each frame path, classifies with `classify_screen`, writes jsonl lines `{"t", "screen", "words"}` and returns the list.
- `process_video(video_id, meta, raw_root, ocr, templates, names_by_id, known_names, channel_name, runner=run_cmd, review=False, force=False, redownload=False) -> dict` — full per-video flow: download (cached), scan screens (cached unless `force`), `extract_games`, write `videos/<id>/games.json` containing `video_id, meta, games, skipped, draft_sessions, result_events, screenFrames`, optionally `write_review_sheets` into `videos/<id>/review/`. Returns the payload.
- `main(argv: list[str] | None = None) -> int` — subcommands `list --channel --limit`, `collect --channel [--limit 2] [--video ID ...] [--force] [--redownload] [--review] [--no-build]`, `build`; `python -m pipeline.streamer_vods` entry point. `collect` writes `raw_root/channels/<channel_id>.json` after listing; without `--video` selects newest `limit` entries (reusing the cached channel file, listing if absent). Prints the summary JSON; returns 0 on success, 2 on bad args.

- [ ] **Step 1: Write failing tests**

```python
class FakeRunner:
    def __init__(self, outputs):
        self.outputs = list(outputs)
        self.calls = []
    def __call__(self, cmd):
        self.calls.append(list(cmd))
        import subprocess
        out = self.outputs.pop(0)
        stdout, stderr, code = out if isinstance(out, tuple) else (out, b"", 0)
        if isinstance(stdout, str): stdout = stdout.encode()
        if isinstance(stderr, str): stderr = stderr.encode()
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
        import tempfile
        from pipeline.streamer_vods import download_video, fetch_video_meta
        runner = FakeRunner([b"Title\t20261230\t13566\tSorman\tUCabc\n"])
        meta = fetch_video_meta("v1", runner=runner)
        self.assertEqual(meta["upload_date"], "2026-12-30")
        self.assertEqual(meta["duration_s"], 13566.0)
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            r2 = FakeRunner([])
            p = d / "video.mp4"; p.write_bytes(b"x")
            self.assertEqual(download_video("v1", d, runner=r2), p)
            self.assertEqual(r2.calls, [])  # cached, no command run

    def test_sample_frames_keyframes_and_sparse_fallback(self):
        import tempfile
        from pipeline.streamer_vods import sample_frames
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp); frames = d / "frames"
            video = d / "video.mp4"; video.write_bytes(b"x")
            def make_runner(times):
                from PIL import Image
                calls = []
                def r(cmd):
                    calls.append(cmd)
                    if frames.exists():
                        for p in frames.iterdir(): p.unlink()
                    frames.mkdir(parents=True, exist_ok=True)
                    for i, t in enumerate(times, 1):
                        Image.new("RGB", (32, 18)).save(frames / f"frame_{i:06d}.jpg")
                    info = "".join(f"[Parsed_showinfo_1] n:{i} pts_time:{t}\n" for i, t in enumerate(times))
                    import subprocess
                    return subprocess.CompletedProcess(cmd, 0, b"", info.encode())
                return r, calls
            dense, calls_dense = make_runner([float(i * 12) for i in range(8)])
            out = sample_frames(video, frames, duration_s=100, runner=dense)
            self.assertEqual(len(out), 8)
            self.assertEqual(len(calls_dense), 1)
            sparse, calls_sparse = make_runner([1.0, 41.0])
            out2 = sample_frames(video, frames, duration_s=100, runner=sparse)
            self.assertEqual([round(t, 1) for t, _ in out2], [1.0, 41.0])
            self.assertEqual(len(calls_sparse), 2)
            self.assertIn("fps=1/2", " ".join(calls_sparse[1]))

    def test_scan_video_screens_uses_cache_and_force(self):
        import json, tempfile
        from pipeline.streamer_vods import scan_video_screens
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "screens.jsonl").write_text(json.dumps({"t": 10.0, "screen": "draft", "words": ["Fase Ban"]}) + "\n", encoding="utf-8")
            class Boom:
                def read_words(self, img): raise AssertionError("ocr must not run when cached")
            screens = scan_video_screens(d / "video.mp4", d, Boom(), duration_s=100, force=False)
            self.assertEqual(screens[0]["screen"], "draft")

    def test_cli_bad_args_exit_code(self):
        from pipeline.streamer_vods import main
        with self.assertRaises(SystemExit) as cm:
            main(["build", "--bogus"])
        self.assertEqual(cm.exception.code, 2)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: FAIL (`ImportError` for the new names).

- [ ] **Step 3: Implement** adapters, `RapidOcr`, `scan_video_screens`, `process_video`, `main` with `argparse` (parse errors raise `SystemExit(2)`). In `collect`, load hero entries with `load_hero_entries()`, build `templates = ensure_hero_templates(raw_root, entries)`, `names_by_id = {e["id"]: e["name"] for e in entries}`, `known_names = {e["name"] for e in entries}`, `ocr = RapidOcr()`, and pass them to `process_video`. `build` calls `build_dataset(raw_root, config.EXTERNAL_DIR)`. `python -m pipeline.streamer_vods` guard at bottom.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: PASS. Then run the whole suite: `.venv/bin/python -m unittest discover -s pipeline/tests` — expected green.

- [ ] **Step 5: Commit**

```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py
git commit -m "feat: add YouTube/ffmpeg adapters, OCR scan and streamer-vods CLI"
```

---

### Task 7: Docs for the new data source

**Files:**
- Modify: `docs/data-and-commands.md`
- Modify: `data/external/SOURCES.md`

**Interfaces:**
- Produces: command documentation and source/licensing notes for `youtube_streamer_games.csv`.

- [ ] **Step 1: Update `docs/data-and-commands.md`**

Add to the command table:
`| npm run data:streams | Lists streamer past streams, downloads/scans VODs, extracts ranked drafts and writes data/external/youtube_streamer_games.csv + summary (subcommands list/collect/build; macOS: .venv/bin/python -m pipeline.streamer_vods). |`
Add a "YouTube streamer ranked games" section describing: source channels, ranked-only verification, vision extraction, no audio/duration/KDA, raw cache under `data/raw/youtube/`, attribution strings for the three channels and "derived match records only; video content is not redistributed".

- [ ] **Step 2: Update `data/external/SOURCES.md`**

Add `## youtube_streamer_games.csv` with channels (names + URLs), date collected, method summary (yt-dlp + ffmpeg keyframes + RapidOCR + template matching against Rone portraits), limitations (vision-derived, ranked-only, picks/bans/winner only, possible missed games), and attribution: streamers' YouTube channels; game data © Moonton; not affiliated with Moonton or the streamers.

- [ ] **Step 3: Commit**

```bash
git add docs/data-and-commands.md data/external/SOURCES.md
git commit -m "docs: document YouTube streamer match collection"
```

---

### Task 8: Real-video calibration spike and first-VOD hand-check (Sorman)

**Files:**
- Modify (if calibration changes constants/keywords/mask): `pipeline/streamer_vods.py`, `pipeline/tests/test_streamer_vods.py`
- Outputs (git-ignored): `data/raw/youtube/...`

**Interfaces:**
- Consumes: CLI from Task 6; calibration targets `LAYOUT_FULL_720P`, `SLOT_MIN_SCORE`, `SLOT_MIN_MARGIN`, `prepare_icon` mask, `DRAFT_PHRASES`/`LOBBY_PHRASES`/`RANK_TIERS`, result token filtering.

- [ ] **Step 1: List Sorman streams**

Run: `.venv/bin/python -m pipeline.streamer_vods list --channel UCKDyQSOOZkO-pVMssEjqhqQ --limit 10`
Expected: JSON with channel `Sorman` and recent long streams; check `data/raw/youtube/channels/UCKDyQSOOZkO-pVMssEjqhqQ.json`.

- [ ] **Step 2: Run the pipeline on the known VOD**

Run: `.venv/bin/python -m pipeline.streamer_vods collect --channel UCKDyQSOOZkO-pVMssEjqhqQ --video jDMa4JSgxGw --review --no-build`
Expected: downloads ~500–700 MB video (10–35 min), writes `screens.jsonl`, `games.json`, `review/*.png`. First match draft ends ≈ 365–380 s into this VOD, its VICTORY ≈ 1340 s (recon timestamps; use them to sanity-check OCR output).

- [ ] **Step 3: Calibrate against real frames**

Inspect `data/raw/youtube/videos/jDMa4JSgxGw/screens.jsonl` and the review sheets. Verify: draft sessions detected around each draft; VICTORY/DEFEAT detected; lobby rank evidence present; slot rects aligned on 1280×720 draft frames (crop a frame at a draft timestamp with `load_frame_rgb` if needed); template matching picks the right hero with score/margin above thresholds; a mabar/custom segment (if present in the VOD) is rejected as unranked. Fix constants/rects/keyword lists/mask as needed, update tests if a pinned behavior changes, and reprocess with `--force` (video is cached; no re-download unless `--redownload`). Expected: review sheets show correct heroes for drafts. If Rone portraits cannot separate heroes reliably on real frames, implement the spec's fallback: harvest templates from a draft frame's hero grid (OCR the hero name under each grid icon via RapidOCR), cache them under `videos/<id>/grid_templates/`, and pass that bank as `templates` — keep the `templates: dict[int, np.ndarray]` interface unchanged.

- [ ] **Step 4: Hand-check every extracted game**

Open every `review/*.png` and the frames at `draft_end_s`/`result_t`. For each game verify: 10 picks, 10 bans (or honest `bans_complete=false`), winner direction, ranked evidence. If any error: fix/tune, reprocess with `--force`, re-check until **100% of extracted games are correct**. Count matches actually visible in the draft sessions vs games extracted and note the recall estimate (not gated) for the final report.

- [ ] **Step 5: Run tests and commit calibration changes (if any)**

Run: `.venv/bin/python -m unittest discover -s pipeline/tests` and `npm test`.
Expected: green. Commit any code/test changes:
```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py
git commit -m "fix: calibrate streamer draft detection on real VOD"
```
(If no code changed, skip the commit.)

---

### Task 9: Multi-channel batch, hand-check gate, final dataset commit

**Files:**
- Create/modify: `data/external/youtube_streamer_games.csv`, `data/external/youtube_streamer_summary.json`
- Modify: `data/external/SOURCES.md` (collected date + counts), `docs/data-and-commands.md` (if counts/date noted)

**Interfaces:**
- Consumes: `list`, `collect --review`, `build`, `write_review_sheets` from Tasks 6–8.

- [ ] **Step 1: Collect newest 2 VODs per initial channel**

Channels: Sorman `UCKDyQSOOZkO-pVMssEjqhqQ`, Dagon Gaming `UCa4Wknt_b-s_Zr15ezGXykA`, HIKARI Mlbb `UCkXKSVgwhwGVsE8_1nznbGg`. For each run `.venv/bin/python -m pipeline.streamer_vods collect --channel <id> --limit 2 --review --no-build` (Sorman's already-cached `jDMa4JSgxGw` counts as one if it is among the newest two; otherwise collect 2 new ones). Downloads dominate (~20–35 min per 4h VOD): run sequentially in the background and keep the cache. Then run `.venv/bin/python -m pipeline.streamer_vods build`.

- [ ] **Step 2: Hand-check 10 random games per channel**

Pick 10 games per channel with a fixed seed (`random.Random(7).sample`) from the video `games.json`s, open their review sheets + result evidence, and verify picks/bans/winner/mode. **All 10 per channel must be 100% correct.** If a channel fails: tune/reprocess that channel's cached videos (`--force`) and re-check; if its layout still cannot be supported, delete its games from `raw_root` (or skip its videos) and re-run `build`, recording the dropped channel in the summary/report. If a VOD yields zero games, check whether that channel's layout needs a profile or skip it.

- [ ] **Step 3: Final build and verify outputs**

Run: `.venv/bin/python -m pipeline.streamer_vods build`
Expected: `data/external/youtube_streamer_games.csv` rows pass `validate_game_row` (build enforces it), `youtube_streamer_summary.json` shows per-channel counts, skipped reasons incl. `unranked_or_unverified_mode`, date range, blue win rate, CSV SHA-256. Spot-check 3 CSV rows manually (heroes/bans/winner match review sheets). Update `data/external/SOURCES.md` with the collected date and actual counts.

- [ ] **Step 4: Run full suites**

Run: `.venv/bin/python -m unittest discover -s pipeline/tests` and `npm test`
Expected: green.

- [ ] **Step 5: Commit the dataset and docs**

```bash
git add data/external/youtube_streamer_games.csv data/external/youtube_streamer_summary.json data/external/SOURCES.md docs/data-and-commands.md
git commit -m "data: add ranked drafts collected from streamer YouTube VODs"
```

- [ ] **Step 6: Report results**

Report to the user: games collected, per-channel counts, VODs processed, skip reasons, recall estimate for the first VOD, hand-check outcome, and any channel dropped due to layout/accuracy.

---

### Task 10: Full-fidelity capture (user scope update, 2026-12-30)

**Files:**
- Modify: `pipeline/streamer_vods.py`, `pipeline/tests/test_streamer_vods.py`, `docs/data-and-commands.md`, `data/external/SOURCES.md`

**Interfaces:**
- `POSTGAME_PHRASES = ("MVP", "SCOREBOARD", "KDA", "TOTAL GOLD", "MATCH RESULT", "DAMAGE DEALT")`; `classify_screen` returns `"postgame"` for these when not result/draft/lobby (priority result > draft > lobby > postgame > other).
- `_ocr_lines_from_result(txts, scores, boxes, height) -> list[dict]` — lines for OCR results with score ≥ 0.5: `{"text": normalised, "raw": original, "score": float, "box": [x0, y0, x1, y1] | None}`.
- `_words_from_lines(lines, height) -> list[str]` — all line texts except result tokens whose box height < 0.06 * height.
- `RapidOcr.read_lines(image) -> list[dict]` and `read_words(image)` = `_words_from_lines(read_lines(image), height)`.
- `scan_video_screens` entries add `"lines": [...]` and `"frame": <jpg filename>`; fake OCR objects without `read_lines` keep working (`lines: []`).
- `estimate_pick_orders(session, load_frame, templates, names_by_id, blue_heroes, red_heroes, layout=None) -> tuple[list[str], list[str]]` — per side, the order in which final heroes first appear accepted in sampled session frames (empty list if fewer than 5 seen).
- `extract_games` game dicts add `draft_start_s`, `draft_duration_s`, `result_t`, `result_words`, `blue_pick_order`, `red_pick_order`, `postgame_t`; return adds `events` (one per draft session: `start_s`, `end_s`, `result_t`, `ranked`, `evidence`, `outcome`) and `unmatched_results` (`t`, `words`).
- `process_video` payload adds `events`, `unmatched_results`, `ocrLines`, `frameFiles`, `videoBytes`.
- `CSV_COLUMNS` appends `draft_start_s, draft_duration_s, result_t, blue_pick_order, red_pick_order, result_words`; `build_dataset` summary adds `rawVideoBytes`, `frameFiles`, `ocrLines`.

- [ ] **Step 1: Write failing tests** (append to `pipeline/tests/test_streamer_vods.py`)
  - `classify_screen(["MVP", "KDA", "Total Gold"]) == "postgame"`.
  - `_ocr_lines_from_result` keeps score ≥ 0.5 lines with normalised text/raw/score/box; `_words_from_lines` drops a small `VICTORY` box (height < 6% of frame) but keeps a large one.
  - `scan_video_screens(force=True)` with a fake runner writing 8 dense frames and a fake OCR implementing `read_lines`/`read_words` writes `lines` and `frame` into `screens.jsonl`.
  - `estimate_pick_orders` from partial synthetic frames returns the first-seen hero order (and `[]` when fewer than 5 heroes were seen).
  - `extract_games` adds the new fields (`draft_start_s == 1000.0`, `draft_duration_s == 100.0`, `result_t == 2300.0`, `result_words == ["VICTORY"]`, pick orders and `postgame_t`), `events[0]["outcome"] == "game"`, and records an unranked session with `outcome == "unranked_or_unverified_mode"`.
  - `build_dataset` writes the extended columns (read back with `csv.DictReader`, JSON columns parse) and sums archive counts.

- [ ] **Step 2: Run tests to verify they fail**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v`
Expected: FAIL (`ImportError`/key errors for the new names/fields).

- [ ] **Step 3: Implement** the interfaces above; keep older cached `screens.jsonl`/`games.json` files loadable (`.get` defaults; `postgame_t` defaults `[]`). Update docs (`docs/data-and-commands.md`, `data/external/SOURCES.md`) with the raw-archive / full-capture notes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.venv/bin/python -m unittest pipeline.tests.test_streamer_vods -v` then `.venv/bin/python -m unittest discover -s pipeline/tests`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/streamer_vods.py pipeline/tests/test_streamer_vods.py docs/data-and-commands.md data/external/SOURCES.md
git commit -m "feat: keep full OCR/events archive and richer match fields"
```
