"""Load, validate and summarize the vendored Liquipedia MPL draft CSV."""

import csv
import hashlib
import re
from collections import Counter
from datetime import datetime
from pathlib import Path

from pipeline import config
from pipeline.names import normalize_name

PICK_COLS = [f"{side}_h{i}" for side in ("blue", "red") for i in range(1, 6)]
BAN_COLS = [f"{side}_b{i}" for side in ("blue", "red") for i in range(1, 6)]
_DATE_RE = re.compile(r"([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?\s*[.,]?\s*(\d{4})")
_ORDINAL_DATE_RE = re.compile(r"(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})")


def _normalized_month(month):
    text = str(month or "").strip().capitalize()
    return "Sep" if text == "Sept" else text
_ISO_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})")
_COMPACT_ISO_RE = re.compile(r"^(\d{4})-(\d{2})(\d{2})\b")
_DURATION_RE = re.compile(r"^(\d{1,3}):(\d{2})$")


def parse_liquipedia_date(raw):
    text = str(raw or "").strip()
    if not text:
        return ""
    iso = _ISO_RE.match(text)
    if iso:
        return iso.group(1)
    compact = _COMPACT_ISO_RE.match(text)
    if compact:
        year, month, day = compact.groups()
        try:
            return datetime.strptime(f"{year}-{month}-{day}", "%Y-%m-%d").strftime("%Y-%m-%d")
        except ValueError:
            pass
    ordinal = _ORDINAL_DATE_RE.search(text)
    if ordinal:
        day, month, year = ordinal.groups()
        month = _normalized_month(month)
        for fmt in ("%d %B %Y", "%d %b %Y"):
            try:
                return datetime.strptime(f"{day} {month} {year}", fmt).strftime("%Y-%m-%d")
            except ValueError:
                continue
    match = _DATE_RE.search(text)
    if match:
        month, day, year = match.groups()
        month = _normalized_month(month)
        for fmt in ("%B %d %Y", "%b %d %Y"):
            try:
                return datetime.strptime(f"{month} {day} {year}", fmt).strftime("%Y-%m-%d")
            except ValueError:
                continue
    return text[:10]


def parse_duration(raw):
    text = str(raw or "").strip()
    match = _DURATION_RE.match(text)
    if not match:
        return None
    minutes, seconds = int(match.group(1)), int(match.group(2))
    if seconds >= 60:
        return None
    return minutes * 60 + seconds


def _slug(value):
    return re.sub(r"[^a-z0-9]+", "-", str(value).lower()).strip("-") or "page"


def _parse_blue_win(raw):
    text = str(raw or "").strip()
    if text in ("0", "1"):
        return int(text)
    return None


def load_liquipedia_games(csv_path, heroes):
    """Validate CSV rows and return ``{"games": [...], "summary": {...}}``."""
    csv_path = Path(csv_path)
    raw_bytes = csv_path.read_bytes()
    csv_sha256 = hashlib.sha256(raw_bytes).hexdigest()

    name_lookup = {}
    for hero in heroes:
        canonical = str(hero["name"])
        name_lookup[normalize_name(canonical)] = canonical

    def resolve(raw):
        return name_lookup.get(normalize_name(raw))

    skipped = Counter()
    unresolved_ban_names = set()
    unresolved_picks = set()
    games = []
    raw_rows = 0

    reader = csv.DictReader(raw_bytes.decode("utf-8").splitlines())
    for row in reader:
        raw_rows += 1
        slots = {col: (row.get(col) or "").strip() for col in PICK_COLS + BAN_COLS}
        blue_pick_raw = [slots[f"blue_h{i}"] for i in range(1, 6)]
        red_pick_raw = [slots[f"red_h{i}"] for i in range(1, 6)]
        blue_ban_raw = [slots[f"blue_b{i}"] for i in range(1, 6)]
        red_ban_raw = [slots[f"red_b{i}"] for i in range(1, 6)]

        if any(not slots[col] for col in PICK_COLS + BAN_COLS):
            skipped["empty_slot"] += 1
            continue

        blue_picks = [resolve(raw) for raw in blue_pick_raw]
        red_picks = [resolve(raw) for raw in red_pick_raw]
        unknown_picks = [
            raw
            for raw, canon in zip(blue_pick_raw + red_pick_raw, blue_picks + red_picks)
            if canon is None
        ]
        if unknown_picks:
            skipped["unresolved_pick"] += 1
            for raw in unknown_picks:
                unresolved_picks.add(raw.strip().lower())
            continue

        if len(set(blue_picks)) < 5 or len(set(red_picks)) < 5:
            skipped["dup_pick_team"] += 1
            continue
        if set(blue_picks) & set(red_picks):
            skipped["pick_both"] += 1
            continue

        row_unresolved_bans = set()

        def resolve_ban_list(raw_list):
            resolved = []
            for raw in raw_list:
                canonical = resolve(raw)
                if canonical is None:
                    row_unresolved_bans.add(raw.strip().lower())
                else:
                    resolved.append(canonical)
            return resolved

        blue_bans = resolve_ban_list(blue_ban_raw)
        red_bans = resolve_ban_list(red_ban_raw)
        picked = set(blue_picks) | set(red_picks)
        if picked & (set(blue_bans) | set(red_bans)):
            skipped["pick_and_ban"] += 1
            continue

        def ban_keys(raw_list):
            keys = []
            for raw in raw_list:
                canonical = resolve(raw)
                keys.append(
                    canonical if canonical is not None else f"unresolved:{normalize_name(raw)}"
                )
            return keys

        if len(set(ban_keys(blue_ban_raw))) < 5 or len(set(ban_keys(red_ban_raw))) < 5:
            skipped["dup_ban_same_team"] += 1
            continue

        blue_win = _parse_blue_win(row.get("blue_win"))
        if blue_win is None:
            skipped["invalid_blue_win"] += 1
            continue

        unresolved_ban_names.update(row_unresolved_bans)
        league = (row.get("league") or "").strip()
        season_raw = (row.get("season") or "").strip()
        page = (row.get("page") or "").strip()
        date = parse_liquipedia_date(row.get("date"))
        game_raw = (row.get("game") or "").strip()
        try:
            season = int(season_raw)
        except ValueError:
            season = season_raw
        try:
            game_number = int(game_raw)
        except ValueError:
            game_number = game_raw
        blue_team = (row.get("blue_team") or "").strip()
        red_team = (row.get("red_team") or "").strip()
        pair = "|".join(sorted([blue_team.lower(), red_team.lower()]))
        series_id = f"{league}:{season}:{page}:{date}:{pair}"
        game_id = (
            f"liquipedia:{league}:{season}:{_slug(page)}:{date}:{game_number}:"
            f"{blue_team}:{red_team}"
        )
        games.append(
            {
                "game_id": game_id,
                "source": "liquipedia",
                "league": league,
                "season": season,
                "page": page,
                "date": date,
                "game_number": game_number,
                "blue_team": blue_team,
                "red_team": red_team,
                "blue_heroes": blue_picks,
                "red_heroes": red_picks,
                "blue_bans": blue_bans,
                "red_bans": red_bans,
                "blue_win": blue_win,
                "duration_seconds": parse_duration(row.get("length")),
                "series_id": series_id,
            }
        )

    leagues = Counter(g["league"] for g in games)
    seasons = Counter(str(g["season"]) for g in games)
    dates = sorted(g["date"] for g in games if g["date"])
    blue_wins = sum(g["blue_win"] for g in games)
    summary = {
        "rawRows": raw_rows,
        "games": len(games),
        "series": len({g["series_id"] for g in games}),
        "skippedRows": sum(skipped.values()),
        "skippedReasons": dict(sorted(skipped.items())),
        "unresolvedBanNames": sorted(unresolved_ban_names),
        "unresolvedPicks": sorted(unresolved_picks),
        "leagues": dict(leagues),
        "seasons": dict(seasons),
        "dateRange": {
            "oldest": dates[0] if dates else None,
            "latest": dates[-1] if dates else None,
        },
        "blueWinRate": (blue_wins / len(games)) if games else None,
        "csvSha256": csv_sha256,
        "csvRetrievedAt": config.CSV_RETRIEVED_AT,
    }
    return {"games": games, "summary": summary}


def compute_pro_hero_stats(games, heroes):
    """Per-hero pro pick/ban/win aggregates keyed by ``str(hero["id"])``."""
    by_name = {str(hero["name"]): str(hero["id"]) for hero in heroes}
    counts = {
        str(hero["id"]): {"picks": 0, "wins": 0, "bans": 0} for hero in heroes
    }
    total = len(games)
    for game in games:
        blue_win = int(game["blue_win"])
        for side, picks in (("blue", game["blue_heroes"]), ("red", game["red_heroes"])):
            won = blue_win if side == "blue" else 1 - blue_win
            for name in picks:
                entry = counts.get(by_name.get(str(name), ""))
                if entry is not None:
                    entry["picks"] += 1
                    entry["wins"] += won
        banned = set(game.get("blue_bans", [])) | set(game.get("red_bans", []))
        for name in banned:
            entry = counts.get(by_name.get(str(name), ""))
            if entry is not None:
                entry["bans"] += 1

    stats = {}
    for hero in heroes:
        key = str(hero["id"])
        entry = counts[key]
        picks, wins, bans = entry["picks"], entry["wins"], entry["bans"]
        pick_rate = (picks / total) if total else 0.0
        ban_rate = (bans / total) if total else 0.0
        stats[key] = {
            "picks": picks,
            "wins": wins,
            "winRate": (wins / picks) if picks else None,
            "pickRate": pick_rate,
            "bans": bans,
            "banRate": ban_rate,
            "presence": pick_rate + ban_rate,
        }
    return stats
