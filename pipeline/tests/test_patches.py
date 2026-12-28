import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

from pipeline.patches import CREDIT, collect_patches, parse_patch, patches_for_app

TODAY = date(2026, 12, 28)


def _row(version, day, title=None):
    return {"version": version, "date": day, "title": title or f"Patch Notes {version}"}


def _detail(version, day, adjustments=(), new=(), **extra):
    data = {
        **_row(version, day),
        "link": f"https://mobilelegends.fandom.com/wiki/Patch_Notes_{version}",
        "sections": [{"html": "<i>released on the Official Server.</i>"}],
        "adjustments": [{"name": name, "type": kind} for name, kind in adjustments],
        "newHeroes": list(new),
        **extra,
    }
    return {"data": data}


class FakeClient:
    def __init__(self, bodies):
        self.bodies = bodies
        self.paths = []

    def get_json(self, path, params=None, *, cache_name, force=False):
        self.paths.append(path)
        if path not in self.bodies:
            raise RuntimeError("HTTP 404")
        return self.bodies[path]


class ParseTests(unittest.TestCase):
    def test_reads_changes_and_new_heroes(self):
        patch = parse_patch(
            _detail(
                "2.2.38",
                "2026-12-18",
                [("Masha", "nerf"), ("Masha", "nerf"), ("Ruby", "buff"), ("Sun", "rework")],
                [{"name": "Shepherd of Smiles", "epithet": "Dori"}],
            )
        )
        self.assertEqual(patch["changes"], {"Masha": "nerf", "Ruby": "buff", "Sun": "adjust"})
        self.assertEqual(patch["newHeroes"], [["Shepherd of Smiles", "Dori"]])

    def test_buff_and_nerf_together_are_an_adjustment(self):
        patch = parse_patch(_detail("2.2.38", "2026-12-18", [("Sora", "buff"), ("Sora", "nerf")]))
        self.assertEqual(patch["changes"], {"Sora": "adjust"})

    def test_rejects_test_server_and_malformed_patches(self):
        changes = [("Ruby", "buff")]
        self.assertIsNone(parse_patch(_detail("2.2.42", "2026-12-17", changes, title="Patch 2.2.42 (Advanced Server)")))
        self.assertIsNone(
            parse_patch(_detail("2.2.42", "2026-12-17", changes, sections=[{"html": "for the Advanced Server"}]))
        )
        self.assertIsNone(parse_patch(_detail("latest", "2026-12-17", changes)))
        self.assertIsNone(parse_patch(_detail("2.2.42", "December 2026", changes)))
        self.assertIsNone(parse_patch(_detail("2.2.42", "2026-12-17")))
        self.assertIsNone(parse_patch({"error": "Patch not found"}))

    def test_links_only_to_the_wikis(self):
        for link in ("javascript:alert(1)", "https://example.com/x", "http://liquipedia.net/x", None):
            patch = parse_patch(_detail("2.2.38", "2026-12-18", [("Ruby", "buff")], link=link))
            self.assertEqual(patch["url"], CREDIT["url"])


class CollectTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "patch_notes.json"

    def _store(self, *patches):
        self.path.write_text(json.dumps({"patches": list(patches)}), encoding="utf-8")

    def _stored(self):
        return {p["version"]: p for p in json.loads(self.path.read_text(encoding="utf-8"))["patches"]}

    def _hand(self, version, day, changes):
        return {"version": version, "date": day, "url": CREDIT["url"], "source": "by hand", "changes": changes}

    def test_fetches_only_recent_official_patches(self):
        client = FakeClient(
            {
                "/patches": {
                    "data": [
                        _row("2.2.42", "2026-12-17", "Patch Notes 2.2.42 (Advanced Server)"),
                        _row("2.2.38", "2026-12-18"),
                        _row("2.2.50", "2027-02-01"),
                        _row("2.1.95", "2026-08-04"),
                    ]
                },
                "/patches/2.2.38": _detail("2.2.38", "2026-12-18", [("Ruby", "buff")]),
            }
        )
        self.assertEqual(collect_patches(client, self.path, TODAY), {"patches": 1, "errors": []})
        self.assertEqual(client.paths, ["/patches", "/patches/2.2.38"])

    def test_hand_entry_stays_until_the_source_has_it(self):
        self._store(
            self._hand("2.2.38a", "2026-12-24", {"Kaja": "buff"}), self._hand("2.2.38", "2026-12-16", {})
        )
        bodies = {
            "/patches": {"data": [_row("2.2.38", "2026-12-18")]},
            "/patches/2.2.38": _detail("2.2.38", "2026-12-18", [("Ruby", "buff")]),
        }
        collect_patches(FakeClient(bodies), self.path, TODAY)
        stored = self._stored()
        self.assertEqual(stored["2.2.38a"]["changes"], {"Kaja": "buff"})
        self.assertEqual(stored["2.2.38"]["changes"], {"Ruby": "buff"})
        self.assertEqual(stored["2.2.38"]["date"], "2026-12-16")

        bodies["/patches"]["data"].append(_row("2.2.38a", "2026-12-25"))
        bodies["/patches/2.2.38a"] = _detail("2.2.38a", "2026-12-25", [("Kaja", "buff"), ("Marcel", "nerf")])
        collect_patches(FakeClient(bodies), self.path, TODAY)
        self.assertEqual(self._stored()["2.2.38a"]["source"], "mlbbdex")

    def test_an_unreadable_patch_keeps_its_entry_and_old_ones_go(self):
        self._store(
            self._hand("2.2.38", "2026-12-16", {"Ruby": "buff"}), self._hand("2.1.95", "2026-08-04", {"Chou": "nerf"})
        )
        result = collect_patches(FakeClient({"/patches": {"data": [_row("2.2.38", "2026-12-18")]}}), self.path, TODAY)
        self.assertEqual(len(result["errors"]), 1)
        self.assertEqual(list(self._stored()), ["2.2.38"])


class AppTests(unittest.TestCase):
    HEROES = [{"id": 1, "name": "Kaja"}, {"id": 2, "name": "X.Borg"}, {"id": 3, "name": "Dori"}]

    def _patch(self, version, day, changes, new=()):
        return {"version": version, "date": day, "url": CREDIT["url"], "changes": changes, "newHeroes": list(new)}

    def test_newest_first_with_ids(self):
        notes = {
            "patches": [
                self._patch("2.2.38", "2026-12-16", {"X.Borg": "buff", "Nobody": "nerf"}, [["Smiles", "Dori"]]),
                self._patch("2.2.38a", "2026-12-24", {"Kaja": "buff"}),
                self._patch("2.2.20", "2026-11-01", {"Kaja": "nerf"}),
            ]
        }
        patches, unknown = patches_for_app(notes, self.HEROES, "2026-12-28")
        self.assertEqual([p["version"] for p in patches["list"]], ["2.2.38a", "2.2.38"])
        self.assertEqual(patches["list"][1]["changes"], {"2": "buff", "3": "new"})
        self.assertEqual(unknown, ["Nobody"])

    def test_nothing_recent(self):
        self.assertEqual(patches_for_app({"patches": []}, self.HEROES, "2026-12-28"), (None, []))


if __name__ == "__main__":
    unittest.main()
