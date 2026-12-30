# YouTube streamer ranked-match collection — design

Date: 2026-12-30
Changed 2026-12-31: `result_words` was removed from the published CSV, because the result screen shows other players' nicknames.
Status: proposed

## Intent and why

The app has two model lenses. `Pro · MPL` learns from 11,296 Liquipedia pro drafts
(5 bans + 5 picks per side + winner). `Ranked` has **no real match outcomes** — the
docs say "Not trained on ranked game outcomes (none are public)", so it is built from
hero rates and pair stats only.

The user wants a real ranked-outcome dataset collected from MLBB streamers' **YouTube
past streams** (VODs), in the spirit of the Kaggle "Mobile Legends Match Results"
dataset (`rizqinur/mobile-legends-match-results`: Mythic ranked games with hero lineups
and results). Streaming VODs show the full ranked draft, so the data we can collect is
richer than Kaggle's: 5 picks + 5 bans per side, the winner, and provenance (channel,
video id, timestamp) instead of only the post-match lineup screen.

## Goals

- A resumable, cache-first pipeline (`pipeline/streamer_vods.py`, `python -m
  pipeline.streamer_vods` / `npm run data:streams`) that lists a channel's past
  streams with `yt-dlp`, downloads low-resolution video, samples frames, detects the
  ranked draft screen and the result screen, verifies the match is **ranked**,
  extracts picks/bans/winner, validates them, deduplicates, and writes a dataset.
- Committed output:
  - `data/external/youtube_streamer_games.csv` — rows in the repo's game schema
    (`date`, `blue_heroes`, `red_heroes`, `blue_bans`, `red_bans`, `blue_win`, ...),
    so existing loaders/validators and any future Ranked-lens training can consume it.
  - `data/external/youtube_streamer_summary.json` — counts, skipped reasons,
    per-channel breakdown, date range, win rate, CSV SHA-256.
- Prove the extraction on one channel's VOD first, measure accuracy against the
  frames, then run on an initial set of channels.
- Offline tests (no network, no video) covering classification, session grouping,
  matching, validation, dedupe and file writing.

## Non-goals

- No change to the Ranked lens model, training, or `data:build` in this project
  (wiring the CSV into `pipeline/build_dataset.py` / model evaluation is a follow-up).
- No audio/transcripts/live-chat parsing; no OCR of KDA, items or scores (the result
  screen shows only VICTORY/DEFEAT before the streamer returns to the lobby).
- No Classic, custom-room or tournament drafts: only matches verified as ranked are
  kept (see "Mode verification").
- No emulator / in-game match-history capture (approach B below) and no ingestion of
  the Kaggle dataset.
- No redistribution of downloaded video; raw video stays git-ignored under
  `data/raw/youtube/`. Only derived match rows and the summary are committed.

## What we learned from the reference material

- The Kaggle dataset (~10.6k rows, patches 1.7.58/1.7.68) was built with LDPlayer +
  PaddleOCR + a MobileNetV3 classifier over **in-game match-history screens** of
  streamers/top players. Its repo (`R-N/ml_draftpick_dss`) has the parser (fixed
  1920×1080 match-history crop boxes, hero-icon classifier, `battle_id`, kills,
  duration, medals) but **not** the collection notebooks or model weights. It never
  sees the draft screen, so it has no bans and no draft order.
- A Sorman VOD (`jDMa4JSgxGw`, 3.8 h, uploaded 2026-12-30) was inspected at 720p:
  - Streams are full-frame 16:9 MLBB gameplay (1280×720 at 720p) with a facecam
    bottom-left and a text banner across the bottom.
  - Draft screen (Indonesian UI, English hero names): 5 ban slots top-left, 5 top-right
    (banned icons still visible with a red slash); 5 ally pick portraits on the left
    column (streamer highlighted), 5 enemy pick portraits on the right (`Player 1..5`);
    centre hero grid with tabs `Semua / Tank / Fighter / Assassin / Marksman / Mage /
    Support` and each hero's name under its portrait.
  - Phase texts seen: `Fase Ban Kedua` (second ban phase), `Tim Lawan Memilih`
    (enemy picking), `Timmu Memilih` (your team picking), `Harus Ban siapa?`,
    `Perlihatkan Dahulu`.
  - The post-match screen shows **VICTORY / DEFEAT in English** for roughly 15–30 s
    (a 15 s sampling caught one frame), then an MVP screen, then the lobby, then the
    next draft. A full match cycle is roughly 15–20 min.
  - **Ranked is not implied by the draft screen.** Ranked, Classic, custom rooms and
    viewer "mabar" lobbies share the same Draft Pick UI. Sorman's lobby frame shows a
    rank badge (`Rank 10 ★ Mythic` at top-left, party slots, `Mulai Game`), while his
    overlay advertises paid mabar games. The draft's enemy column shows
    `Player 1..5` placeholders (matchmaking hides enemy names); custom rooms show the
    real player names. The dataset must therefore only keep matches verified as
    ranked (user decision).
  - `yt-dlp` lists the channel's `/streams` tab, can download sections for spot
    checks, and downloads 360p/480p video-only streams (360p ≈ 690 MB for 3.8 h at
    the observed ~0.3–0.7 MB/s; audio is not needed). The n-challenge solver warning
    from yt-dlp's deno provider does not block these formats.
- `web/data/draft-data.json` has all 134 heroes with `id`, `name` and a Rone portrait
  URL (128×128 PNG). A spot check of Miya's grid icon vs the Rone portrait shows the
  same official art, so portrait templates are usable for icon matching.
- `pipeline/names.py` + `config.HERO_NAME_ALIASES` already normalize hero names, and
  `pipeline/liquipedia_scrape.load_scraped_games` shows the repo's draft CSV column
  names and validation rules.
- Environment: Python 3.14/3.15 available, no `.venv` in the checkout yet; `yt-dlp`
  2026.10.26 and `ffmpeg` installed; no numpy/OCR packages in system Python.
  `onnxruntime` has a cp314 macOS arm64 wheel, `rapidocr` is pure Python (bundles
  ~27 MB models), `opencv-python-headless` ships abi3 wheels; all work on Python
  3.14 macOS/Linux/Windows.

## Approaches considered

1. **YouTube VOD frame analysis (chosen).** `yt-dlp` → low-res video → sample frames →
   OCR/keyword screen classification → hero-icon template matching → CSV. Gives full
   drafts (picks + bans) + winner with provenance; cost is download/processing time
   and per-channel overlay/layout variance.
2. **Emulator + public match-history OCR (Kaggle's method).** Cleaner, denser stats
   (`battle_id`, K/D, duration, scores) but not YouTube, needs an Android emulator and
   a game account, yields no bans/draft, and the collection code is unpublished.
3. **YouTube metadata/captions/chat only.** Rejected: no reliable hero or result data.

## Design

### Module and CLI

New `pipeline/streamer_vods.py` (single module, like `pipeline/meta_weekly.py`),
tested by `pipeline/tests/test_streamer_vods.py`; `project.json` script
`"data:streams"`. Subcommands:

- `list --channel <url|@handle|id> [--limit N]` — runs `yt-dlp --flat-playlist` on
  `https://www.youtube.com/channel/<id>/streams`, keeps past streams ≥ 20 min, sorts
  newest first, writes `data/raw/youtube/channels/<channel_id>.json`.
- `collect --channel <...> [--limit N] [--video <id> ...] [--force]` — for each
  selected video: fetch metadata, download video, scan frames, extract games; writes
  per-video cache and `data/raw/youtube/videos/<id>/games.json`.
- `build` — reads cached per-video `games.json` + `meta.json`, validates, dedupes,
  writes `data/external/youtube_streamer_games.csv` and
  `data/external/youtube_streamer_summary.json` (no network).

`collect` runs `build` at the end unless `--no-build`.

External tools: `yt-dlp` and `ffmpeg`/`ffprobe` are called via `subprocess` through a
small runner seam (injectable for tests). Python deps added to
`pipeline/requirements.txt`: `onnxruntime`, `rapidocr`, `opencv-python-headless`,
`Pillow` (numpy already present). Everything else is standard library.

### Raw cache layout (git-ignored `data/raw/youtube/`)

```
channels/<channel_id>.json        stream list
heroes/<hero_id>.png              Rone portrait templates (downloaded once)
videos/<video_id>/meta.json       title, channel, upload_date, duration
videos/<video_id>/video.mp4       video-only download (≤ 480p MP4)
videos/<video_id>/screens.jsonl   per sampled frame: {t, screen, words}
videos/<video_id>/games.json      extracted games (pre-dedupe)
```

Downloads are skipped when the file exists (unless `--force`); a partial file is
removed and retried once. `collect` with no video flags takes the newest `--limit`
(default 2) eligible streams from the cached channel list. Only video-only formats
are downloaded (`bv*[height<=480][ext=mp4]`, preferring 480p then 360p); audio is
never fetched.

### Frame sampling

Decode **keyframes only** (`ffmpeg -skip_frame nokey`) and stream JPEG frames through
an image pipe, pairing each frame with its timestamp from ffmpeg's `showinfo` output.
Keyframe intervals on YouTube streams are typically a few seconds, which is dense
enough for a 2–3 min draft and a 15–30 s result screen without decoding every frame.
Frames are downscaled to 640 px wide for OCR/classification; when a frame is a draft
candidate the full-resolution frame is re-decoded at that timestamp for icon
matching. If a video yields suspiciously few keyframes (e.g. < 1 per 15 s), fall back
to fixed 1 frame / 2 s sampling for that video.

### Screen classification

Run RapidOCR on each sampled frame (640 px wide). Classify with keyword rules over the
detected text (case/accent-insensitive):

- `result`: `VICTORY` or `DEFEAT` as a large centred word.
- `draft`: any phase title (`Fase Ban`, `Tim Lawan Memilih`, `Timmu Memilih`,
  `Musuh Memilih`, `Harus Ban`, `Perlihatkan Dahulu`, plus English variants
  `Ban Phase`, `Enemy is Picking`, `Your Team is Picking`) **or** the tab row
  `Semua` + `Tank` + `Fighter` + `Assassin` + `Marksman` + `Mage` + `Support`.
- `lobby` / `queue`: ranked-lobby or matchmaking text (`Mulai Game`, `Mulai`,
  `Mencari Lawan`, rank-tier names such as `Mythic`, `Immortal`, `Legend`, `Epic`,
  `Grandmaster`, `Master`, `Elite`, `Warrior`, `Glory`, and `Rank`/star counters).
- `other`: everything else.

`draft` frames separated by ≤ 60 s form one **draft session**; `result` frames
separated by ≤ 60 s form one **result event**. Store every sampled frame's
classification and OCR words in `screens.jsonl`.

### Mode verification (ranked only)

A draft is kept only when ranked evidence is found; otherwise it is dropped with skip
reason `unranked_or_unverified_mode`.

- **Lobby/queue evidence (required):** look at sampled `lobby`/`queue` frames in the
  window from 10 min before the draft session to the draft start (last frame wins).
  Accept when they carry a ranked indicator: a rank-tier label (`Mythic`, `Immortal`,
  `Legend`, `Epic`, `Grandmaster`, `Master`, `Elite`, `Warrior`, `Glory`) or a rank
  counter (`Rank <n>`, stars) together with lobby/mode text (`Mulai Game` /
  `Ranked` / `Peringkat`). The custom-room lobby (room slots, no rank badge) does not
  match. If no lobby/queue frame was sampled in that window, the draft is unverified
  and dropped.
- **Draft-screen corroboration:** the enemy column reads `Player 1`…`Player 5`
  (matchmaking hides enemy names) rather than real player names, and ally rows carry
  the streamer's highlighted row. This is recorded as evidence but does not by itself
  prove ranked.
- **Fallback evidence:** if the pre-draft lobby is not visible (streamer was already
  in queue when recording), accept only a post-result ranked signal within 3 min of
  the result event (rank-points/MMR change or rank banner). Otherwise drop.
- Store `mode = ranked` and `ranked_evidence` (e.g. `lobby_rank_badge`,
  `lobby_rank_badge+placeholders`, `post_result_mmr`) on every accepted row; the
  exact keyword set and window are calibrated in the spike against a real ranked
  VOD and, if available, a custom-room segment from the same channel (must be
  rejected).
- Summary counts dropped drafts under `unranked_or_unverified_mode` per channel.

### Draft extraction

- Candidate frames for a session are its last keyframes (up to the last 30 s) plus
  any frame whose OCR saw the grid. For each candidate, decode the full-resolution
  frame and evaluate the 20 fixed slots of the layout profile.
- **Layout profile `full_720p`** — normalized (0..1) slot rectangles for a full-frame
  16:9 game viewport, scaled to the frame size: 5 blue bans (top-left row), 5 red bans
  (top-right row), 5 blue picks (left column, ally = streamer's team), 5 red picks
  (right column). Coordinates are calibrated once during implementation from real
  draft frames (e.g. `blue_picks` portraits around x≈0.02–0.11, rows at
  y≈0.07/0.21/0.34/0.48/0.61 of height; bans around y≈0.035; red mirrored at the
  right edge). A per-channel override (viewport rect / slot adjustment) can be added
  to the profile table if a streamer's layout differs; channels that fail calibration
  are skipped and reported.
- **Hero matching:** template bank of the 134 Rone portraits, cached as 64×64 RGB.
  Each slot crop is resized to 64×64 and compared by normalized correlation on the
  central face region (circle mask). Best template = slot hero. Accept a slot when
  top score ≥ threshold and the margin over the runner-up ≥ threshold (start
  0.75 / 0.08, calibrated on real frames). Blue/red picks and bans are each matched
  independently.
- **Candidate selection:** prefer the latest candidate frame where all 10 pick slots
  and all 10 ban slots are accepted and the game passes validation. If bans are
  incomplete, retry earlier frames; if 10 bans cannot be completed on any frame, keep
  the game only if all 10 picks are complete and report `bans_complete=false`.
- **Validation** (mirrors `load_scraped_games`): 5 distinct picks per side, picks
  disjoint between sides, no hero both picked and banned, bans distinct within a side
  (duplicate blind bans across sides are allowed), known canonical hero names.
  Failing candidates are dropped and counted under the skip reason.

### Result association and winner

Each `result` event is paired with the latest draft session that ended before it and
has no result yet, requiring the gap to be between 2 min (skip instant lobby resets)
and 45 min (longest games + MVP screen). `blue_win = 1` for `VICTORY`, `0` for
`DEFEAT` (blue = the left/ally side = the streamer's team). Draft sessions without a
result and result events without a prior draft are dropped and counted.

### Output schema

CSV columns (union of the repo's scraped-draft columns and provenance):

```
game_id, source, date, blue_team, red_team,
blue_heroes, red_heroes, blue_bans, red_bans, blue_win,
tournament, tier, page, series_id, game_number, duration_seconds,
best_of, map_name, source_url,
channel, channel_id, video_id, timestamp_s, mode, ranked_evidence,
bans_complete, match_confidence
```

- `source` = `youtube`; `blue_team` = streamer/channel name; `red_team` = `""`;
  `tournament` = `Ranked`; `mode` = `ranked`; `ranked_evidence` = evidence code(s);
  `tier`/`page`/`best_of`/`map_name` empty;
  `duration_seconds` empty; `series_id` = `video_id`;
  `game_number` = 1-based index within the video;
  `game_id` = `youtube:<video_id>:<draft_end_s>`;
  `source_url` = `https://www.youtube.com/watch?v=<video_id>&t=<draft_end_s>s`.
- Hero lists are JSON arrays in the same style as the Liquipedia scrape CSVs.
- `date` = video `upload_date` (YYYY-MM-DD); `timestamp_s` = draft end position in the
  video; `bans_complete` = `true`/`false`; `match_confidence` = minimum accepted slot
  score (0–1).

**Dedupe:** canonical key `date | sorted(blue_heroes) | sorted(red_heroes) | blue_win`
(the same idea as the repo overlap key). Keep the first seen (newest video processed
first); duplicates are counted.

**Summary JSON:** source/attribution, channels processed (id, name, videos scanned,
games), totals (videos scanned, sampled frames, draft sessions, result events, games
written, duplicates, skipped by reason), date range, blue win rate, heroes with picks,
and the CSV SHA-256.

### Tests and docs

- `pipeline/tests/test_streamer_vods.py` (offline, synthetic): OCR keyword
  classification (draft/result/lobby/other); mode verification (ranked lobby accepted,
  custom-room lobby rejected, unverified dropped); session and result
  grouping/association; synthetic-image hero matcher (threshold/margin behaviour);
  slot scaling for 720p and other 16:9 sizes; validation/dedupe/CSV+summary build
  from fixture games; command construction and cache-skip logic with an injected
  runner.
- Update `docs/data-and-commands.md` (command table + data source row),
  `data/external/SOURCES.md` (YouTube channel attribution and "derived match records
  only" note), and the README data line if appropriate.
- Keep existing Python and Node test suites passing.

### Initial channels and scope

- Sorman — `UCKDyQSOOZkO-pVMssEjqhqQ` (active daily long MLBB ranked streams).
- Dagon Gaming — `UCa4Wknt_b-s_Zr15ezGXykA` (long solo-rank streams).
- HIKARI Mlbb — `UCkXKSVgwhwGVsE8_1nznbGg` (Immortal rank-push streams).

Channels are a constant list in the module; `--channel` accepts any other channel
URL/id. First run validates on one Sorman VOD; after accuracy is confirmed, collect
the newest ~2 eligible VODs per channel (≈ 6 VODs, target roughly 40–80 games) and
commit the CSV + summary. More VODs can be processed later without code changes.

## Verification

1. Calibration spike (first implementation step, on real frames from a Sorman VOD):
   confirm the layout coordinates and that Rone templates match draft pick/ban
   icons; confirm RapidOCR reads draft phase text, lobby rank text and
   VICTORY/DEFEAT; confirm a ranked match is accepted and (if a custom/mabar segment
   is present) rejected.
2. Run `collect --review` end-to-end on one Sorman VOD. `--review` writes per-game
   review artefacts under `videos/<id>/review/` (contact sheet of the 20 slot crops
   against their matched templates + result frame, and a text line of timestamps).
   **Every extracted game of the first VOD is hand-checked for picks, bans, winner
   and mode; all must be 100% correct before moving on.** Recall (games found ÷
   matches visible in the VOD) is measured and reported but not gated. Tune
   thresholds or fix the matcher until the bar is met; drop unverified games.
3. Run the full Python unittest suite and Node tests.
4. For each later channel: hand-check 10 random extracted games (same artefacts);
   **all 10 must be 100% correct**, otherwise tune thresholds and re-check, or drop
   that channel. Report games collected, per-channel counts, skip reasons, recall
   estimate and any channel/layout that failed calibration.

## Risks

- **Streamer overlays / non-full-frame layouts** can hide slots or move the UI;
  mitigated by the layout profile, candidate-frame retry and validation-driven drop.
  A channel whose layout doesn't calibrate is skipped, not guessed.
- **Hero icon mismatch** on low-quality/skinned frames; mitigated by score+margin
  thresholds, multi-frame consensus and the fallback of harvesting templates from the
  hero grid (OCR name under each grid icon) within the same VOD if Rone portraits
  prove insufficient.
- **Keyframe density** varies; fallback fixed-interval sampling covers sparse GOPs.
- **Download time** dominates (≈ 20–35 min per 3–4 h VOD at the observed rate);
  caching makes re-runs cheap.
- **Brief result screen** could be missed by keyframes; if the first VOD shows misses,
  sample the period after a draft at a higher rate.
- **Mode misclassification** (ranked vs custom/classic): mitigated by requiring the
  lobby rank signal, rejecting unverified drafts, and checking for custom-room
  segments (must be rejected) in the spike.

## Full-fidelity capture (2026-12-30 scope update)

The user asked to collect all data that could be useful later so the streams never
need to be re-collected. Added to the pipeline (implementation plan Task 10):

- **Raw archive stays complete under `data/raw/youtube/`**: downloaded video, sampled
  640px keyframe JPEGs, `meta.json`, `screens.jsonl`, `games.json` and review sheets are
  kept (never deleted). `screens.jsonl` now stores every OCR line with its original
  text, confidence and bounding box (`lines`) alongside the normalised `words`, the
  screen file name, and a `postgame` screen label for MVP/scoreboard frames, so future
  fields (KDA, gold, medals, duration, items, player names) can be re-derived offline
  without downloading or OCR-ing again.
- **All events are kept**, not just accepted games: `games.json` gains `events` (every
  draft session with start/end, ranked flag/evidence, result time and outcome, including
  unranked/custom drafts and drafts without a result) and `unmatched_results`.
- **Richer per-game fields** (stored in `games.json` and appended to the CSV):
  `draft_start_s`, `draft_duration_s`, `result_t`, result OCR words, approximate pick
  orders (`blue_pick_order`, `red_pick_order`, derived from when each hero first
  appears in the draft session's sampled frames) and `postgame_t` (post-result
  scoreboard frame timestamps for later stat parsing).
- **Archive stats in the summary**: video bytes, frame files and OCR line counts.

## Follow-ups (out of scope)

- Load `youtube_streamer_games.csv` in `pipeline/external_data.py` / overlap report.
- Train or evaluate the `Ranked` lens on these ranked outcomes.
