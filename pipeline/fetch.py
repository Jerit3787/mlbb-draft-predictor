"""Cached, throttled HTTP client for the legacy Rone Arena proxy and generic GET sources."""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlencode

import requests

from . import config


# Answers that mean "try again later". 500 is left out: some addresses always return it.
BUSY_STATUSES = (429, 502, 503, 504)
BUSY_WAITS = (60, 120, 300, 600, 900)


class FetchError(RuntimeError):
    """Raised when a cached API request cannot be completed."""


class BusyError(FetchError):
    """The source is busy or cannot be reached, so the same request can work later."""


def wait_budget() -> float:
    """Seconds a client may wait in total for a busy source. The daily job sets it; the default is none."""
    minutes = os.environ.get("MOONTON_WAIT_MINUTES") or os.environ.get("RONE_WAIT_MINUTES") or 0
    return 60 * float(minutes)


def _explain(response: Any) -> str:
    """The message an error answer carries, if any."""
    try:
        message = response.json().get("message")
    except (AttributeError, ValueError):
        return ""
    return f" ({str(message)[:200]})" if message else ""


def build_url(base: str, path: str, params: dict[str, Any] | None = None) -> str:
    url = base.rstrip("/") + "/" + path.lstrip("/")
    if params:
        url += "?" + urlencode(params)
    return url


def get_raw_path(raw_dir: str | Path, cache_name: str) -> Path:
    return Path(raw_dir) / f"{cache_name}.json"


def raw_exists(raw_dir: str | Path, cache_name: str) -> bool:
    return get_raw_path(raw_dir, cache_name).is_file()


def load_raw_envelope(raw_dir: str | Path, cache_name: str) -> dict:
    with get_raw_path(raw_dir, cache_name).open("r", encoding="utf-8") as handle:
        return json.load(handle)


def load_raw(raw_dir: str | Path, cache_name: str) -> Any:
    return load_raw_envelope(raw_dir, cache_name)["body"]


def write_raw(
    raw_dir: str | Path,
    cache_name: str,
    *,
    path: str,
    body: Any,
    fetched_at: str,
) -> None:
    raw_path = Path(raw_dir)
    raw_path.mkdir(parents=True, exist_ok=True)
    target = get_raw_path(raw_path, cache_name)
    tmp = target.with_name(f"{target.name}.tmp-{os.getpid()}-{time.time_ns()}")
    envelope = {"fetchedAt": fetched_at, "path": path, "body": body}
    try:
        with tmp.open("w", encoding="utf-8") as handle:
            json.dump(envelope, handle, ensure_ascii=False)
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink()


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class RoneClient:
    """Sequential client with disk cache, throttling, retries and mirror fallback."""

    def __init__(
        self,
        base_urls: tuple[str, ...] = config.BASE_URLS,
        raw_dir: str | Path = config.DATA_RAW,
        min_interval: float = config.MIN_REQUEST_INTERVAL,
        max_retries: int = 4,
        session: Any | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        backoff_base: float = 2.0,
        upstream_backoff: float = 10.0,
        timeout: float = 30.0,
        wait_budget: float = 0,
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
        self._wait_left = wait_budget
        self._waits = 0
        self._last_request: float | None = None

    def _get_session(self) -> Any:
        if self._session is None:
            session = requests.Session()
            session.headers.update(
                {
                    "User-Agent": (
                        "mlbb-draft-assistant/0.1 (personal project; "
                        "public data sources)"
                    ),
                    "Accept": "application/json",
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

        while True:
            try:
                body = self._fetch(path, params, cache_name)
            except BusyError as exc:
                if self._wait_left <= 0:
                    raise
                self._wait(exc)
            else:
                self._waits = 0
                return body

    def _wait(self, reason: BusyError) -> None:
        seconds = min(BUSY_WAITS[min(self._waits, len(BUSY_WAITS) - 1)], self._wait_left)
        self._waits += 1
        self._wait_left -= seconds
        print(f"{reason}\n  Waiting {seconds / 60:.1f} min; {self._wait_left / 60:.1f} min left after that.", flush=True)
        self._sleep(seconds)

    def _fetch(self, path: str, params: dict[str, Any] | None, cache_name: str) -> Any:
        session = self._get_session()
        attempts = self.max_retries + 1
        last_error = "unknown error"
        busy = False

        for attempt in range(attempts):
            base = self.base_urls[attempt % len(self.base_urls)]
            url = build_url(base, path, params)
            self._throttle()
            try:
                response = session.get(url, timeout=self.timeout)
            except requests.RequestException as exc:
                last_error = f"{type(exc).__name__}: {exc}"
                busy = True
                if attempt < attempts - 1:
                    self._sleep(self.backoff_base * (2**attempt))
                continue

            status = response.status_code
            busy = status in BUSY_STATUSES
            if status == 200:
                try:
                    body = response.json()
                except ValueError as exc:
                    raise FetchError(
                        f"Invalid JSON for cache '{cache_name}' from {url}"
                    ) from exc
                write_raw(
                    self.raw_dir,
                    cache_name,
                    path=path,
                    body=body,
                    fetched_at=_utc_now(),
                )
                return body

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

            raise FetchError(
                f"GET {url} failed with HTTP {status} for cache '{cache_name}'"
            )

        raise (BusyError if busy else FetchError)(
            f"Failed to fetch cache '{cache_name}' after {attempts} attempts: {last_error}"
        )
