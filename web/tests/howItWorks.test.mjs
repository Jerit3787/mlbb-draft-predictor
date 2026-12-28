import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { howItWorks } from "../js/howItWorks.js";
import { makeBundle } from "./helpers.mjs";

const real = JSON.parse(readFileSync(new URL("../data/draft-data.json", import.meta.url), "utf8"));

test("howItWorks explains the app with the published figures", () => {
  const { intro, details } = howItWorks(real);
  const trust = intro.find((part) => part.title === "How far to trust it").text;
  const accuracy = real.model.metrics.chronological.draftOnly.accuracy;
  assert.ok(trust.includes(`${(accuracy * 100).toFixed(1)}%`));
  assert.ok(trust.includes("not been tested on ranked games"));
  assert.deepEqual(
    details.map((detail) => detail.key),
    ["how-data", "how-ranked", "how-pro", "how-tests", "how-calibration", "how-limits"]
  );
  assert.doesNotMatch(JSON.stringify({ intro, details }), /undefined|NaN|\[object/);
});

test("howItWorks copes with app data that has no test figures", () => {
  const { intro, details } = howItWorks(makeBundle());
  assert.equal(intro.length, 4);
  assert.ok(details.some((detail) => detail.key === "how-limits"));
  assert.doesNotMatch(JSON.stringify({ intro, details }), /undefined|NaN|\[object/);
});
