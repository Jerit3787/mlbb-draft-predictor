"""Direct client for Moonton's public game-services (GMS) endpoints.

The game's hero and academy data is served by a content source over POST
requests: ``{base}/gms/source/{source_scope}/{endpoint_id}`` with a JSON query
of ``pageSize``/``pageIndex``/filters/sorts/selectors.  The Rone Arena API used
to proxy the same queries; this module builds the queries itself so a rate
limit on one middleman does not block the pipeline.

``MoontonClient.get_json(path, params, cache_name=...)`` accepts the same
Rone-style paths and query parameters the pipeline already used and maps them
to the upstream source id and payload.  Bulk endpoints are also exposed so the
refresh can fetch every hero's data in a handful of paginated queries instead
of one request per hero.

The query mapping, the text cleaning and the list of internal fields are adapted from
Rone Arena API, Copyright (c) 2024-2026, ridwaanhall / RoneAI, BSD 3-Clause License.
The full licence text is in ``THIRD_PARTY_NOTICES.md``.
"""

from __future__ import annotations

import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import requests

from . import config
from .fetch import (
    BUSY_STATUSES,
    BUSY_WAITS,
    BusyError,
    FetchError,
    _explain,
    build_url,
    load_raw,
    raw_exists,
    write_raw,
)

HERO_SOURCE = "2669606"
ACADEMY_SOURCE = "2713644"

# Upstream source ids. They come from the routing table in Rone Arena's open-source code,
# which stores them encrypted, and were confirmed against direct GMS responses.
HERO_LIST = "2756564"
HERO_STATS_BY_DAYS = {
    "1": "2756567",
    "3": "2756568",
    "7": "2756569",
    "15": "2756565",
    "30": "2756570",
}
HERO_TRENDS_BY_DAYS = {"7": "2674709", "15": "2687909", "30": "2690860"}
HERO_SKILL_COMBOS = "2674711"
HERO_SKILL_COMBOS_OBJECT = 2684183
HERO_WALLPAPERS = "3255326"
HERO_WALLPAPER_CHANNEL = 3255313

ACADEMY_POSTS = "2718124"
ACADEMY_HEROES = "2766683"
ACADEMY_ROLES = "2740642"
ACADEMY_EQUIPMENT = "2775075"
ACADEMY_EQUIPMENT_EXPANDED = "2713995"
ACADEMY_SPELLS = "2718122"
ACADEMY_EMBLEMS = "2718121"
ACADEMY_RANKS = "3210596"
ACADEMY_HERO_STATS = "2755183"
ACADEMY_WIN_RATE_TIMELINE = "2777027"
ACADEMY_BUILDS = "2776688"
ACADEMY_MATCHUPS = "2777391"
ACADEMY_TRENDS_BY_DAYS = {"7": "2755185", "15": "2755186", "30": "2755187"}
ACADEMY_RECOMMENDED_FORM = 2737553
ACADEMY_PATCH_NOTES_FORM = 2777742
ACADEMY_POSTS_OBJECT = 2675413
ACADEMY_CATALOG_OBJECT = 2667538

RANK_CODES = {"all": "101", "epic": "5", "legend": "6", "mythic": "7", "honor": "8", "glory": "9"}
LANE_IDS = {"exp": 1, "mid": 2, "roam": 3, "jungle": 4, "gold": 5}
ROLE_IDS = {"tank": 1, "fighter": 2, "assassin": 3, "mage": 4, "marksman": 5, "support": 6}
RANK_SORT_FIELDS = {
    "pick_rate": "main_hero_appearance_rate",
    "ban_rate": "main_hero_ban_rate",
    "win_rate": "main_hero_win_rate",
}
WALLPAPER_RESOLUTIONS = {"desktop": "1920x1080", "mobile": "1080x1920"}

DEFAULT_LANG = "en"
# Says what this is. The source answers it, so there is no reason to pose as a browser.
DEFAULT_UA = "mlbb-draft-assistant/0.1 (personal project)"

# Fields the content source adds to records; drop them like the old proxy did.
_INTERNAL_FIELDS = frozenset(
    {
        "_object",
        "_id",
        "_createdAt",
        "_updatedAt",
        "sourceId",
        "linkId",
        "form",
        "formId",
        "configId",
        "createdUser",
        "updatedUser",
        "caption",
        "uin",
    }
)
_TEMPLATE_KEYS = frozenset({"skilldesc_text"})

_NUM = re.compile(r"<%?Num\d+>")
_COUNTER_IN_PARENS = re.compile(r"\s*[(（][^()（）]*<#bv[^>]*>[^()（）]*[)）]")
_COUNTER = re.compile(r"<#bv[^>]*>")
_SENTENCE_END = re.compile(r"[.!?](?=\s|$)|[。！？\n]")
_CLAUSE_MARKS = (", ", "，", "、", "، ", "; ")


def _cut_clause(text: str, at: int) -> str:
    start = max((m.end() for m in _SENTENCE_END.finditer(text, 0, at)), default=0)
    after = _SENTENCE_END.search(text, at)
    end = after.start() if after else len(text)
    stop = text[end] if end < len(text) and text[end] != "\n" else ""
    comma = max(text.rfind(mark, start, at) for mark in _CLAUSE_MARKS)
    if comma != -1:
        return text[:comma] + (stop or ".") + text[end + len(stop) :]
    rest = text[end + len(stop) :]
    return text[:start] + (rest.lstrip(" ") if start == 0 else rest)


def clean_game_text(text: str) -> str:
    """Remove unfilled game-text placeholders from a translated string."""
    if "<" not in text:
        return text
    text = _COUNTER.sub("", _COUNTER_IN_PARENS.sub("", text))
    for _ in range(20):
        match = _NUM.search(text)
        if not match:
            break
        text = _cut_clause(text, match.start())
    return text


def public_json(data: Any, *, key: str | None = None) -> Any:
    """Drop the source's bookkeeping fields and clean game text placeholders."""
    if isinstance(data, str):
        return data if key in _TEMPLATE_KEYS else clean_game_text(data)
    if isinstance(data, list):
        return [public_json(item, key=key) for item in data]
    if isinstance(data, dict):
        return {
            name: public_json(value, key=name)
            for name, value in data.items()
            if name not in _INTERNAL_FIELDS
        }
    return data


def _updated_at(body: Any) -> str | None:
    """When the source last updated the records of an answer, before that field is dropped."""
    stamps = [r["_updatedAt"] for r in _records_of(body) if isinstance(r.get("_updatedAt"), (int, float))]
    if not stamps:
        return None
    return datetime.fromtimestamp(max(stamps) // 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _where(field: str, operator: str, value: Any) -> dict[str, Any]:
    return {"field": field, "operator": operator, "value": value}


def _eq(field: str, value: Any) -> dict[str, Any]:
    return _where(field, "eq", value)


def _has_any_of(field: str, values: list[Any]) -> dict[str, Any]:
    return _where(field, "hasAnyOf", values)


def _sort_by(field: str, order: str) -> dict[str, Any]:
    return {"data": {"field": field, "order": order}, "type": "sequence"}


def _query(
    size: int = 20,
    index: int = 1,
    *,
    filters: list[dict[str, Any]] | None = None,
    sorts: list[dict[str, Any]] | None = None,
    **selectors: Any,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"pageSize": int(size), "pageIndex": int(index)}
    if filters is not None:
        payload["filters"] = filters
    if sorts is not None:
        payload["sorts"] = sorts
    payload.update(selectors)
    return payload


def _int_param(params: dict[str, Any], name: str, default: int) -> int:
    value = params.get(name, default)
    return int(default if value in (None, "") else value)


def _str_param(params: dict[str, Any], name: str, default: str) -> str:
    value = params.get(name, default)
    return str(default if value in (None, "") else value)


def _list_param(params: dict[str, Any], name: str, allowed: dict[str, int]) -> list[int]:
    raw = params.get(name)
    if raw is None or raw == "":
        return list(allowed.values())
    values = raw if isinstance(raw, (list, tuple)) else [raw]
    result = []
    for value in values:
        key = str(value).strip().lower()
        if key not in allowed:
            raise FetchError(f"Unknown {name}: {value}")
        result.append(allowed[key])
    return list(dict.fromkeys(result)) if result else list(allowed.values())


def _rank_code(rank: Any) -> str:
    key = str(rank or "all").strip().lower()
    if key not in RANK_CODES:
        raise FetchError(f"Unknown rank: {rank}")
    return RANK_CODES[key]


def _lane_id(lane: Any) -> int:
    key = str(lane or "").strip().lower()
    if key not in LANE_IDS:
        raise FetchError(f"Unknown lane: {lane}")
    return LANE_IDS[key]


def _role_lane_filters(params: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        _has_any_of("<hero.data.sortid>", _list_param(params, "role", ROLE_IDS)),
        _has_any_of("<hero.data.roadsort>", _list_param(params, "lane", LANE_IDS)),
    ]


def _hero_stats_filters(hero_id: int, rank: Any, *, match_type: str | int) -> list[dict[str, Any]]:
    return [
        _eq("main_heroid", hero_id),
        _eq("bigrank", _rank_code(rank)),
        _eq("match_type", match_type),
    ]


def _matchup_filters(hero_id: int, rank: Any, match_type: str | int) -> list[dict[str, Any]]:
    return [
        _eq("match_type", match_type),
        _eq("main_heroid", hero_id),
        _eq("bigrank", _rank_code(rank)),
    ]


def _academy_matchup_filters(hero_id: int, rank: Any, camp_type: str | int) -> list[dict[str, Any]]:
    return [
        _eq("main_heroid", hero_id),
        _eq("camp_type", camp_type),
        _eq("big_rank", _rank_code(rank)),
    ]


def hero_stats_query(*, size: int, rank: str, days: Any, sort_field: str = "win_rate", sort_order: str = "desc") -> dict[str, Any]:
    source = HERO_STATS_BY_DAYS.get(str(days))
    if source is None:
        raise FetchError(f"Unsupported stats window: {days} days")
    fields = [
        "main_hero",
        "main_hero_appearance_rate",
        "main_hero_ban_rate",
        "main_hero_channel",
        "main_hero_win_rate",
        "main_heroid",
        "data.sub_hero.hero",
        "data.sub_hero.hero_channel",
        "data.sub_hero.increase_win_rate",
        "data.sub_hero.heroid",
        "_updatedAt",
    ]
    payload = _query(
        size,
        1,
        filters=[_eq("bigrank", _rank_code(rank)), _eq("match_type", "0")],
        sorts=[_sort_by(RANK_SORT_FIELDS.get(sort_field, "main_hero_win_rate"), sort_order)],
        fields=fields,
    )
    return {"source": HERO_SOURCE, "endpoint": source, "payload": payload}


def resolve_endpoint(path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """Map a Rone-style pipeline path/query to a direct GMS source and payload.

    Returns ``{"source", "endpoint", "payload"}``.  Raises ``FetchError`` for a
    path this client does not serve (notably the MPL esports proxy paths).
    """
    params = dict(params or {})
    path = "/" + str(path).strip("/")
    size_default = 20
    index = _int_param(params, "index", 1)

    if path == "/heroes":
        order = _str_param(params, "order", "desc")
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            sorts=[_sort_by("hero_id", order)],
            fields=["hero_id", "hero.data.head", "hero.data.name", "hero.data.smallmap"],
        )
        return {"source": HERO_SOURCE, "endpoint": HERO_LIST, "payload": payload}

    if path == "/heroes/rank":
        return hero_stats_query(
            size=_int_param(params, "size", size_default),
            rank=_str_param(params, "rank", "all"),
            days=params.get("days", 1),
            sort_field=_str_param(params, "sort_field", "win_rate"),
            sort_order=_str_param(params, "sort_order", "desc"),
        )

    if path == "/heroes/positions":
        order = _str_param(params, "order", "desc")
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=_role_lane_filters(params),
            sorts=[_sort_by("hero_id", order)],
            fields=["id", "hero_id", "hero.data.name", "hero.data.smallmap", "hero.data.sortid", "hero.data.roadsort"],
            object=[],
        )
        return {"source": HERO_SOURCE, "endpoint": HERO_LIST, "payload": payload}

    if path == "/heroes/wallpapers":
        device = _str_param(params, "device", "desktop")
        payload = _query(
            _int_param(params, "size", 12),
            index,
            filters=[
                _has_any_of("channel", [HERO_WALLPAPER_CHANNEL]),
                _where("pictures.resolution", "contain", WALLPAPER_RESOLUTIONS.get(device, WALLPAPER_RESOLUTIONS["desktop"])),
            ],
            sorts=[],
            object=[],
        )
        return {"source": HERO_SOURCE, "endpoint": HERO_WALLPAPERS, "payload": payload}

    hero_match = re.fullmatch(r"/heroes/(\d+)(/.*)?", path)
    if hero_match and hero_match.group(2):
        hero_id = int(hero_match.group(1))
        suffix = hero_match.group(2)
        if suffix == "/stats":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_hero_stats_filters(hero_id, _str_param(params, "rank", "all"), match_type="1"),
                sorts=[],
            )
            source = HERO_STATS_BY_DAYS["1"]
            return {"source": HERO_SOURCE, "endpoint": source, "payload": payload}
        if suffix == "/skill-combos":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=[_eq("hero_id", hero_id)],
                sorts=[],
                object=[HERO_SKILL_COMBOS_OBJECT],
            )
            return {"source": HERO_SOURCE, "endpoint": HERO_SKILL_COMBOS, "payload": payload}
        if suffix == "/trends":
            days = str(params.get("past-days", params.get("days", "7")))
            source = HERO_TRENDS_BY_DAYS.get(days)
            if source is None:
                raise FetchError(f"Unsupported trends window: {days} days")
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_hero_stats_filters(hero_id, _str_param(params, "rank", "all"), match_type=1),
                sorts=[],
            )
            return {"source": HERO_SOURCE, "endpoint": source, "payload": payload}
        if suffix == "/relations":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=[_eq("hero_id", hero_id)],
                sorts=[],
                fields=["hero.data.name"],
                object=[],
            )
            return {"source": HERO_SOURCE, "endpoint": HERO_LIST, "payload": payload}
        if suffix == "/counters":
            source = HERO_STATS_BY_DAYS.get(str(params.get("days", "1")))
            if source is None:
                raise FetchError(f"Unsupported counters window: {params.get('days')} days")
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_matchup_filters(hero_id, _str_param(params, "rank", "all"), match_type="0"),
                sorts=[],
            )
            return {"source": HERO_SOURCE, "endpoint": source, "payload": payload}
        if suffix == "/compatibility":
            source = HERO_STATS_BY_DAYS.get(str(params.get("days", "1")))
            if source is None:
                raise FetchError(f"Unsupported compatibility window: {params.get('days')} days")
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_matchup_filters(hero_id, _str_param(params, "rank", "all"), match_type="1"),
                sorts=[],
            )
            return {"source": HERO_SOURCE, "endpoint": source, "payload": payload}
        if suffix == "/wallpapers":
            device = _str_param(params, "device", "desktop")
            payload = _query(
                _int_param(params, "size", 12),
                index,
                filters=[
                    _has_any_of("heroid", [str(hero_id)]),
                    _has_any_of("channel", [HERO_WALLPAPER_CHANNEL]),
                    _where("pictures.resolution", "contain", WALLPAPER_RESOLUTIONS.get(device, WALLPAPER_RESOLUTIONS["desktop"])),
                ],
                sorts=[],
                object=[],
            )
            return {"source": HERO_SOURCE, "endpoint": HERO_WALLPAPERS, "payload": payload}

    if hero_match and not hero_match.group(2):
        hero_id = int(hero_match.group(1))
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=[_eq("hero_id", hero_id)],
            sorts=[],
            object=[],
        )
        return {"source": HERO_SOURCE, "endpoint": HERO_LIST, "payload": payload}

    if path == "/academy/meta/version":
        order = _str_param(params, "order", "desc")
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=[_eq("formId", ACADEMY_PATCH_NOTES_FORM)],
            sorts=[_sort_by("createdAt", order)],
            type="form.item.all",
            object=[ACADEMY_POSTS_OBJECT],
        )
        return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_POSTS, "payload": payload}

    if path == "/academy/heroes/catalog":
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=[],
            sorts=[],
            fields=["head", "head_big", "hero.data.name", "hero.data.roadsort", "hero_id", "painting"],
            object=[ACADEMY_CATALOG_OBJECT],
        )
        return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_HEROES, "payload": payload}

    if path == "/academy/roles":
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=[],
            sorts=[_sort_by("emblem_id", _str_param(params, "order", "asc"))],
            object=[],
        )
        return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_ROLES, "payload": payload}

    if path in ("/academy/equipment", "/academy/equipment/expanded", "/academy/spells", "/academy/emblems"):
        endpoint = {
            "/academy/equipment": ACADEMY_EQUIPMENT,
            "/academy/equipment/expanded": ACADEMY_EQUIPMENT_EXPANDED,
            "/academy/spells": ACADEMY_SPELLS,
            "/academy/emblems": ACADEMY_EMBLEMS,
        }[path]
        payload = _query(_int_param(params, "size", size_default), index, filters=[], sorts=[])
        return {"source": ACADEMY_SOURCE, "endpoint": endpoint, "payload": payload}

    if path == "/academy/ranks":
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=[],
            sorts=[],
            object=[],
        )
        return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_RANKS, "payload": payload}

    if path == "/academy/recommended":
        order = _str_param(params, "order", "desc")
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=[
                _eq("formId", ACADEMY_RECOMMENDED_FORM),
                _eq("data.state", "release"),
                _where("data.channels", "in", ["recommend"]),
                _where("uin", "contain", "/.*/"),
                _where("data.data.game_version", "contain", "/.*/"),
                _eq("data.data.language", _str_param(params, "lang", DEFAULT_LANG)),
                _where("createdAt", "gte", 1),
            ],
            sorts=[_sort_by("dynamic.hot", order), _sort_by("createdAt", order)],
            type="form.item.all",
            object=[ACADEMY_POSTS_OBJECT],
        )
        return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_POSTS, "payload": payload}

    if path == "/academy/heroes":
        order = _str_param(params, "order", "asc")
        payload = _query(
            _int_param(params, "size", size_default),
            index,
            filters=_role_lane_filters(params),
            sorts=[_sort_by("hero_id", order)],
            fields=["head", "hero_id", "hero.data.name"],
            object=[],
        )
        return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_HEROES, "payload": payload}

    academy_hero = re.fullmatch(r"/academy/heroes/(\d+)(/.*)?", path)
    if academy_hero and academy_hero.group(2):
        hero_id = int(academy_hero.group(1))
        suffix = academy_hero.group(2)
        if suffix == "/stats":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_hero_stats_filters(hero_id, _str_param(params, "rank", "all"), match_type=1),
                sorts=[],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_HERO_STATS, "payload": payload}
        if suffix == "/lane":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=[_eq("hero_id", hero_id)],
                sorts=[],
                fields=["hero_id", "hero.data.roadsort"],
                object=[],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_HEROES, "payload": payload}
        if suffix == "/win-rate/timeline":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=[
                    _eq("heroid", hero_id),
                    _eq("big_rank", _rank_code(_str_param(params, "rank", "all"))),
                    _eq("real_road", _lane_id(params.get("lane"))),
                ],
                sorts=[],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_WIN_RATE_TIMELINE, "payload": payload}
        if suffix == "/builds":
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=[
                    _eq("heroid", hero_id),
                    _eq("real_road", _lane_id(params.get("lane"))),
                    _eq("big_rank", _rank_code(_str_param(params, "rank", "all"))),
                ],
                sorts=[],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_BUILDS, "payload": payload}
        if suffix in ("/counters", "/teammates"):
            camp_type = 0 if suffix == "/counters" else "1"
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_academy_matchup_filters(hero_id, _str_param(params, "rank", "all"), camp_type),
                sorts=[],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_MATCHUPS, "payload": payload}
        if suffix == "/trends":
            days = str(params.get("days", "7"))
            endpoint = ACADEMY_TRENDS_BY_DAYS.get(days)
            if endpoint is None:
                raise FetchError(f"Unsupported academy trends window: {days} days")
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=_hero_stats_filters(hero_id, _str_param(params, "rank", "all"), match_type=1),
                sorts=[],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": endpoint, "payload": payload}
        if suffix == "/recommended":
            order = _str_param(params, "order", "desc")
            lang = _str_param(params, "lang", DEFAULT_LANG)
            payload = _query(
                _int_param(params, "size", size_default),
                index,
                filters=[
                    _eq("formId", ACADEMY_RECOMMENDED_FORM),
                    _eq("data.state", "release"),
                    _eq("data.data.hero.hero_id", hero_id),
                    _eq("data.data.language", lang),
                ],
                sorts=[_sort_by("data.sort", order), _sort_by("createdAt", order)],
                type="form.item.all",
                object=[ACADEMY_POSTS_OBJECT],
            )
            return {"source": ACADEMY_SOURCE, "endpoint": ACADEMY_POSTS, "payload": payload}

    raise FetchError(f"No direct Moonton mapping for path '{path}'")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _records_of(body: Any) -> list[dict]:
    if not isinstance(body, dict):
        return []
    data = body.get("data") if isinstance(body.get("data"), dict) else {}
    records = data.get("records")
    return [record for record in records if isinstance(record, dict)] if isinstance(records, list) else []


class BlockedError(FetchError):
    """The source's firewall refused us. Asking again is not the answer, so nothing retries this."""


class MoontonClient:
    """Sequential direct GMS client with disk cache and throttle. It stops at a firewall block."""

    def __init__(
        self,
        base_urls: tuple[str, ...] = (config.MOONTON_BASE_URL,),
        raw_dir: str | Path = config.DATA_RAW,
        min_interval: float = config.MOONTON_MIN_REQUEST_INTERVAL,
        max_retries: int = 4,
        session: Any | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        backoff_base: float = 2.0,
        upstream_backoff: float = 10.0,
        timeout: float = 60.0,
        wait_budget: float = 0,
        lang: str = DEFAULT_LANG,
    ):
        self.base_urls = tuple(base_urls)
        self.raw_dir = Path(raw_dir)
        self.min_interval = min_interval
        self.max_retries = max_retries
        self._session = session
        self._sleep = sleep
        self._clock = clock
        self.backoff_base = backoff_base
        self.upstream_backoff = upstream_backoff
        self.timeout = timeout
        self.lang = lang
        self._wait_left = wait_budget
        self._waits = 0
        self._last_request: float | None = None
        self._blocked: str | None = None

    def _get_session(self) -> Any:
        if self._session is None:
            session = requests.Session()
            session.headers.update(
                {
                    "User-Agent": DEFAULT_UA,
                    "Accept": "application/json",
                    "Content-Type": "application/json;charset=UTF-8",
                    "x-lang": self.lang,
                }
            )
            self._session = session
        return self._session

    def _throttle(self) -> None:
        now = self._clock()
        if self._last_request is not None:
            elapsed = now - self._last_request
            if elapsed < self.min_interval:
                self._sleep(self.min_interval - elapsed)
                now = self._clock()
        self._last_request = now

    def _wait(self, reason: BusyError) -> None:
        seconds = min(BUSY_WAITS[min(self._waits, len(BUSY_WAITS) - 1)], self._wait_left)
        self._waits += 1
        self._wait_left -= seconds
        print(f"{reason}\n  Waiting {seconds / 60:.1f} min; {self._wait_left / 60:.1f} min left after that.", flush=True)
        self._sleep(seconds)

    def _with_budget(self, request: Callable[[], Any]) -> Any:
        while True:
            try:
                body = request()
            except BusyError as exc:
                if self._wait_left <= 0:
                    raise
                self._wait(exc)
            else:
                self._waits = 0
                return body

    def _source_url(self, source: str, endpoint: str) -> str:
        base = self.base_urls[0]
        return build_url(base, f"/gms/source/{source}/{endpoint}")

    def request(self, source: str, endpoint: str, payload: dict[str, Any]) -> Any:
        """Send one uncached POST to a GMS source with throttle/retry/backoff."""
        return self._with_budget(lambda: self._query(source, endpoint, payload))

    def _query(self, source: str, endpoint: str, payload: dict[str, Any]) -> Any:
        if self._blocked:
            raise BlockedError(self._blocked)
        session = self._get_session()
        url = self._source_url(source, endpoint)
        attempts = self.max_retries + 1
        last_error = "unknown error"
        busy = False

        for attempt in range(attempts):
            self._throttle()
            try:
                response = session.post(url, json=payload, timeout=self.timeout)
            except requests.RequestException as exc:
                last_error = f"{type(exc).__name__}: {exc}"
                busy = True
                if attempt < attempts - 1:
                    self._sleep(self.backoff_base * (2**attempt))
                continue

            status = response.status_code
            busy = status in BUSY_STATUSES or 500 <= status < 600
            if status == 200:
                try:
                    body = response.json()
                except ValueError as exc:
                    raise FetchError(f"Invalid JSON for cache from {url}") from exc
                if isinstance(body, dict) and body.get("code") not in (None, 0, "0"):
                    raise FetchError(
                        f"GMS error for {url}: code={body.get('code')!r} "
                        f"message={str(body.get('message') or '')[:160]}"
                    )
                updated = _updated_at(body)
                body = public_json(body)
                return {**body, "sourceUpdatedAt": updated} if updated else body

            if status == 405:
                self._blocked = f"HTTP 405 firewall block from {url}; sending no more requests"
                raise BlockedError(self._blocked)

            if status == 429:
                last_error = f"HTTP 429 from {url}{_explain(response)}"
                if attempt < attempts - 1:
                    self._sleep(self.upstream_backoff * (2**attempt))
                continue

            if 500 <= status < 600:
                last_error = f"HTTP {status} from {url}{_explain(response)}"
                if attempt < attempts - 1:
                    self._sleep(self.backoff_base * (2**attempt))
                continue

            raise FetchError(f"POST {url} failed with HTTP {status}")

        raise (BusyError if busy else FetchError)(
            f"Failed to query GMS {source}/{endpoint} after {attempts} attempts: {last_error}"
        )

    def post_source(
        self,
        source: str,
        endpoint: str,
        payload: dict[str, Any],
        *,
        cache_name: str,
        force: bool = False,
    ) -> Any:
        if not force and raw_exists(self.raw_dir, cache_name):
            return load_raw(self.raw_dir, cache_name)
        body = self.request(source, endpoint, payload)
        write_raw(
            self.raw_dir,
            cache_name,
            path=f"/gms/source/{source}/{endpoint}",
            body=body,
            fetched_at=_utc_now(),
        )
        return body

    def get_json(
        self,
        path: str,
        params: dict[str, Any] | None = None,
        *,
        cache_name: str,
        force: bool = False,
    ) -> Any:
        if not force and raw_exists(self.raw_dir, cache_name):
            return load_raw(self.raw_dir, cache_name)
        resolved = resolve_endpoint(path, params)
        return self.post_source(
            resolved["source"],
            resolved["endpoint"],
            resolved["payload"],
            cache_name=cache_name,
            force=force,
        )

    def collect(
        self,
        source: str,
        endpoint: str,
        payload: dict[str, Any],
        *,
        page_size: int = 300,
        max_pages: int = 100,
    ) -> list[dict]:
        """Fetch every page of a query and return the combined records.

        The source may send smaller pages than asked for, so only its own total says when
        the answer is complete. Fewer records than that total is an error.
        """
        records: list[dict] = []
        total = None
        for page in range(1, max_pages + 1):
            query = dict(payload)
            query["pageSize"] = page_size
            query["pageIndex"] = page
            body = self.request(source, endpoint, query)
            page_records = _records_of(body)
            records.extend(page_records)
            data = body.get("data") if isinstance(body, dict) else None
            total = data.get("total") if isinstance(data, dict) else None
            if not page_records:
                break
            if isinstance(total, int):
                if len(records) >= total:
                    break
            elif len(page_records) < page_size:
                break
        if isinstance(total, int) and len(records) < total:
            raise FetchError(f"GMS {source}/{endpoint} sent only {len(records)} of {total} records")
        return records


def rates_updated_at(client: MoontonClient) -> str | None:
    """When Moonton last updated the rates the app shows, or None if it does not say."""
    query = hero_stats_query(size=300, rank=config.RANK, days=config.DAYS)
    return client.request(query["source"], query["endpoint"], query["payload"]).get("sourceUpdatedAt")


def full_hero_catalog_query(*, size: int = 300, index: int = 1) -> dict[str, Any]:
    """Unfiltered hero query without field projection, so every hero detail is included."""
    return _query(
        size,
        index,
        filters=[],
        sorts=[_sort_by("hero_id", "asc")],
    )


def matchups_bulk_query(rank: str = "mythic") -> dict[str, Any]:
    """All academy matchup records for one rank (teammates and counters for every hero)."""
    return _query(1, 1, filters=[_eq("big_rank", _rank_code(rank))], sorts=[])


def timelines_bulk_query(rank: str = "mythic") -> dict[str, Any]:
    return _query(1, 1, filters=[_eq("big_rank", _rank_code(rank))], sorts=[])


def builds_bulk_query(rank: str = "mythic") -> dict[str, Any]:
    return _query(1, 1, filters=[_eq("big_rank", _rank_code(rank))], sorts=[])


def skill_combos_bulk_query() -> dict[str, Any]:
    return _query(1, 1, filters=[], sorts=[], object=[HERO_SKILL_COMBOS_OBJECT])
