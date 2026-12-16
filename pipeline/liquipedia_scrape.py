"""Scrape current Liquipedia Mobile Legends tournament pages through the MediaWiki API.

The source pages store each map's picks and bans in ``{{Map}}`` template parameters
(``t1h1..5`` / ``t2h1..5``, ``t1b1..7`` / ``t2b1..7``). We fetch wikitext, not HTML,
cache every page under data/raw/liquipedia, and parse balanced templates.

Liquipedia content is CC BY-SA 3.0. Requests are serialized with a >=3 second gap.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from . import config
from .fetch import load_raw, raw_exists, write_raw
from .liquipedia import parse_duration, parse_liquipedia_date
from .names import normalize_name

API_URL = "https://liquipedia.net/mobilelegends/api.php"
PAGE_BASE = "https://liquipedia.net/mobilelegends/"
USER_AGENT = "mlbb-draft-assistant/0.3 (personal data inventory; Liquipedia API)"
RAW_DIR = config.DATA_RAW / "liquipedia"
MIN_INTERVAL = 3.0
EXCLUDE_STAGE = re.compile(
    r"/(?:Statistics|Qualification|Additional Content|National|Ranking|Coaches|Overview)\b",
    re.IGNORECASE,
)
INCLUDE_STAGE = re.compile(
    r"/(?:Group(?: Stage)?|Playoffs?|Knockout Stage|Swiss Stage|Wildcard|Regular Season|"
    r"Play-?in(?:s)?|Finals?|Main Event|Showmatch|Battle for Third)\b",
    re.IGNORECASE,
)
COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)


def _utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def stage_candidates(titles):
    return [
        title
        for title in titles
        if INCLUDE_STAGE.search(title) and not EXCLUDE_STAGE.search(title)
    ]


def _balanced_templates(text: str, name: str):
    pattern = re.compile(r"\{\{\s*" + re.escape(name) + r"\b", re.IGNORECASE)
    results = []
    position = 0
    while True:
        match = pattern.search(text, position)
        if not match:
            break
        start = match.start()
        depth = 0
        index = start
        while index < len(text) - 1:
            if text.startswith("{{", index):
                depth += 1
                index += 2
                continue
            if text.startswith("}}", index):
                depth -= 1
                index += 2
                if depth == 0:
                    break
                continue
            index += 1
        results.append(text[start:index])
        position = index
    return results


def _split_params(template: str):
    inner = template[2:-2] if template.startswith("{{") and template.endswith("}}") else template
    parts = []
    current = []
    depth = 0
    index = 0
    while index < len(inner):
        if inner.startswith("{{", index):
            depth += 1
            current.append("{{")
            index += 2
            continue
        if inner.startswith("}}", index):
            depth -= 1
            current.append("}}")
            index += 2
            continue
        char = inner[index]
        if char == "|" and depth == 0:
            parts.append("".join(current).strip())
            current = []
        else:
            current.append(char)
        index += 1
    parts.append("".join(current).strip())
    params = {}
    for part in parts[1:]:
        if "=" not in part:
            continue
        key, value = part.split("=", 1)
        key = key.strip().lower()
        if key:
            params[key] = value.strip()
    return params


def _team(value: str) -> str:
    text = str(value or "").strip()
    match = re.search(r"\{\{\s*TeamOpponent\s*\|\s*([^}|]+)", text, re.IGNORECASE)
    if match:
        text = match.group(1).strip()
    text = re.sub(r"\[\[([^]|]+)\|([^]]+)\]\]", r"\2", text)
    text = re.sub(r"\[\[([^]]+)\]\]", r"\1", text)
    return text.strip()


def _hero_list(params, prefix):
    heroes = []
    for index in range(1, 6):
        value = str(params.get(f"{prefix}{index}", "")).strip().lower()
        if not value or value in {"tbd", "transparent", "nohero", "none", "default", "nan", "unknown", "?"}:
            return None
        heroes.append(value)
    return heroes


def _ban_list(params, prefix):
    bans = []
    for index in range(1, 8):
        value = str(params.get(f"{prefix}{index}", "")).strip().lower()
        if not value or value in {"tbd", "transparent", "nohero", "none", "default", "nan", "unknown", "?"}:
            continue
        bans.append(value)
    return bans


def parse_wikitext_page(text, page_title, tournament=None, tier=None):
    text = COMMENT_RE.sub(" ", text)
    games = []
    for match_index, block in enumerate(_balanced_templates(text, "Match"), start=1):
        match = _split_params(block)
        team1 = _team(match.get("opponent1", ""))
        team2 = _team(match.get("opponent2", ""))
        if not team1 or not team2:
            continue
        date = parse_liquipedia_date(match.get("date", ""))
        if not date:
            continue
        bestof_raw = str(match.get("bestof", "")).strip()
        try:
            bestof = int(bestof_raw)
        except ValueError:
            bestof = None
        match_games = 0
        for map_block in _balanced_templates(block, "Map"):
            params = _split_params(map_block)
            if str(params.get("finished", "")).strip().lower() == "skip":
                continue
            side1 = str(params.get("team1side", "")).strip().lower()
            side2 = str(params.get("team2side", "")).strip().lower()
            if side1 not in ("blue", "red") or side2 not in ("blue", "red") or side1 == side2:
                continue
            try:
                winner_index = int(str(params.get("winner", "")).strip())
            except ValueError:
                continue
            if winner_index not in (1, 2):
                continue
            team1_heroes = _hero_list(params, "t1h")
            team2_heroes = _hero_list(params, "t2h")
            if team1_heroes is None or team2_heroes is None:
                continue
            if len(set(team1_heroes)) != 5 or len(set(team2_heroes)) != 5:
                continue
            if set(team1_heroes) & set(team2_heroes):
                continue
            team1_bans = _ban_list(params, "t1b")
            team2_bans = _ban_list(params, "t2b")
            if len(set(team1_bans)) != len(team1_bans) or len(set(team2_bans)) != len(team2_bans):
                continue
            picked = set(team1_heroes) | set(team2_heroes)
            if picked & (set(team1_bans) | set(team2_bans)):
                continue
            if side1 == "blue":
                blue_team, red_team = team1, team2
                blue_heroes, red_heroes = team1_heroes, team2_heroes
                blue_bans, red_bans = team1_bans, team2_bans
                blue_win = int(winner_index == 1)
            else:
                blue_team, red_team = team2, team1
                blue_heroes, red_heroes = team2_heroes, team1_heroes
                blue_bans, red_bans = team2_bans, team1_bans
                blue_win = int(winner_index == 2)
            match_games += 1
            pair = "|".join(sorted([blue_team.lower(), red_team.lower()]))
            game = {
                "source": "liquipedia-scrape",
                "tournament": tournament or page_title.split("/", 1)[0],
                "tier": tier or "",
                "page": page_title,
                "date": date,
                "series_id": f"{page_title}:{date}:{pair}",
                "game_number": match_games,
                "blue_team": blue_team,
                "red_team": red_team,
                "blue_heroes": blue_heroes,
                "red_heroes": red_heroes,
                "blue_bans": blue_bans,
                "red_bans": red_bans,
                "blue_win": blue_win,
                "duration_seconds": parse_duration(params.get("length")),
                "best_of": bestof,
                "map_name": str(params.get("mapmode", "")).strip(),
                "source_url": PAGE_BASE + page_title.replace(" ", "_"),
            }
            game["game_id"] = (
                f"liquipedia-scrape:{page_title}:{date}:{match_index}:{match_games}:"
                f"{blue_team}:{red_team}"
            )
            games.append(game)
    return games


class LiquipediaClient:
    def __init__(self, raw_dir=RAW_DIR, min_interval=MIN_INTERVAL, session=None):
        self.raw_dir = Path(raw_dir)
        self.min_interval = min_interval
        self.session = session or requests.Session()
        self.session.headers.update({"User-Agent": USER_AGENT, "Accept": "application/json"})
        self._last_request = None

    def _throttle(self):
        if self._last_request is not None:
            elapsed = time.monotonic() - self._last_request
            if elapsed < self.min_interval:
                time.sleep(self.min_interval - elapsed)
        self._last_request = time.monotonic()

    def _api(self, params, cache_name, force=False):
        if not force and raw_exists(self.raw_dir, cache_name):
            return load_raw(self.raw_dir, cache_name)
        for attempt in range(4):
            self._throttle()
            response = self.session.get(API_URL, params=params, timeout=60)
            if response.status_code in (429, 500, 502, 503, 504):
                time.sleep(self.min_interval * (attempt + 1))
                continue
            response.raise_for_status()
            body = response.json()
            write_raw(
                self.raw_dir,
                cache_name,
                path="liquipedia:" + str(params.get("titles") or params.get("cmtitle") or params.get("apprefix")),
                body=body,
                fetched_at=_utc_now(),
            )
            return body
        raise RuntimeError(f"Liquipedia API failed for {cache_name}")

    def wikitext(self, title, force=False):
        cache_name = "page_" + re.sub(r"[^a-zA-Z0-9]+", "_", title).strip("_").lower()
        if not force and raw_exists(self.raw_dir, cache_name):
            body = load_raw(self.raw_dir, cache_name)
        else:
            body = self._api(
                {
                    "action": "query",
                    "format": "json",
                    "prop": "revisions",
                    "rvprop": "content",
                    "rvslots": "main",
                    "titles": title,
                },
                cache_name,
                force=force,
            )
        pages = body.get("query", {}).get("pages", {})
        page = next(iter(pages.values()), {})
        if "missing" in page:
            return ""
        revisions = page.get("revisions") or []
        if not revisions:
            return ""
        return revisions[0].get("slots", {}).get("main", {}).get("*", "")

    def category_members(self, category, limit=500, force=False):
        cache_name = "category_" + re.sub(r"[^a-zA-Z0-9]+", "_", category).strip("_").lower()
        body = self._api(
            {
                "action": "query",
                "format": "json",
                "list": "categorymembers",
                "cmtitle": f"Category:{category}",
                "cmlimit": str(limit),
            },
            cache_name,
            force=force,
        )
        return [item["title"] for item in body.get("query", {}).get("categorymembers", [])]

    def category_members_all(self, category, limit=500, force=False):
        titles = []
        continuation = None
        page = 0
        while True:
            params = {
                "action": "query",
                "format": "json",
                "list": "categorymembers",
                "cmtitle": f"Category:{category}",
                "cmlimit": str(limit),
            }
            if continuation:
                params["cmcontinue"] = continuation
            cache_name = (
                "category_all_"
                + re.sub(r"[^a-zA-Z0-9]+", "_", category).strip("_").lower()
                + f"_{page}"
            )
            body = self._api(params, cache_name, force=force)
            titles.extend(
                item["title"] for item in body.get("query", {}).get("categorymembers", [])
            )
            continuation = body.get("continue", {}).get("cmcontinue")
            if not continuation:
                break
            page += 1
        return titles

    def subpages(self, prefix, limit=500, force=False):
        cache_name = "prefix_" + re.sub(r"[^a-zA-Z0-9]+", "_", prefix).strip("_").lower()
        body = self._api(
            {
                "action": "query",
                "format": "json",
                "list": "allpages",
                "apprefix": prefix,
                "aplimit": str(limit),
            },
            cache_name,
            force=force,
        )
        return [item["title"] for item in body.get("query", {}).get("allpages", [])]


DEFAULT_TOURNAMENTS = [
    "M6 World Championship",
    "M7 World Championship",
    "M8 World Championship",
    "MSC/2024",
    "MSC/2025",
    "MSC/2026",
    "Esports Nations Cup/2026",
    "Games of the Future/2026",
    "MLBB Women's Invitational/2024",
    "MLBB Women's Invitational/2025",
    "MLBB Women's International/2026",
    "NACT/2025/Spring",
    "Copa da Freya",
    "SILAB: Road to MWI",
    # Regional MPL seasons in the gap between the historical consolidation
    # (through April 2024) and the current S16-S18 training CSV.
    "MPL/Philippines/Season 13",
    "MPL/Philippines/Season 14",
    "MPL/Philippines/Season 15",
    "MPL/Indonesia/Season 13",
    "MPL/Indonesia/Season 14",
    "MPL/Indonesia/Season 15",
    "MPL/Malaysia/Season 13",
    "MPL/Malaysia/Season 14",
    "MPL/Malaysia/Season 15",
    "MPL/Singapore/Season 10",
    "MPL/Singapore/Season 11",
    "MPL/Singapore/Season 12",
    "MPL/Cambodia/Season 9",
    "MPL/Cambodia/Season 10",
    "MPL/Cambodia/Season 11",
]


def scrape_tournament(client, title, tier="S-Tier", force=False):
    main = client.wikitext(title, force=force)
    games = parse_wikitext_page(main, title, tournament=title, tier=tier)
    pages = [title] + stage_candidates(client.subpages(title + "/", force=force))
    for page in pages:
        if page == title:
            continue
        text = client.wikitext(page, force=force)
        games.extend(parse_wikitext_page(text, page, tournament=title, tier=tier))
    deduped = {}
    for game in games:
        deduped.setdefault(game["game_id"], game)
    return list(deduped.values())


def scrape_tournaments(titles, raw_dir=RAW_DIR, force=False, tier="S-Tier"):
    client = LiquipediaClient(raw_dir=raw_dir)
    games = []
    summaries = []
    for title in titles:
        try:
            found = scrape_tournament(client, title, tier=tier, force=force)
        except Exception as exc:  # noqa: BLE001 - report per tournament
            summaries.append(
                {"tournament": title, "tier": tier, "games": 0, "error": f"{type(exc).__name__}: {exc}"}
            )
            continue
        games.extend(found)
        summaries.append({"tournament": title, "tier": tier, "games": len(found), "error": None})
    return games, summaries


def _json_array(value):
    if isinstance(value, list):
        return value
    try:
        parsed = json.loads(value or "[]")
    except (TypeError, ValueError):
        return []
    return parsed if isinstance(parsed, list) else []


SCRAPE_HERO_ALIASES = {
    "bal": "Balmond",
    "chang": "Chang'e",
    "hc": "Helcurt",
    "js": "Johnson",
    "matilda": "Mathilda",
    "pove": "Phoveus",
    "val": "Valentina",
    "zx": "Zhuxin",
}


def _resolve_scraped_hero(lookup, name):
    canonical = lookup.get(normalize_name(name))
    if canonical is not None:
        return canonical
    aliased = SCRAPE_HERO_ALIASES.get(normalize_name(name))
    if aliased is not None:
        return lookup.get(normalize_name(aliased))
    return None


def load_scraped_games(csv_path, heroes):
    csv_path = Path(csv_path)
    raw_bytes = csv_path.read_bytes()
    lookup = {normalize_name(hero["name"]): str(hero["name"]) for hero in heroes}
    skipped = Counter()
    unresolved_picks = set()
    unresolved_ban_names = set()
    games = []
    raw_rows = 0

    with csv_path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            raw_rows += 1
            date = str(row.get("date") or "").strip()
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
                skipped["bad_date"] += 1
                continue
            side_picks = {}
            unknown_picks = []
            for side in ("blue", "red"):
                resolved = []
                for name in _json_array(row.get(f"{side}_heroes")):
                    canonical = _resolve_scraped_hero(lookup, name)
                    if canonical is None:
                        unknown_picks.append(str(name))
                    else:
                        resolved.append(canonical)
                side_picks[side] = resolved
            if unknown_picks:
                skipped["unresolved_pick"] += 1
                unresolved_picks.update(name.strip().lower() for name in unknown_picks)
                continue
            blue_heroes, red_heroes = side_picks["blue"], side_picks["red"]
            if len(blue_heroes) != 5 or len(red_heroes) != 5:
                skipped["bad_count"] += 1
                continue
            if len(set(blue_heroes)) != 5 or len(set(red_heroes)) != 5:
                skipped["dup_pick"] += 1
                continue
            if set(blue_heroes) & set(red_heroes):
                skipped["pick_both"] += 1
                continue
            row_unknown_bans = []
            side_bans = {}
            for side in ("blue", "red"):
                resolved = []
                for name in _json_array(row.get(f"{side}_bans")):
                    canonical = _resolve_scraped_hero(lookup, name)
                    if canonical is None:
                        row_unknown_bans.append(str(name))
                    else:
                        resolved.append(canonical)
                side_bans[side] = resolved
            blue_bans, red_bans = side_bans["blue"], side_bans["red"]
            if (set(blue_heroes) | set(red_heroes)) & (set(blue_bans) | set(red_bans)):
                skipped["pick_and_ban"] += 1
                continue
            if len(set(blue_bans)) != len(blue_bans) or len(set(red_bans)) != len(red_bans):
                skipped["dup_ban"] += 1
                continue
            try:
                blue_win = int(str(row.get("blue_win") or "").strip())
            except ValueError:
                skipped["bad_result"] += 1
                continue
            if blue_win not in (0, 1):
                skipped["bad_result"] += 1
                continue
            unresolved_ban_names.update(name.strip().lower() for name in row_unknown_bans)
            game_number_raw = str(row.get("game_number") or "").strip()
            try:
                game_number = int(float(game_number_raw))
            except ValueError:
                game_number = game_number_raw
            try:
                duration = int(float(str(row.get("duration_seconds") or "")))
            except ValueError:
                duration = None
            try:
                bestof = int(float(str(row.get("best_of") or "")))
            except ValueError:
                bestof = None
            game = {
                "source": "liquipedia-scrape",
                "tournament": str(row.get("tournament") or "").strip(),
                "tier": str(row.get("tier") or "").strip(),
                "page": str(row.get("page") or "").strip(),
                "date": date,
                "series_id": str(row.get("series_id") or "").strip(),
                "game_number": game_number,
                "blue_team": str(row.get("blue_team") or "").strip(),
                "red_team": str(row.get("red_team") or "").strip(),
                "blue_heroes": blue_heroes,
                "red_heroes": red_heroes,
                "blue_bans": blue_bans,
                "red_bans": red_bans,
                "blue_win": blue_win,
                "duration_seconds": duration,
                "best_of": bestof,
                "map_name": str(row.get("map_name") or "").strip(),
                "source_url": str(row.get("source_url") or "").strip(),
                "game_id": str(row.get("game_id") or "").strip(),
            }
            games.append(game)

    dates = sorted(game["date"] for game in games)
    heroes_with_picks = {
        name for game in games for name in game["blue_heroes"] + game["red_heroes"]
    }
    summary = {
        "source": "liquipedia-s-tier-scrape",
        "license": "CC BY-SA 3.0",
        "retrievedAt": config.HISTORICAL_RETRIEVED_AT,
        "rawRows": raw_rows,
        "games": len(games),
        "skippedRows": sum(skipped.values()),
        "skippedReasons": dict(sorted(skipped.items())),
        "unresolvedPicks": sorted(unresolved_picks),
        "unresolvedBanNames": sorted(unresolved_ban_names),
        "tournaments": len({game["tournament"] for game in games}),
        "series": len({game["series_id"] for game in games}),
        "dateRange": {
            "oldest": dates[0] if dates else None,
            "latest": dates[-1] if dates else None,
        },
        "blueWinRate": (
            sum(game["blue_win"] for game in games) / len(games) if games else None
        ),
        "heroesWithPicks": len(heroes_with_picks),
        "csvSha256": hashlib.sha256(raw_bytes).hexdigest(),
    }
    return {"games": games, "summary": summary}


SUPPLEMENT_SOURCE = "liquipedia-scrape"
_MPL_TOURNAMENT_RE = re.compile(r"^MPL/([^/]+)/Season (\d+)$")
_MSC_TOURNAMENT_RE = re.compile(r"^MSC/(\d{4})$")
_M_SERIES_TOURNAMENT_RE = re.compile(r"^(M\d+) World Championship$")
# Regional side events nested under international pages (MLBB China, Myanmar qualifiers).
_SIDE_EVENT_PAGE_RE = re.compile(r"/(?:China|Myanmar)/")


def pro_league_season(tournament):
    """Map a scraped tournament title to the pro CSV's ``(league, season)`` fields.

    Returns ``None`` for events outside the tier-1 pro scope (regional MPL leagues,
    MSC and the M-series World Championships).
    """
    text = str(tournament or "").strip()
    mpl = _MPL_TOURNAMENT_RE.match(text)
    if mpl:
        return mpl.group(1), int(mpl.group(2))
    msc = _MSC_TOURNAMENT_RE.match(text)
    if msc:
        return "MSC", msc.group(1)
    m_series = _M_SERIES_TOURNAMENT_RE.match(text)
    if m_series:
        return "M-Series", m_series.group(1)
    return None


def _lineups(game):
    """Side-agnostic pair of sorted five-hero lineups."""
    return frozenset(
        (tuple(sorted(game["blue_heroes"])), tuple(sorted(game["red_heroes"])))
    )


def _draft_fingerprint(game):
    return (str(game.get("date") or ""), _lineups(game))


def select_pro_supplement(scraped_games, existing_games):
    """Pick tier-1 scraped games to train the Pro lens alongside the vendored CSV.

    ``scraped_games`` come from :func:`load_scraped_games` (hero names already
    canonical). Keeps regional MPL seasons, MSC and M-series main stages; drops
    women's, amateur and China/Myanmar side events, maps that repeat an earlier
    draft of the same series (wiki copy-paste), and any game whose date and both
    lineups already appear in ``existing_games``. Returned games use the same
    schema as :func:`pipeline.liquipedia.load_liquipedia_games`.
    """
    existing = {_draft_fingerprint(game) for game in existing_games}
    dropped = Counter()
    seen_series_drafts = set()
    games = []
    ordered = sorted(
        scraped_games,
        key=lambda g: (str(g.get("series_id") or ""), str(g.get("game_number") or ""), str(g.get("game_id") or "")),
    )
    for game in ordered:
        mapped = pro_league_season(game.get("tournament"))
        if mapped is None or _SIDE_EVENT_PAGE_RE.search(str(game.get("page") or "")):
            dropped["out_of_scope"] += 1
            continue
        series_draft = (str(game.get("series_id") or ""), _lineups(game))
        if series_draft in seen_series_drafts:
            dropped["repeated_draft_in_series"] += 1
            continue
        seen_series_drafts.add(series_draft)
        if _draft_fingerprint(game) in existing:
            dropped["already_in_csv"] += 1
            continue
        league, season = mapped
        games.append(
            {
                "game_id": str(game.get("game_id") or ""),
                "source": SUPPLEMENT_SOURCE,
                "league": league,
                "season": season,
                "tournament": str(game.get("tournament") or ""),
                "page": str(game.get("page") or ""),
                "date": str(game.get("date") or ""),
                "game_number": game.get("game_number"),
                "blue_team": str(game.get("blue_team") or ""),
                "red_team": str(game.get("red_team") or ""),
                "blue_heroes": list(game["blue_heroes"]),
                "red_heroes": list(game["red_heroes"]),
                "blue_bans": list(game.get("blue_bans") or []),
                "red_bans": list(game.get("red_bans") or []),
                "blue_win": int(game["blue_win"]),
                "duration_seconds": game.get("duration_seconds"),
                "series_id": str(game.get("series_id") or ""),
            }
        )
    games.sort(key=lambda g: (g["date"], g["series_id"], str(g["game_number"])))
    dates = [g["date"] for g in games]
    summary = {
        "source": SUPPLEMENT_SOURCE,
        "scope": "MPL regional seasons, MSC and M-series main stages",
        "candidateGames": len(scraped_games),
        "games": len(games),
        "series": len({g["series_id"] for g in games}),
        "droppedReasons": dict(sorted(dropped.items())),
        "leagues": dict(sorted(Counter(g["league"] for g in games).items())),
        "dateRange": {
            "oldest": min(dates) if dates else None,
            "latest": max(dates) if dates else None,
        },
    }
    return {"games": games, "summary": summary}


_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def select_pro_sa_supplement(scraped_batches, existing_games, *, min_date=config.PRO_MIN_DATE):
    """Select deduplicated 2024+ S-tier and A-tier scraped games for Pro Model v4.

    ``scraped_batches`` is an iterable of ``(tier_label, source_name, games)``
    where ``tier_label`` is ``"S"`` or ``"A"``. Batches are processed with ``"S"``
    strictly before ``"A"`` so S-tier metadata takes precedence on overlap.
    Each returned game carries both ``tier`` (``"S"`` or ``"A"``) and
    ``isTier1`` (``True`` only for S-tier MPL/MSC/M-Series main stages).
    """
    existing = {_draft_fingerprint(game) for game in existing_games}
    seen_selected = set()
    seen_series_drafts = set()
    dropped = Counter()
    games = []
    candidate_games = 0

    tier_rank = {"S": 0, "A": 1}
    ordered_batches = sorted(
        enumerate(scraped_batches),
        key=lambda item: (tier_rank.get(str(item[1][0]).upper(), 2), item[0]),
    )

    for _, (raw_tier, _source_name, batch_games) in ordered_batches:
        tier = "S" if str(raw_tier).strip().upper().startswith("S") else "A"
        candidate_games += len(batch_games)
        ordered = sorted(
            batch_games,
            key=lambda g: (
                str(g.get("series_id") or ""),
                str(g.get("game_number") or ""),
                str(g.get("game_id") or ""),
            ),
        )
        for game in ordered:
            date = str(game.get("date") or "").strip()[:10]
            if not _ISO_DATE_RE.match(date):
                dropped["missing_date"] += 1
                continue
            if min_date and date < str(min_date):
                dropped["before_min_date"] += 1
                continue
            series_draft = (str(game.get("series_id") or ""), _lineups(game))
            if series_draft in seen_series_drafts:
                dropped["repeated_draft_in_series"] += 1
                continue
            seen_series_drafts.add(series_draft)
            fp = (date, _lineups(game))
            if fp in existing:
                dropped["already_in_csv"] += 1
                continue
            if fp in seen_selected:
                dropped["duplicate_draft"] += 1
                continue
            seen_selected.add(fp)

            page = str(game.get("page") or "")
            mapped = pro_league_season(game.get("tournament"))
            is_side_event = bool(_SIDE_EVENT_PAGE_RE.search(page))
            is_tier1 = (tier == "S") and (mapped is not None) and (not is_side_event)
            if mapped is not None and not is_side_event:
                league, season = mapped
            else:
                league = "Other S-Tier" if tier == "S" else "A-Tier"
                season = date[:4]

            games.append(
                {
                    "game_id": str(game.get("game_id") or ""),
                    "source": SUPPLEMENT_SOURCE,
                    "tier": tier,
                    "isTier1": is_tier1,
                    "league": league,
                    "season": season,
                    "tournament": str(game.get("tournament") or ""),
                    "page": page,
                    "date": date,
                    "game_number": game.get("game_number"),
                    "blue_team": str(game.get("blue_team") or ""),
                    "red_team": str(game.get("red_team") or ""),
                    "blue_heroes": list(game["blue_heroes"]),
                    "red_heroes": list(game["red_heroes"]),
                    "blue_bans": list(game.get("blue_bans") or []),
                    "red_bans": list(game.get("red_bans") or []),
                    "blue_win": int(game["blue_win"]),
                    "duration_seconds": game.get("duration_seconds"),
                    "series_id": str(game.get("series_id") or ""),
                }
            )

    games.sort(key=lambda g: (g["date"], g["series_id"], str(g["game_number"])))
    dates = [g["date"] for g in games]
    tier_counts = dict(sorted(Counter(g["tier"] for g in games).items()))
    summary = {
        "source": SUPPLEMENT_SOURCE,
        "scope": f"2024-2026 Liquipedia S-tier and A-tier (minDate={min_date})",
        "minDate": min_date,
        "candidateGames": candidate_games,
        "games": len(games),
        "series": len({g["series_id"] for g in games}),
        "tierCounts": tier_counts,
        "tier1Games": sum(1 for g in games if g["isTier1"]),
        "droppedReasons": dict(sorted(dropped.items())),
        "leagues": dict(sorted(Counter(g["league"] for g in games).items())),
        "dateRange": {
            "oldest": min(dates) if dates else None,
            "latest": max(dates) if dates else None,
        },
    }
    return {"games": games, "summary": summary}


def write_games_csv(games, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = [
        "source",
        "tournament",
        "tier",
        "page",
        "date",
        "series_id",
        "game_number",
        "blue_team",
        "red_team",
        "blue_heroes",
        "red_heroes",
        "blue_bans",
        "red_bans",
        "blue_win",
        "duration_seconds",
        "best_of",
        "map_name",
        "source_url",
        "game_id",
    ]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        for game in games:
            row = dict(game)
            for key in ("blue_heroes", "red_heroes", "blue_bans", "red_bans"):
                row[key] = json.dumps(row[key], ensure_ascii=False)
            writer.writerow(row)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Scrape Liquipedia tournament wikitext for draft data.")
    parser.add_argument("--titles", nargs="*", default=None, help="Tournament page titles")
    parser.add_argument("--all-s-tier", action="store_true", help="Use the S-Tier category list")
    parser.add_argument("--output", default=str(config.EXTERNAL_DIR / "liquipedia_s_tier_2025_2026_games.csv"))
    parser.add_argument("--summary", default=str(config.EXTERNAL_DIR / "liquipedia_s_tier_2025_2026_summary.json"))
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--tier", default="S-Tier", help="Tier label stored on parsed games (e.g. S-Tier or A-Tier).")
    args = parser.parse_args(argv)
    titles = args.titles
    if args.all_s_tier:
        client = LiquipediaClient()
        titles = client.category_members("S-Tier_Tournaments")
    titles = titles or DEFAULT_TOURNAMENTS
    games, summaries = scrape_tournaments(titles, force=args.force, tier=args.tier)
    write_games_csv(games, args.output)
    summary = {
        "generatedAt": _utc_now(),
        "source": "https://liquipedia.net/mobilelegends",
        "license": "CC BY-SA 3.0",
        "tier": args.tier,
        "titles": titles,
        "games": len(games),
        "tournaments": len({game["tournament"] for game in games}),
        "series": len({game["series_id"] for game in games}),
        "summaries": summaries,
    }
    Path(args.summary).parent.mkdir(parents=True, exist_ok=True)
    Path(args.summary).write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Scraped {len(games)} games from {len(titles)} tournament pages -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
