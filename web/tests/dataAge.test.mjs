import test from "node:test";
import assert from "node:assert/strict";
import { dataAge, ratesDay } from "../js/dataAge.js";

const at = (day, hour = 12) => new Date(2026, 11, day, hour); // local time, December 2026

test("dataAge counts calendar days and turns stale at 4", () => {
  assert.deepEqual(dataAge("2026-12-15", at(15)), { days: 0, label: "data from today", stale: false });
  assert.deepEqual(dataAge("2026-12-15", at(16)), { days: 1, label: "data 1 day old", stale: false });
  assert.deepEqual(dataAge("2026-12-15", at(17)), { days: 2, label: "data 2 days old", stale: false });
  assert.deepEqual(dataAge("2026-12-15", at(18)), { days: 3, label: "data 3 days old", stale: false });
  assert.deepEqual(dataAge("2026-12-15", at(19)), { days: 4, label: "data 4 days old", stale: true });
});

test("dataAge uses calendar days, not elapsed hours", () => {
  assert.equal(dataAge("2026-12-15", at(15, 23)).days, 0);
  assert.equal(dataAge("2026-12-15", at(16, 0)).days, 1);
  assert.equal(dataAge("2026-10-20", new Date(2026, 10, 5, 0)).days, 16); // across a clock change
});

test("a snapshot dated ahead of the viewer's day counts as today", () => {
  assert.deepEqual(dataAge("2026-12-16", at(15)), { days: 0, label: "data from today", stale: false });
});

test("ratesDay is the viewer's day of Moonton's update, or the snapshot day without one", () => {
  const ratesUpdatedAt = new Date(2026, 11, 30, 5, 41).toISOString();
  assert.equal(ratesDay({ ratesUpdatedAt, snapshotDate: "2026-12-31" }), "2026-12-30");
  assert.equal(ratesDay({ snapshotDate: "2026-12-31" }), "2026-12-31");
  assert.equal(ratesDay({ ratesUpdatedAt: "soon", snapshotDate: "2026-12-31" }), "2026-12-31");
  assert.equal(ratesDay({}), undefined);
});

test("a missing or malformed date is unknown, not stale", () => {
  for (const value of [undefined, null, "", "soon", "2026-13-45"]) {
    assert.deepEqual(dataAge(value, at(15)), { days: null, label: "data date unknown", stale: false });
  }
});
