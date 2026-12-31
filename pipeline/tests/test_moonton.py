import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import requests

from pipeline import config


class FakeResponse:
    def __init__(self, status_code, payload=None, content_type="application/json"):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}
        self.headers = {"content-type": content_type}

    def json(self):
        return self._payload


class FakePostSession:
    def __init__(self, actions):
        self.actions = list(actions)
        self.calls = []

    def post(self, url, json=None, timeout=None):
        self.calls.append({"url": url, "json": json, "timeout": timeout})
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


def records(recs, total=None):
    return {"code": 0, "message": "OK", "data": {"records": recs, "total": len(recs) if total is None else total}}


class ResolveEndpointTests(unittest.TestCase):
    def test_hero_list_rank_and_detail_payloads(self):
        from pipeline.moonton import resolve_endpoint

        heroes = resolve_endpoint("/heroes", {"size": 300, "order": "asc"})
        self.assertEqual(heroes["source"], "2669606")
        self.assertEqual(heroes["endpoint"], "2756564")
        self.assertEqual(
            heroes["payload"],
            {
                "pageSize": 300,
                "pageIndex": 1,
                "sorts": [{"data": {"field": "hero_id", "order": "asc"}, "type": "sequence"}],
                "fields": ["hero_id", "hero.data.head", "hero.data.name", "hero.data.smallmap"],
            },
        )

        rank = resolve_endpoint(
            "/heroes/rank",
            {"days": 7, "rank": "mythic", "sort_field": "win_rate", "sort_order": "desc", "size": 300},
        )
        self.assertEqual(rank["endpoint"], "2756569")
        self.assertEqual(rank["payload"]["filters"], [
            {"field": "bigrank", "operator": "eq", "value": "7"},
            {"field": "match_type", "operator": "eq", "value": "0"},
        ])
        self.assertEqual(
            rank["payload"]["sorts"],
            [{"data": {"field": "main_hero_win_rate", "order": "desc"}, "type": "sequence"}],
        )

        detail = resolve_endpoint("/heroes/42", None)
        self.assertEqual(detail["endpoint"], "2756564")
        self.assertEqual(detail["payload"]["filters"], [{"field": "hero_id", "operator": "eq", "value": 42}])
        self.assertEqual(detail["payload"]["object"], [])

    def test_academy_payloads_match_the_proxy_contract(self):
        from pipeline.moonton import resolve_endpoint

        equipment = resolve_endpoint("/academy/equipment", {"size": 300})
        self.assertEqual(equipment["source"], "2713644")
        self.assertEqual(equipment["endpoint"], "2775075")
        self.assertEqual(equipment["payload"], {"pageSize": 300, "pageIndex": 1, "filters": [], "sorts": []})

        version = resolve_endpoint("/academy/meta/version", {"size": 50, "order": "desc"})
        self.assertEqual(version["endpoint"], "2718124")
        self.assertEqual(version["payload"]["filters"], [{"field": "formId", "operator": "eq", "value": 2777742}])
        self.assertEqual(version["payload"]["type"], "form.item.all")
        self.assertEqual(version["payload"]["object"], [2675413])

        teammates = resolve_endpoint("/academy/heroes/7/teammates", {"rank": "mythic", "size": 300})
        self.assertEqual(teammates["endpoint"], "2777391")
        self.assertEqual(teammates["payload"]["filters"], [
            {"field": "main_heroid", "operator": "eq", "value": 7},
            {"field": "camp_type", "operator": "eq", "value": "1"},
            {"field": "big_rank", "operator": "eq", "value": "7"},
        ])
        counters = resolve_endpoint("/academy/heroes/7/counters", {"rank": "mythic", "size": 300})
        self.assertEqual(counters["payload"]["filters"][1]["value"], 0)

        builds = resolve_endpoint("/academy/heroes/7/builds", {"lane": "gold", "rank": "mythic", "size": 3})
        self.assertEqual(builds["endpoint"], "2776688")
        self.assertEqual(builds["payload"]["filters"], [
            {"field": "heroid", "operator": "eq", "value": 7},
            {"field": "real_road", "operator": "eq", "value": 5},
            {"field": "big_rank", "operator": "eq", "value": "7"},
        ])

        timeline = resolve_endpoint("/academy/heroes/7/win-rate/timeline", {"lane": "exp", "rank": "legend", "size": 1})
        self.assertEqual(timeline["endpoint"], "2777027")
        self.assertEqual(timeline["payload"]["filters"], [
            {"field": "heroid", "operator": "eq", "value": 7},
            {"field": "big_rank", "operator": "eq", "value": "6"},
            {"field": "real_road", "operator": "eq", "value": 1},
        ])

        recommended = resolve_endpoint("/academy/heroes/7/recommended", {"size": 50})
        self.assertEqual(recommended["endpoint"], "2718124")
        self.assertEqual(recommended["payload"]["filters"], [
            {"field": "formId", "operator": "eq", "value": 2737553},
            {"field": "data.state", "operator": "eq", "value": "release"},
            {"field": "data.data.hero.hero_id", "operator": "eq", "value": 7},
            {"field": "data.data.language", "operator": "eq", "value": "en"},
        ])
        self.assertEqual(recommended["payload"]["type"], "form.item.all")

    def test_skill_combos_and_position_filters(self):
        from pipeline.moonton import resolve_endpoint

        combos = resolve_endpoint("/heroes/9/skill-combos", {"size": 50})
        self.assertEqual(combos["endpoint"], "2674711")
        self.assertEqual(combos["payload"]["object"], [2684183])

        positions = resolve_endpoint("/heroes/positions", {"size": 300, "order": "asc"})
        self.assertEqual(positions["payload"]["filters"], [
            {"field": "<hero.data.sortid>", "operator": "hasAnyOf", "value": [1, 2, 3, 4, 5, 6]},
            {"field": "<hero.data.roadsort>", "operator": "hasAnyOf", "value": [1, 2, 3, 4, 5]},
        ])
        self.assertEqual(positions["payload"]["object"], [])

    def test_unsupported_paths_are_rejected(self):
        from pipeline.fetch import FetchError
        from pipeline.moonton import resolve_endpoint

        for path in ("/esports/id/schedule", "/patches", "/heroes/1/unknown"):
            with self.assertRaises(FetchError):
                resolve_endpoint(path)

    def test_bulk_queries_target_the_selected_rank(self):
        from pipeline.moonton import builds_bulk_query, matchups_bulk_query, timelines_bulk_query

        for builder, endpoint_check in ((matchups_bulk_query, "7"), (timelines_bulk_query, "7"), (builds_bulk_query, "7")):
            query = builder("honor")
            self.assertEqual(query["filters"], [{"field": "big_rank", "operator": "eq", "value": "8"}])
        self.assertEqual(matchups_bulk_query("mythic")["filters"][0]["value"], "7")
        self.assertEqual(timelines_bulk_query("mythic")["filters"][0]["value"], "7")


class MoontonClientTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def make_client(self, session, fake_time=None, **kwargs):
        from pipeline.moonton import MoontonClient

        fake_time = fake_time or FakeTime()
        return MoontonClient(
            base_urls=("https://gms.test/api",),
            raw_dir=self.raw_dir,
            session=session,
            clock=fake_time.clock,
            sleep=fake_time.sleep,
            min_interval=0,
            **kwargs,
        )

    def test_get_json_posts_payload_and_normalizes_response(self):
        payload = {
            "code": 0,
            "data": {
                "records": [
                    {
                        "_id": "abc",
                        "sourceId": 100,
                        "data": {
                            "name": "Miya",
                            "desc": "Stun for 1s. Gain <Num1> gold.",
                            "skilldesc_text": "Gain <Num1> gold.",
                        },
                    }
                ],
                "total": 1,
            },
        }
        session = FakePostSession([FakeResponse(200, payload)])
        client = self.make_client(session)
        body = client.get_json(
            "/heroes/rank",
            params={"days": 7, "rank": "mythic", "sort_field": "win_rate", "sort_order": "desc", "size": 300},
            cache_name="rank_mythic",
        )
        self.assertEqual(len(session.calls), 1)
        call = session.calls[0]
        self.assertEqual(call["url"], "https://gms.test/api/gms/source/2669606/2756569")
        self.assertEqual(call["json"]["filters"][0], {"field": "bigrank", "operator": "eq", "value": "7"})
        record = body["data"]["records"][0]
        self.assertNotIn("_id", record)
        self.assertNotIn("sourceId", record)
        self.assertNotIn("<Num1>", record["data"]["desc"])
        self.assertEqual(record["data"]["skilldesc_text"], "Gain <Num1> gold.")
        cached = json.loads((self.raw_dir / "rank_mythic.json").read_text(encoding="utf-8"))
        self.assertEqual(cached["path"], "/gms/source/2669606/2756569")
        self.assertEqual(cached["body"], body)

        # Cache hit does not touch the network.
        again = client.get_json("/heroes/rank", params={"days": 7, "rank": "mythic"}, cache_name="rank_mythic")
        self.assertEqual(again, body)
        self.assertEqual(len(session.calls), 1)

    def test_default_session_headers_say_what_the_client_is(self):
        from pipeline.moonton import MoontonClient

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch("pipeline.moonton.requests.Session") as session_cls:
                session = session_cls.return_value
                session.headers = mock.MagicMock()
                session.post.return_value = FakeResponse(200, {"code": 0, "data": {"records": []}})
                client = MoontonClient(raw_dir=tmp, min_interval=0)
                client.get_json("/academy/equipment", {"size": 20}, cache_name="equipment")
                headers = session.headers.update.call_args[0][0]
                self.assertIn("mlbb-draft-assistant", headers["User-Agent"])
                self.assertNotIn("Mozilla", headers["User-Agent"])
                self.assertNotIn("Origin", headers)
                self.assertNotIn("Referer", headers)
                self.assertEqual(headers["x-lang"], "en")
                self.assertEqual(headers["Content-Type"], "application/json;charset=UTF-8")
                session.post.assert_called_once()
                url = session.post.call_args.args[0]
                self.assertEqual(url, "https://api.gms.moontontech.com/api/gms/source/2713644/2775075")

    def test_force_refetches_and_overwrites_cache(self):
        session = FakePostSession([
            FakeResponse(200, records([{"data": {"game_version": "2.1.18"}}])),
            FakeResponse(200, records([{"data": {"game_version": "2.2.0"}}])),
        ])
        client = self.make_client(session)
        first = client.get_json("/academy/meta/version", {"size": 50, "order": "desc"}, cache_name="meta_version")
        self.assertEqual(first["data"]["records"][0]["data"]["game_version"], "2.1.18")
        forced = client.get_json(
            "/academy/meta/version", {"size": 50, "order": "desc"}, cache_name="meta_version", force=True
        )
        self.assertEqual(forced["data"]["records"][0]["data"]["game_version"], "2.2.0")
        self.assertEqual(len(session.calls), 2)

    def test_answers_carry_the_time_the_source_updated_them(self):
        from pipeline.moonton import rates_updated_at

        rows = [
            {"_updatedAt": 1798580467698, "data": {"main_heroid": 1}},
            {"_updatedAt": 1798576867555, "data": {"main_heroid": 2}},
        ]
        session = FakePostSession([FakeResponse(200, records(rows)), FakeResponse(200, records(rows)), FakeResponse(200, records([]))])
        client = self.make_client(session)
        body = client.get_json("/heroes/rank", {"days": 7, "rank": "mythic", "size": 300}, cache_name="rank_mythic")
        self.assertEqual(body["sourceUpdatedAt"], "2026-12-29T21:41:07Z")
        self.assertNotIn("_updatedAt", body["data"]["records"][0])
        self.assertEqual(rates_updated_at(client), "2026-12-29T21:41:07Z")
        self.assertEqual(session.calls[1]["json"]["filters"], session.calls[0]["json"]["filters"])
        self.assertIn("_updatedAt", session.calls[1]["json"]["fields"])
        self.assertIsNone(rates_updated_at(client))

    def test_firewall_block_stops_at_once_and_sends_nothing_more(self):
        from pipeline.fetch import BusyError
        from pipeline.moonton import BlockedError

        fake_time = FakeTime()
        session = FakePostSession([FakeResponse(405, {}, content_type="text/html")])
        client = self.make_client(session, fake_time=fake_time, wait_budget=3600)
        with self.assertRaisesRegex(BlockedError, "405") as caught:
            client.get_json("/academy/equipment", {"size": 1}, cache_name="equipment")
        self.assertNotIsInstance(caught.exception, BusyError)
        # Callers that carry on after one failed address must not keep knocking.
        with self.assertRaises(BlockedError):
            client.get_json("/academy/spells", {"size": 1}, cache_name="spells")
        self.assertEqual(len(session.calls), 1)
        self.assertEqual(fake_time.sleeps, [])

    def test_429_and_5xx_retry(self):
        fake_time = FakeTime()
        session = FakePostSession([
            FakeResponse(429, {"message": "slow down"}),
            FakeResponse(502, {}),
            FakeResponse(200, {"code": 0, "data": {"records": []}}),
        ])
        client = self.make_client(session, fake_time=fake_time, upstream_backoff=5.0)
        body = client.get_json("/academy/emblems", {"size": 1}, cache_name="emblems")
        self.assertEqual(body["code"], 0)
        self.assertEqual(fake_time.sleeps, [5.0, 4.0])

    def test_network_error_retries_then_succeeds(self):
        fake_time = FakeTime()
        session = FakePostSession([
            requests.ConnectionError("cut off"),
            FakeResponse(200, {"code": 0, "data": {"records": []}}),
        ])
        client = self.make_client(session, fake_time=fake_time)
        self.assertEqual(client.get_json("/academy/spells", {"size": 1}, cache_name="spells")["code"], 0)
        self.assertEqual(fake_time.sleeps, [2.0])

    def test_nonzero_code_is_an_error_and_is_not_cached(self):
        from pipeline.fetch import FetchError, raw_exists

        session = FakePostSession([FakeResponse(200, {"code": 10407, "message": "接口下线"})])
        client = self.make_client(session)
        with self.assertRaisesRegex(FetchError, "10407"):
            client.get_json("/academy/heroes/1/recommended", {"size": 1}, cache_name="recommended")
        self.assertFalse(raw_exists(self.raw_dir, "recommended"))

    def test_persistent_busy_raises_busy_error(self):
        from pipeline.fetch import BusyError

        fake_time = FakeTime()
        session = FakePostSession([FakeResponse(429) for _ in range(5)])
        client = self.make_client(session, fake_time=fake_time, max_retries=1, upstream_backoff=10.0)
        with self.assertRaises(BusyError):
            client.get_json("/academy/roles", {"size": 1}, cache_name="roles")
        self.assertEqual(len(session.calls), 2)
        self.assertEqual(fake_time.sleeps, [10.0])

    def test_collect_paginates_until_total(self):
        session = FakePostSession([
            FakeResponse(200, records([{"data": {"hero_id": 1}}, {"data": {"hero_id": 2}}, {"data": {"hero_id": 3}}], total=5)),
            FakeResponse(200, records([{"data": {"hero_id": 4}}, {"data": {"hero_id": 5}}], total=5)),
        ])
        client = self.make_client(session)
        rows = client.collect(
            "2713644",
            "2777391",
            {"pageSize": 1, "pageIndex": 1, "filters": [{"field": "big_rank", "operator": "eq", "value": "7"}], "sorts": []},
            page_size=3,
        )
        self.assertEqual([r["data"]["hero_id"] for r in rows], [1, 2, 3, 4, 5])
        self.assertEqual([c["json"]["pageIndex"] for c in session.calls], [1, 2])
        self.assertEqual([c["json"]["pageSize"] for c in session.calls], [3, 3])
        self.assertEqual(session.calls[0]["url"], "https://gms.test/api/gms/source/2713644/2777391")

    def test_collect_stops_on_short_page_without_total(self):
        session = FakePostSession([
            FakeResponse(200, records([{"data": {"hero_id": 1}}, {"data": {"hero_id": 2}}])),
        ])
        client = self.make_client(session)
        rows = client.collect("2669606", "2756564", {"pageSize": 1, "pageIndex": 1}, page_size=3)
        self.assertEqual(len(rows), 2)
        self.assertEqual(len(session.calls), 1)

    def test_collect_keeps_going_when_the_source_sends_smaller_pages(self):
        rows = [{"data": {"hero_id": i}} for i in range(1, 6)]
        session = FakePostSession([FakeResponse(200, records(rows[i : i + 2], total=5)) for i in (0, 2, 4)])
        client = self.make_client(session)
        self.assertEqual(client.collect("2713644", "2777391", {}, page_size=300), rows)

    def test_collect_refuses_an_incomplete_answer(self):
        from pipeline.fetch import FetchError

        pages = [records([{"data": {"hero_id": 1}}, {"data": {"hero_id": 2}}], total=5), records([], total=5)]
        client = self.make_client(FakePostSession([FakeResponse(200, page) for page in pages]))
        with self.assertRaisesRegex(FetchError, "2 of 5"):
            client.collect("2713644", "2777391", {}, page_size=2)

    def test_collect_refuses_to_stop_at_the_page_limit(self):
        from pipeline.fetch import FetchError

        session = FakePostSession([FakeResponse(200, records([{"data": {"hero_id": i}}], total=5)) for i in (1, 2)])
        with self.assertRaisesRegex(FetchError, "2 of 5"):
            self.make_client(session).collect("2713644", "2777391", {}, page_size=1, max_pages=2)


if __name__ == "__main__":
    unittest.main()
