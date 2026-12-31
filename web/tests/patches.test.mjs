import test from "node:test";
import assert from "node:assert/strict";
import {
  changeNote,
  coverageLabel,
  coverageSince,
  heroChanges,
  openChange,
  patchLines,
  shortDay,
} from "../js/patches.js";

const bundle = {
  meta: {
    snapshotDate: "2026-12-28",
    proData: { dateRange: { latest: "2026-12-13" } },
    patches: {
      list: [
        { version: "2.2.38a", date: "2026-12-24", changes: { 1: "buff", 2: "nerf" } },
        { version: "2.2.38", date: "2026-12-16", changes: { 2: "nerf", 3: "adjust", 4: "new" } },
        { version: "2.2.23a", date: "2026-12-02", changes: { 5: "buff" } },
      ],
    },
  },
};

test("dates are short and safe", () => {
  assert.equal(shortDay("2026-12-04"), "4 Dec");
  assert.equal(shortDay(undefined), "unknown date");
  assert.equal(coverageLabel(bundle, "ranked"), "7 days to 28 Dec");
  assert.equal(coverageLabel(bundle, "pro"), "games to 13 Dec");
});

test("the rates are dated by when Moonton updated them, in the viewer's own day", () => {
  const ratesUpdatedAt = new Date(2026, 11, 26, 5, 41).toISOString();
  const dated = { meta: { ...bundle.meta, ratesUpdatedAt } };
  assert.equal(coverageLabel(dated, "ranked"), "7 days to 26 Dec");
  assert.equal(coverageSince(dated, "ranked", "2026-12-27"), "none");
  assert.equal(coverageSince(dated, "ranked", "2026-12-19"), "some");
});

test("ranked rates include a change fully once it is older than their 7 days", () => {
  assert.equal(coverageSince(bundle, "ranked", "2026-12-20"), "all");
  assert.equal(coverageSince(bundle, "ranked", "2026-12-21"), "some");
  assert.equal(coverageSince(bundle, "ranked", "2026-12-28"), "some");
  assert.equal(coverageSince(bundle, "ranked", "2026-12-29"), "none");
});

test("only heroes whose rates lag behind their change are marked", () => {
  assert.deepEqual(openChange(bundle, 1, "ranked"), { type: "buff", text: "Buffed 24 Dec" });
  assert.equal(openChange(bundle, 3, "ranked"), null);
  assert.deepEqual(openChange(bundle, 3, "pro"), { type: "adjust", text: "Adjusted 16 Dec" });
  assert.deepEqual(openChange(bundle, 4, "pro"), { type: "new", text: "New 16 Dec" });
  assert.equal(openChange(bundle, 9, "pro"), null);
});

test("the note names every recent change and what the rates cover", () => {
  assert.equal(
    changeNote(bundle, 2, "ranked"),
    "Nerfed in 2.2.38a (24 Dec), nerfed in 2.2.38 (16 Dec). The ranked rates mix games from before and after the latest change."
  );
  assert.equal(changeNote(bundle, 3, "ranked"), "Adjusted in 2.2.38 (16 Dec). The ranked rates already include this.");
  assert.equal(changeNote(bundle, 3, "pro"), "Adjusted in 2.2.38 (16 Dec). The pro numbers are from before the latest change.");
  assert.equal(changeNote(bundle, 5, "pro"), "Buffed in 2.2.23a (2 Dec). The pro numbers are mostly from before this.");
  assert.equal(changeNote(bundle, 9, "ranked"), null);
});

test("patch lines group heroes by change", () => {
  const names = { 2: "Marcel", 3: "Sun", 4: "Dori" };
  assert.deepEqual(patchLines(bundle.meta.patches.list[1], (id) => names[id]), [
    ["New", "Dori"],
    ["Nerfed", "Marcel"],
    ["Adjusted", "Sun"],
  ]);
});

test("data without patches works", () => {
  assert.deepEqual(heroChanges({ meta: {} }, 1), []);
  assert.equal(openChange({}, 1, "ranked"), null);
  assert.equal(changeNote(null, 1, "pro"), null);
});
