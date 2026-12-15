"""Shared hero-name normalization used by the Rone and Liquipedia loaders."""

import re

from pipeline import config


def normalize_name(name: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "", str(name).lower())
    return config.HERO_NAME_ALIASES.get(cleaned, cleaned)
