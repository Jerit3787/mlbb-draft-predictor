import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import requests


class FakeResponse:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}

    def json(self):
        return self._payload


class FakeSession:
    def __init__(self, actions):
        self.actions = list(actions)
        self.calls = []

    def get(self, url, timeout=None):
        self.calls.append((url, timeout))
        if not self.actions:
            raise AssertionError(f"unexpected HTTP call: {url}")
        action = self.actions.pop(0)
        if isinstance(action, Exception):
            raise action
        return action


class FakeTime:
    def __init__(self):
        self.now = 100.0
        self.sleeps = []

    def clock(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


class FetchTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def make_client(self, session, fake_time=None, **kwargs):
        from pipeline.fetch import RoneClient

        fake_time = fake_time or FakeTime()
        return RoneClient(
            base_urls=("https://primary.test/api", "https://mirror.test/api"),
            raw_dir=self.raw_dir,
            session=session,
            clock=fake_time.clock,
            sleep=fake_time.sleep,
            **kwargs,
        )

    def test_cache_hit_skips_http(self):
        from pipeline.fetch import get_raw_path, raw_exists, write_raw
        from pipeline.fetch import RoneClient

        write_raw(
            self.raw_dir,
            "cached",
            path="/cached",
            body={"code": 0, "data": {"ok": True}},
            fetched_at="2026-12-15T00:00:00Z",
        )
        self.assertTrue(raw_exists(self.raw_dir, "cached"))
        session = FakeSession([])
        client = self.make_client(session)
        body = client.get_json("/cached", cache_name="cached")
        self.assertEqual(body, {"code": 0, "data": {"ok": True}})
        self.assertEqual(session.calls, [])
        self.assertEqual(get_raw_path(self.raw_dir, "cached"), self.raw_dir / "cached.json")

    def test_throttle_spaces_requests(self):
        fake_time = FakeTime()
        session = FakeSession(
            [FakeResponse(200, {"n": 1}), FakeResponse(200, {"n": 2})]
        )
        client = self.make_client(session, fake_time=fake_time, min_interval=0.25)
        self.assertEqual(client.get_json("/a", cache_name="a"), {"n": 1})
        self.assertEqual(client.get_json("/b", cache_name="b"), {"n": 2})
        self.assertGreaterEqual(fake_time.sleeps[0], 0.25 - 1e-9)
        self.assertAlmostEqual(fake_time.sleeps[0], 0.25, places=6)

    def test_retry_503_then_success(self):
        fake_time = FakeTime()
        session = FakeSession([FakeResponse(503, {}), FakeResponse(200, {"ok": 1})])
        client = self.make_client(session, fake_time=fake_time)
        body = client.get_json("/flaky", cache_name="flaky")
        self.assertEqual(body, {"ok": 1})
        self.assertEqual(fake_time.sleeps, [2.0])
        self.assertTrue((self.raw_dir / "flaky.json").exists())
        self.assertIn("primary.test", session.calls[0][0])
        self.assertIn("mirror.test", session.calls[1][0])

    def test_retry_429_uses_upstream_backoff(self):
        fake_time = FakeTime()
        session = FakeSession([FakeResponse(429, {}), FakeResponse(200, {"ok": 2})])
        client = self.make_client(session, fake_time=fake_time, upstream_backoff=10.0)
        self.assertEqual(client.get_json("/limited", cache_name="limited"), {"ok": 2})
        self.assertEqual(fake_time.sleeps[0], 10.0)

    def test_mirror_fallback(self):
        fake_time = FakeTime()
        session = FakeSession(
            [requests.ConnectionError("primary down"), FakeResponse(200, {"ok": 3})]
        )
        client = self.make_client(session, fake_time=fake_time)
        self.assertEqual(client.get_json("/fallback", cache_name="fallback"), {"ok": 3})
        self.assertEqual(len(session.calls), 2)
        self.assertEqual(fake_time.sleeps, [2.0])
        self.assertTrue((self.raw_dir / "fallback.json").exists())

    def test_404_not_cached(self):
        from pipeline.fetch import FetchError, raw_exists

        session = FakeSession([FakeResponse(404, {"error": "not found"})])
        client = self.make_client(session)
        with self.assertRaises(FetchError):
            client.get_json("/missing", cache_name="missing")
        self.assertFalse(raw_exists(self.raw_dir, "missing"))
        self.assertEqual(len(session.calls), 1)

    def test_persistent_failure_raises_fetch_error(self):
        from pipeline.fetch import FetchError

        fake_time = FakeTime()
        session = FakeSession([FakeResponse(503, {}) for _ in range(10)])
        client = self.make_client(session, fake_time=fake_time, max_retries=3)
        with self.assertRaises(FetchError) as ctx:
            client.get_json("/down", cache_name="down_forever")
        self.assertIn("down_forever", str(ctx.exception))
        self.assertEqual(len(session.calls), 4)

    def test_waits_longer_and_longer_while_the_source_is_busy(self):
        fake_time = FakeTime()
        busy = FakeResponse(429, {"message": "Try again in a minute."})
        session = FakeSession([busy, requests.ConnectionError("cut off"), FakeResponse(503), FakeResponse(200, {"ok": 1})])
        client = self.make_client(session, fake_time=fake_time, max_retries=0, wait_budget=3600)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(client.get_json("/busy", cache_name="busy"), {"ok": 1})
        self.assertEqual(fake_time.sleeps, [60, 120, 300])
        self.assertIn("HTTP 429", out.getvalue())
        self.assertIn("Try again in a minute.", out.getvalue())

    def test_all_requests_share_one_waiting_budget(self):
        from pipeline.fetch import FetchError

        fake_time = FakeTime()
        session = FakeSession([FakeResponse(429) for _ in range(6)])
        client = self.make_client(session, fake_time=fake_time, max_retries=0, wait_budget=200)
        with contextlib.redirect_stdout(io.StringIO()):
            for name in ("one", "two", "three"):
                with self.assertRaisesRegex(FetchError, "HTTP 429"):
                    client.get_json(f"/{name}", cache_name=name)
        # The last wait is cut to what is left, and the later requests do not wait at all.
        self.assertEqual([s for s in fake_time.sleeps if s >= 1], [60, 120, 20])
        self.assertEqual(session.actions, [])

    def test_an_answer_makes_the_next_wait_short_again(self):
        fake_time = FakeTime()
        busy, good = FakeResponse(429), FakeResponse(200, {"ok": 1})
        client = self.make_client(
            FakeSession([busy, busy, good, busy, good]), fake_time=fake_time, max_retries=0, wait_budget=3600
        )
        with contextlib.redirect_stdout(io.StringIO()):
            client.get_json("/one", cache_name="one")
            client.get_json("/two", cache_name="two")
        self.assertEqual([s for s in fake_time.sleeps if s >= 1], [60, 120, 60])

    def test_does_not_wait_for_errors_that_stay(self):
        from pipeline.fetch import FetchError

        for status in (404, 500):
            fake_time = FakeTime()
            client = self.make_client(FakeSession([FakeResponse(status)]), fake_time=fake_time, max_retries=0, wait_budget=3600)
            with self.assertRaisesRegex(FetchError, f"HTTP {status}"):
                client.get_json("/broken", cache_name="broken")
            self.assertEqual(fake_time.sleeps, [])

    def test_waiting_is_off_unless_asked_for(self):
        from pipeline.fetch import wait_budget

        for value, seconds in ((None, 0), ("", 0), ("60", 3600)):
            with mock.patch.dict(os.environ, {} if value is None else {"RONE_WAIT_MINUTES": value}):
                if value is None:
                    os.environ.pop("RONE_WAIT_MINUTES", None)
                self.assertEqual(wait_budget(), seconds)

    def test_build_url_and_raw_roundtrip(self):
        from pipeline.fetch import build_url, load_raw, write_raw

        url = build_url("https://host.test/api/", "/heroes/rank", {"rank": "mythic", "days": 7})
        self.assertEqual(url, "https://host.test/api/heroes/rank?rank=mythic&days=7")
        write_raw(
            self.raw_dir,
            "roundtrip",
            path="/x",
            body={"a": [1, 2, 3]},
            fetched_at="2026-12-15T01:02:03Z",
        )
        envelope = json.loads((self.raw_dir / "roundtrip.json").read_text(encoding="utf-8"))
        self.assertEqual(envelope["fetchedAt"], "2026-12-15T01:02:03Z")
        self.assertEqual(envelope["path"], "/x")
        self.assertEqual(load_raw(self.raw_dir, "roundtrip"), {"a": [1, 2, 3]})


if __name__ == "__main__":
    unittest.main()
