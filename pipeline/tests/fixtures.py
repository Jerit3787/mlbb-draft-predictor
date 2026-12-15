"""Small test helpers for building Rone Arena-shaped fixtures."""

from pathlib import Path

from pipeline.fetch import write_raw as _write_raw

FIXED_TIMESTAMP = "2026-12-15T00:00:00Z"


def write_raw(raw_dir: str | Path, cache_name: str, body: dict) -> Path:
    _write_raw(
        raw_dir,
        cache_name,
        path=f"/{cache_name}",
        body=body,
        fetched_at=FIXED_TIMESTAMP,
    )
    return Path(raw_dir) / f"{cache_name}.json"


def api_records(records: list[dict], total: int | None = None) -> dict:
    return {
        "code": 0,
        "message": "OK",
        "data": {"records": records, "total": len(records) if total is None else total},
        "traceID": None,
    }
