"""Derive CC skill traits and game-length win-rate curves from Rone payloads."""

from __future__ import annotations

import html
import math
import re
from typing import Any

from . import config

_TAG_RE = re.compile(r"<[^>]+>")
# Official Rone skill tags kept as hero-level booleans (lower-case tag names).
SKILL_TAG_KEYS = ("heal", "shield", "burst", "mobility")
_HARD_CC = [
    (name, re.compile(pattern, re.IGNORECASE))
    for name, pattern in config.HARD_CC_PATTERNS.items()
]


def _records_data(body: Any) -> dict:
    if not isinstance(body, dict):
        return {}
    data = body.get("data")
    if not isinstance(data, dict):
        return {}
    records = data.get("records")
    if not isinstance(records, list) or not records:
        return {}
    first = records[0]
    if not isinstance(first, dict):
        return {}
    inner = first.get("data")
    return inner if isinstance(inner, dict) else {}


def _hero_data(body: Any) -> dict:
    data = _records_data(body)
    hero = data.get("hero")
    if not isinstance(hero, dict):
        return {}
    inner = hero.get("data")
    return inner if isinstance(inner, dict) else {}


def _clean_description(desc: Any) -> str:
    text = _TAG_RE.sub(" ", str(desc or ""))
    text = html.unescape(text).lower()
    return re.sub(r"\s+", " ", text).strip()


def _skill_tags(skill: dict) -> list[str]:
    raw = skill.get("skilltag")
    if not isinstance(raw, list):
        return []
    tags = []
    for tag in raw:
        if isinstance(tag, dict) and tag.get("tagname") is not None:
            name = str(tag["tagname"]).strip()
            if name:
                tags.append(name)
    return tags


def _damage_type(physical: int, magic: int, roles: list[str] | None) -> str:
    if physical == 0 and magic == 0:
        return "magic" if "mage" in (roles or []) else "physical"
    if magic == 0 or physical >= 3 * magic:
        return "physical"
    if physical == 0 or magic >= 3 * physical:
        return "magic"
    return "mixed"


def parse_hero_traits(detail_body: Any, roles: list[str] | None = None) -> dict:
    """Summarize CC skills, damage type and official skill tags from a hero detail body.

    ``roles`` only feeds the damage-type fallback for heroes whose skill text has
    no ``Physical Damage`` / ``Magic Damage`` labels.
    """
    hero = _hero_data(detail_body)
    physical_labels = 0
    magic_labels = 0
    skill_tags = {key: False for key in SKILL_TAG_KEYS}
    raw_speciality = hero.get("speciality")
    speciality = []
    if isinstance(raw_speciality, list):
        speciality = [str(item).strip() for item in raw_speciality if str(item or "").strip()]

    cc_skills = 0
    hard_cc_skills = 0
    hard_types: set[str] = set()
    details = []

    groups = hero.get("heroskilllist")
    if isinstance(groups, list):
        for group in groups:
            if not isinstance(group, dict):
                continue
            skills = group.get("skilllist")
            if not isinstance(skills, list):
                continue
            for skill in skills:
                if not isinstance(skill, dict):
                    continue
                tags = _skill_tags(skill)
                lower_tags = {tag.lower() for tag in tags}
                raw_desc = str(skill.get("skilldesc") or "")
                physical_labels += raw_desc.count("Physical Damage")
                magic_labels += raw_desc.count("Magic Damage")
                for key in SKILL_TAG_KEYS:
                    if key in lower_tags:
                        skill_tags[key] = True
                if "cc" not in lower_tags:
                    continue
                cc_skills += 1
                description = _clean_description(skill.get("skilldesc"))
                matched = [
                    name for name, pattern in _HARD_CC if pattern.search(description)
                ]
                if matched:
                    hard_cc_skills += 1
                    hard_types.update(matched)
                details.append(
                    {
                        "name": str(skill.get("skillname") or "").strip(),
                        "tags": tags,
                        "hardCcTypes": matched,
                    }
                )

    return {
        "ccSkills": cc_skills,
        "hardCcSkills": hard_cc_skills,
        "softCcSkills": cc_skills - hard_cc_skills,
        "hardCcTypes": sorted(hard_types),
        "ccSkillDetails": details,
        "speciality": speciality,
        "damageType": _damage_type(physical_labels, magic_labels, roles),
        "skillTags": skill_tags,
    }


def _valid_rate(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        rate = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(rate) or rate < 0.0 or rate > 1.0:
        return None
    return rate


def parse_lane_curves(timeline_body: Any) -> list[dict]:
    """Map a Rone timeline response's ``time_win_rate`` buckets to a sorted list."""
    data = _records_data(timeline_body)
    buckets = data.get("time_win_rate")
    if not isinstance(buckets, list):
        return []
    curves = []
    for bucket in buckets:
        if not isinstance(bucket, dict):
            continue
        if bucket.get("time_min") is None:
            continue
        try:
            start = int(bucket["time_min"])
        except (TypeError, ValueError):
            continue
        end = bucket.get("time_max")
        if end is not None:
            try:
                end = int(end)
            except (TypeError, ValueError):
                end = None
        rate = _valid_rate(bucket.get("win_rate"))
        if rate is None:
            continue
        curves.append({"min": start, "max": end, "winRate": rate})
    curves.sort(key=lambda item: item["min"])
    return curves
