"""Which heroes the latest official patches buffed, nerfed or adjusted.

MLBBDex (https://mlbbdex.com/en/api-doc) serves the community wiki's patch notes as JSON,
free to reuse with credit. Only versions, dates and hero names are kept. An entry added by
hand stays until MLBBDex lists the same version.
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests

from . import config
from .fetch import RoneClient
from .names import normalize_name

API_BASE = "https://mlbbdex.com/api/v1"
API_PAGE = "https://mlbbdex.com/en/api-doc"
CREDIT = {
    "name": "Mobile Legends Wiki and Liquipedia, through MLBBDex",
    "url": "https://mlbbdex.com/en/patch-notes",
    "license": "CC BY-SA",
}
LINK_HOSTS = {"mobilelegends.fandom.com", "mobile-legends.fandom.com", "liquipedia.net"}
SHOW_DAYS = 28
KEEP_DAYS = 60
MAX_PATCHES = 8
TYPES = ("buff", "nerf", "adjust")
VERSION = re.compile(r"\d+\.\d+\.\d+[a-z]?")
TEST_SERVER = re.compile(r"advanced?\s+server", re.IGNORECASE)


def _day(value: Any) -> date | None:
    try:
        return date.fromisoformat(str(value or ""))
    except ValueError:
        return None


def _order(patch: dict) -> tuple:
    numbers = tuple(int(part) for part in re.findall(r"\d+", patch["version"]))
    return patch["date"], numbers, patch["version"]


def _link(value: Any) -> str:
    parts = urlparse(str(value or ""))
    return parts.geturl() if parts.scheme == "https" and parts.hostname in LINK_HOSTS else CREDIT["url"]


def parse_patch(body: Any) -> dict | None:
    """One MLBBDex patch in our format, or None if it is not a usable official patch."""
    data = body.get("data") if isinstance(body, dict) else None
    if not isinstance(data, dict):
        return None
    version = str(data.get("version") or "")
    released = _day(data.get("date"))
    intro = " ".join(str(part.get("html") or "") for part in (data.get("sections") or [])[:1])
    if not VERSION.fullmatch(version) or not released or TEST_SERVER.search(f"{data.get('title')} {intro}"):
        return None
    changes: dict[str, str] = {}
    for row in data.get("adjustments") or []:
        name = str(row.get("name") or "").strip()
        kind = row.get("type") if row.get("type") in TYPES else "adjust"
        if name:
            # The notes can list a hero twice; two directions together are an adjustment.
            changes[name] = kind if changes.get(name, kind) == kind else "adjust"
    # The wiki sometimes swaps a new hero's name and title, so keep both.
    new = [[str(row[key]) for key in ("name", "epithet") if row.get(key)] for row in data.get("newHeroes") or []]
    if not changes and not new:
        return None
    return {
        "version": version,
        "date": released.isoformat(),
        "url": _link(data.get("link")),
        "source": "mlbbdex",
        "changes": changes,
        "newHeroes": new,
    }


def read_notes(path: str | Path) -> dict:
    path = Path(path)
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {"patches": []}


def collect_patches(client: Any, path: str | Path, today: date, force: bool = False) -> dict:
    """Update the file at ``path``. Patches that cannot be read keep their stored entry."""
    listing = client.get_json("/patches", cache_name="mlbbdex_patches", force=force)
    recent = []
    for row in listing.get("data") or []:
        version, released = str(row.get("version") or ""), _day(row.get("date"))
        if not VERSION.fullmatch(version) or not released or TEST_SERVER.search(str(row.get("title"))):
            continue
        if today - timedelta(days=KEEP_DAYS) <= released <= today:
            recent.append((released, version))

    patches = {patch["version"]: patch for patch in read_notes(path)["patches"]}
    errors = []
    for _, version in sorted(recent, reverse=True)[:MAX_PATCHES]:
        try:
            body = client.get_json(f"/patches/{version}", cache_name=f"mlbbdex_patch_{version}", force=force)
            patch = parse_patch(body)
        except Exception as exc:  # noqa: BLE001 - one unreadable patch must not lose the others
            errors.append({"path": f"/patches/{version}", "error": f"{type(exc).__name__}: {exc}"})
            continue
        if patch:
            # The wiki dates a patch by its page, which can be days late but not early.
            patch["date"] = min(patch["date"], patches.get(version, patch)["date"])
            patches[version] = patch
    oldest = (today - timedelta(days=KEEP_DAYS)).isoformat()
    kept = sorted((p for p in patches.values() if p["date"] >= oldest), key=_order, reverse=True)
    text = json.dumps({"credit": CREDIT, "patches": kept}, indent=2, ensure_ascii=False) + "\n"
    Path(path).write_bytes(text.encode("utf-8"))
    return {"patches": len(kept), "errors": errors}


def fetch_patches(force: bool = False, path: str | Path = config.PATCH_NOTES) -> dict:
    session = requests.Session()
    session.headers.update({"User-Agent": "draft-data-refresh/1.0", "Accept": "application/json"})
    client = RoneClient(
        raw_dir=config.DATA_RAW, base_urls=(API_BASE,), session=session, max_retries=2, timeout=15.0
    )
    try:
        return collect_patches(client, path, date.today(), force=force)
    except Exception as exc:  # noqa: BLE001 - patch notes are extra; the refresh goes on without them
        return {"patches": None, "errors": [{"path": "/patches", "error": f"{type(exc).__name__}: {exc}"}]}


def patches_for_app(notes: dict, heroes: list[dict], snapshot_date: str) -> tuple[dict | None, list[str]]:
    """The patches of the last weeks with hero ids, and the names no hero matches."""
    ids = {normalize_name(hero["name"]): int(hero["id"]) for hero in heroes}
    oldest = (date.fromisoformat(snapshot_date) - timedelta(days=SHOW_DAYS)).isoformat()
    shown, unknown = [], []
    for patch in sorted(notes.get("patches") or [], key=_order, reverse=True):
        if patch["date"] < oldest:
            continue
        changes = {}
        for name, kind in patch["changes"].items():
            hero_id = ids.get(normalize_name(name))
            if hero_id is None:
                unknown.append(name)
            else:
                changes[str(hero_id)] = kind
        for names in patch.get("newHeroes") or []:
            hero_id = next((ids[key] for key in map(normalize_name, names) if key in ids), None)
            if hero_id is None:
                unknown.append(" / ".join(names))
            else:
                changes[str(hero_id)] = "new"
        shown.append({key: patch[key] for key in ("version", "date", "url")} | {"changes": changes})
    return ({"credit": CREDIT, "list": shown} if shown else None), unknown
