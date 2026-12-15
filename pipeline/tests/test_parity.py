import json
import shutil
import subprocess
import unittest
from pathlib import Path

import numpy as np


class ExportedBundleParityTests(unittest.TestCase):
    def test_python_and_js_logits_match_on_exported_bundle(self):
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not available on PATH")
        root = Path(__file__).resolve().parents[2]
        bundle_path = root / "web" / "data" / "draft-data.json"
        games_path = root / "data" / "processed" / "pro_games.json"
        if not bundle_path.exists() or not games_path.exists():
            self.skipTest("exported bundle is not present")

        from pipeline.names import normalize_name
        from pipeline.train_model import hero_feature_vectors, matchup_features, predict_logit

        bundle = json.loads(bundle_path.read_text(encoding="utf-8"))
        games = json.loads(games_path.read_text(encoding="utf-8"))
        model = bundle["model"]
        self.assertEqual(model.get("defaultLens"), "ranked")
        self.assertEqual(set(model.get("lenses", {}).keys()), {"ranked", "pro"})
        rank_priors = model.get("rankPriors") or {}
        self.assertEqual(set(rank_priors.keys()), {"epic", "legend", "mythic", "honor", "glory"})
        self.assertEqual(rank_priors["mythic"], model["heroPrior"])
        self.assertTrue(bundle.get("meta", {}).get("rankMeta", {}).get("latestVersion"))

        hero_ids = [int(x) for x in model["heroIds"]]
        hero_count = len(hero_ids)
        index_by_id = {hid: i for i, hid in enumerate(hero_ids)}
        index_by_name = {
            normalize_name(hero["name"]): index_by_id[int(hero["id"])]
            for hero in bundle["heroes"]
            if int(hero["id"]) in index_by_id
        }
        ally = np.asarray(model["allyMatrix"], dtype=float)
        counter = np.asarray(model["counterMatrix"], dtype=float)
        vecs = hero_feature_vectors(bundle["heroes"], hero_ids)

        if model.get("training", {}).get("modelKind") == "hero_only":
            self.assertEqual(model["otherWeights"], [0.0] * len(model["otherWeights"]))
            self.assertEqual(model["otherScales"], [1.0] * len(model["otherScales"]))

        lineups = []
        idx_pairs = []
        for game in games:
            a_names = game.get("blue_heroes") or []
            b_names = game.get("red_heroes") or []
            a_idx = [index_by_name.get(normalize_name(name)) for name in a_names]
            b_idx = [index_by_name.get(normalize_name(name)) for name in b_names]
            if len(a_idx) != 5 or len(b_idx) != 5 or None in a_idx or None in b_idx:
                continue
            if len(set(a_idx + b_idx)) != 10:
                continue
            idx_pairs.append((a_idx, b_idx))
            lineups.append(
                {"a": [int(hero_ids[i]) for i in a_idx], "b": [int(hero_ids[i]) for i in b_idx]}
            )
            if len(lineups) == 4:
                break
        self.assertGreaterEqual(len(lineups), 2, "need valid real games for parity check")

        model_url = (root / "web" / "js" / "model.js").resolve().as_uri()
        bundle_js_path = json.dumps(str(bundle_path.resolve()))
        script = (
            'import fs from "node:fs";\n'
            f"import {{ evaluateBoard, evaluateIndicesFast, getCompiledModel }} from {json.dumps(model_url)};\n"
            f'const bundle = JSON.parse(fs.readFileSync({bundle_js_path}, "utf8"));\n'
            'const input = JSON.parse(fs.readFileSync(0, "utf8"));\n'
            "const compiled = getCompiledModel(bundle);\n"
            "const out = { ranked: {}, pro: {}, proEpic: [] };\n"
            'for (const tier of ["epic", "legend", "mythic", "honor", "glory"]) {\n'
            "  out.ranked[tier] = input.lineups.map(({ a, b }) => {\n"
            '    const r = evaluateBoard(bundle, a, b, { detailed: false, lens: "ranked", rankTier: tier });\n'
            "    const fast = evaluateIndicesFast(bundle, a.map((x) => compiled.indexById.get(x)), b.map((x) => compiled.indexById.get(x)), 'ranked', tier);\n"
            "    return { logit: r.logit, probability: r.probability, fast };\n"
            "  });\n"
            "}\n"
            "out.pro = input.lineups.map(({ a, b }) => {\n"
            '  const r = evaluateBoard(bundle, a, b, { detailed: false, lens: "pro", rankTier: "glory" });\n'
            "  const fast = evaluateIndicesFast(bundle, a.map((x) => compiled.indexById.get(x)), b.map((x) => compiled.indexById.get(x)), 'pro', 'glory');\n"
            "  return { logit: r.logit, probability: r.probability, fast };\n"
            "});\n"
            "out.proEpic = input.lineups.map(({ a, b }) => {\n"
            '  const r = evaluateBoard(bundle, a, b, { detailed: false, lens: "pro", rankTier: "epic" });\n'
            "  return { logit: r.logit, probability: r.probability };\n"
            "});\n"
            "process.stdout.write(JSON.stringify(out));\n"
        )
        completed = subprocess.run(
            [node, "--input-type=module", "-e", script],
            input=json.dumps({"lineups": lineups}),
            text=True,
            capture_output=True,
            cwd=root,
            timeout=60,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        js_out = json.loads(completed.stdout)

        def check_lens(lens_name: str, prior_vec: np.ndarray, js_results: list[dict]) -> None:
            lens_block = model["lenses"][lens_name]
            fitted = {
                "wHero": np.asarray(lens_block["heroWeights"], dtype=float),
                "wOther": np.asarray(lens_block["otherWeights"], dtype=float),
                "scales": np.asarray(lens_block["otherScales"], dtype=float),
            }
            temperature = float(lens_block["temperature"])
            self.assertEqual(len(js_results), len(idx_pairs))
            for (a_idx, b_idx), js in zip(idx_pairs, js_results):
                features = matchup_features(
                    a_idx,
                    b_idx,
                    hero_count=hero_count,
                    hero_prior=prior_vec,
                    ally_matrix=ally,
                    counter_matrix=counter,
                    hero_frontline=vecs["frontline"],
                    hero_hard_cc=vecs["hardCc"],
                    hero_early_wr=vecs["earlyWr"],
                    hero_late_wr=vecs["lateWr"],
                )
                logit = float(predict_logit(fitted, features, hero_count)[0])
                prob = float(1.0 / (1.0 + np.exp(-logit / temperature)))
                self.assertAlmostEqual(logit, js["logit"], places=9)
                self.assertAlmostEqual(prob, js["probability"], places=9)
                self.assertAlmostEqual(prob, js["fast"], places=9)

        for tier in ("epic", "legend", "mythic", "honor", "glory"):
            check_lens("ranked", np.asarray(rank_priors[tier], dtype=float), js_out["ranked"][tier])

        check_lens("pro", np.asarray(model["heroPrior"], dtype=float), js_out["pro"])
        for pro_glory, pro_epic in zip(js_out["pro"], js_out["proEpic"]):
            self.assertEqual(pro_glory["logit"], pro_epic["logit"])
            self.assertEqual(pro_glory["probability"], pro_epic["probability"])


if __name__ == "__main__":
    unittest.main()
