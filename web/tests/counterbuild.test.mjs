import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { makeBundle, makeItemBundle, itemDraft, ITEM_HERO } from "./helpers.mjs";
import {
  AFFINITY_MIN,
  COUNTER_TAG,
  LANE_MIN_BUILDS,
  MAX_SWAPS_PER_HERO,
  REACTION_MIN_LIFT,
  REACTION_MIN_N,
  enemyProfile,
  enemyThreats,
  hasItemData,
  placeCandidate,
  reactionFor,
  swapsForCandidate,
  teamSwaps,
} from "../js/counterbuild.js";

const MAGIC_ENEMY = [["Kagura", "mid"], ["Pharsa", "jungle"], ["Estes", "roam"]];

function entryFor(result, name) {
  return Object.values(result.byLane).find((entry) => entry.heroId === ITEM_HERO[name]);
}

test("constants match the spec", () => {
  assert.equal(REACTION_MIN_LIFT, 0.05);
  assert.equal(REACTION_MIN_N, 30);
  assert.equal(AFFINITY_MIN, 0.05);
  assert.equal(LANE_MIN_BUILDS, 10);
  assert.equal(MAX_SWAPS_PER_HERO, 2);
  assert.deepEqual(COUNTER_TAG, { marksman: "antiAttackSpeed", twoMarksmen: "antiCrit", magic: "magicDefense" });
});

test("enemy profile and threats from locked picks", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { enemy: [...MAGIC_ENEMY, "Karrie", ["Balmond", "exp"]] });
  const profile = enemyProfile(bundle, draft);
  assert.deepEqual(
    { physical: profile.physical, magic: profile.magic, mixed: profile.mixed, marksmen: profile.marksmen },
    { physical: 2, magic: 3, mixed: 0, marksmen: 1 }
  );
  assert.deepEqual(profile.sustainHeroIds, [ITEM_HERO.Estes]);
  const threats = enemyThreats(bundle, draft);
  assert.deepEqual(threats.map((t) => t.key), ["marksman", "magic"]);
  assert.deepEqual(threats[0].because, [ITEM_HERO.Karrie]);
});

test("magic threat needs MAGIC_MIN_HEROES enemies and a 0.6 share", () => {
  const bundle = makeItemBundle();
  const two = itemDraft(bundle, { enemy: [["Kagura", "mid"], ["Pharsa", "jungle"]] });
  assert.deepEqual(enemyThreats(bundle, two), []);
  const mixed = itemDraft(bundle, { enemy: [["Kagura", "mid"], ["Esmeralda", "exp"], ["Balmond", "jungle"]] });
  // (1 + 0.5) / 3 = 0.5 < 0.6
  assert.deepEqual(enemyThreats(bundle, mixed), []);
});

test("reactionFor gates on lift and sample size", () => {
  const bundle = makeItemBundle();
  assert.deepEqual(reactionFor(bundle, "marksman", "tank"), { with: 0.56, without: 0.3, nWith: 600 });
  assert.equal(reactionFor(bundle, "marksman", "mage"), null); // lift 0
  assert.equal(reactionFor(bundle, "marksman", "assassin"), null); // no cell
  bundle.counterEvidence.threats.marksman.tank.nWith = REACTION_MIN_N - 1;
  assert.equal(reactionFor(bundle, "marksman", "tank"), null);
  bundle.counterEvidence.threats.marksman.tank = { with: 0.34, without: 0.3, nWith: 600, nWithout: 200 };
  assert.equal(reactionFor(bundle, "marksman", "tank"), null); // lift 0.04
});

test("marksman threat swaps the lowest-affinity unprotected slot", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { ours: ["Tigreal"], enemy: ["Karrie"] });
  const result = teamSwaps(bundle, draft);
  assert.equal(result.available, true);
  const tigreal = entryFor(result, "Tigreal");
  assert.equal(tigreal.buildLane, "roam");
  assert.deepEqual(tigreal.swaps, [
    {
      out: "3203",
      in: "3212",
      threat: "marksman",
      because: [ITEM_HERO.Karrie],
      evidence: { role: "tank", with: 0.56, without: 0.3 },
    },
  ]);
});

test("no swap when the hero's affinity for every counter item is below AFFINITY_MIN", () => {
  const bundle = makeItemBundle();
  // Miya (marksman) never builds magic defence; Ling (assassin) has no evidence at all.
  const draft = itemDraft(bundle, { ours: ["Miya", "Ling"], enemy: MAGIC_ENEMY });
  const result = teamSwaps(bundle, draft);
  assert.deepEqual(entryFor(result, "Miya").swaps.filter((s) => s.threat === "magic"), []);
  assert.deepEqual(entryFor(result, "Ling").swaps, []);
  bundle.heroes[ITEM_HERO.Chou - 1].itemAffinity.items["3212"] = AFFINITY_MIN - 0.01;
  bundle.heroes[ITEM_HERO.Chou - 1].itemAffinity.byLane.exp.items["3212"] = AFFINITY_MIN - 0.01;
  const chou = entryFor(teamSwaps(bundle, itemDraft(bundle, { ours: ["Chou"], enemy: ["Karrie"] })), "Chou");
  assert.deepEqual(chou.swaps, []);
});

test("lane affinity used only with LANE_MIN_BUILDS lane builds", () => {
  const bundle = makeItemBundle((b) => {
    const tigreal = b.heroes[ITEM_HERO.Tigreal - 1];
    tigreal.itemAffinity.byLane.roam.items["3212"] = 0.0; // lane says never
  });
  const draft = itemDraft(bundle, { ours: ["Tigreal"], enemy: ["Karrie"] });
  assert.deepEqual(entryFor(teamSwaps(bundle, draft), "Tigreal").swaps, []);
  bundle.heroes[ITEM_HERO.Tigreal - 1].itemAffinity.byLane.roam.builds = LANE_MIN_BUILDS - 1;
  assert.equal(entryFor(teamSwaps(bundle, draft), "Tigreal").swaps[0].in, "3212"); // all-lane figure
});

test("already in build is a note and protects the item", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { ours: ["Tigreal"], enemy: MAGIC_ENEMY });
  const tigreal = entryFor(teamSwaps(bundle, draft), "Tigreal");
  assert.deepEqual(tigreal.notes, [{ kind: "alreadyInBuild", threat: "magic", itemId: "3206" }]);
  assert.ok(tigreal.swaps.every((swap) => swap.out !== "3206" && swap.out !== "3205"));
});

test("core item 1 is never swapped", () => {
  const bundle = makeItemBundle((b) => {
    b.heroes[ITEM_HERO.Tigreal - 1].itemAffinity.items["3206"] = 0.06;
    b.heroes[ITEM_HERO.Tigreal - 1].itemAffinity.byLane.roam.items["3206"] = 0.06;
    b.builds[String(ITEM_HERO.Tigreal)].roam.items[0] = { id: 3001, name: "Malefic Roar", icon: "" };
  });
  const draft = itemDraft(bundle, { ours: ["Tigreal"], enemy: ["Karrie", "Claude"] });
  const tigreal = entryFor(teamSwaps(bundle, draft), "Tigreal");
  assert.ok(tigreal.swaps.length > 0);
  assert.ok(tigreal.swaps.every((swap) => swap.out !== "3001"));
});

test("at most two swaps, distinct items and slots", () => {
  const bundle = makeItemBundle((b) => {
    // Plain core so every threat competes for slots 2 and 3.
    b.builds[String(ITEM_HERO.Tigreal)].roam.items = [3001, 3008, 3009].map((id) => ({ id, name: String(id), icon: "" }));
  });
  const draft = itemDraft(bundle, {
    ours: ["Tigreal"],
    enemy: [["Karrie", "gold"], ["Claude", "exp"], ["Kagura", "mid"], ["Pharsa", "jungle"], ["Estes", "roam"]],
  });
  const tigreal = entryFor(teamSwaps(bundle, draft), "Tigreal");
  assert.ok(tigreal.swaps.length <= MAX_SWAPS_PER_HERO);
  assert.equal(tigreal.swaps.length, 2);
  assert.equal(new Set(tigreal.swaps.map((s) => s.in)).size, tigreal.swaps.length);
  assert.equal(new Set(tigreal.swaps.map((s) => s.out)).size, tigreal.swaps.length);
  assert.ok(tigreal.swaps.every((s) => s.out !== "3001"));
  // Spec 6.2 severity order: the marksman carry (stronger, larger evidence) before two marksmen.
  assert.deepEqual(tigreal.swaps.map((s) => s.threat), ["sustain", "marksman"]);
  // Dominance Ice (taken for anti-heal) also counters magic, so magic reads as already in the build.
  assert.deepEqual(tigreal.notes, [
    { kind: "noSlot", threat: "twoMarksmen" },
    { kind: "alreadyInBuild", threat: "magic", itemId: "3206" },
  ]);
});

test("anti-heal: notNeeded, covered, assigned, none", () => {
  const bundle = makeItemBundle();
  const noSustain = teamSwaps(bundle, itemDraft(bundle, { ours: ["Eudora"], enemy: ["Karrie"] }));
  assert.deepEqual(noSustain.antiHeal, { status: "notNeeded" });

  const covered = teamSwaps(bundle, itemDraft(bundle, { ours: ["Tigreal", "Eudora"], enemy: ["Estes"] }));
  assert.deepEqual(covered.antiHeal, { status: "covered", heroId: ITEM_HERO.Tigreal, itemId: "3206" });
  assert.ok(entryFor(covered, "Eudora").swaps.every((s) => s.threat !== "sustain"));

  // Eudora (0.4 Glowing Wand) beats Miya (0.3 Sea Halberd) and Chou (0.2).
  const assigned = teamSwaps(bundle, itemDraft(bundle, { ours: ["Eudora", "Miya", "Chou"], enemy: ["Estes"] }));
  assert.deepEqual(assigned.antiHeal, { status: "assigned", heroId: ITEM_HERO.Eudora, itemId: "3105" });
  assert.deepEqual(entryFor(assigned, "Eudora").swaps, [
    { out: "3111", in: "3105", threat: "sustain", because: [ITEM_HERO.Estes], evidence: { teamShare: 0.98 } },
  ]);
  assert.equal(
    Object.values(assigned.byLane).flatMap((e) => e.swaps).filter((s) => s.threat === "sustain").length,
    1
  );

  const none = teamSwaps(bundle, itemDraft(bundle, { ours: ["Ling"], enemy: ["Esmeralda"] }));
  assert.deepEqual(none.antiHeal, { status: "none" });
});

test("anti-heal ties prefer mage, then tank, then fighter, then lane order", () => {
  const bundle = makeItemBundle((b) => {
    for (const name of ["Eudora", "Miya", "Chou"]) {
      const aff = b.heroes[ITEM_HERO[name] - 1].itemAffinity;
      for (const id of ["3105", "3013"]) {
        if (id in aff.items) {
          aff.items[id] = 0.3;
          for (const lane of Object.values(aff.byLane)) lane.items[id] = 0.3;
        }
      }
    }
  });
  const result = teamSwaps(bundle, itemDraft(bundle, { ours: ["Miya", "Chou", "Eudora"], enemy: ["Estes"] }));
  assert.equal(result.antiHeal.heroId, ITEM_HERO.Eudora);
  const noMage = teamSwaps(bundle, itemDraft(bundle, { ours: ["Miya", "Chou"], enemy: ["Estes"] }));
  assert.equal(noMage.antiHeal.heroId, ITEM_HERO.Chou); // fighter before marksman
});

test("enemy flex heroes count once", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { enemy: ["Karrie"], flex: ["Karrie", "Claude"] });
  const profile = enemyProfile(bundle, draft);
  assert.equal(profile.marksmen, 2);
  assert.equal(profile.heroIds.length, 2);
  const flexOnly = itemDraft(bundle, { ours: ["Tigreal"], flex: ["Karrie"] });
  assert.equal(entryFor(teamSwaps(bundle, flexOnly), "Tigreal").swaps[0].in, "3212");
});

test("old bundle hides advice", () => {
  const bundle = makeBundle();
  assert.equal(hasItemData(bundle), false);
  const draft = { ourPicks: { roam: 1 }, enemyPicks: { gold: 2 }, enemyFlex: [] };
  const result = teamSwaps(bundle, draft);
  assert.equal(result.available, false);
  assert.deepEqual(result.byLane, {});
  assert.equal(swapsForCandidate(bundle, draft, 1, "roam"), null);

  const partial = makeItemBundle((b) => delete b.heroes[ITEM_HERO.Tigreal - 1].itemAffinity);
  const entry = entryFor(teamSwaps(partial, itemDraft(partial, { ours: ["Tigreal"], enemy: ["Karrie"] })), "Tigreal");
  assert.deepEqual(entry.swaps, []);
});

test("short or missing build gives no swaps; off-lane picks use the usual lane's build", () => {
  const bundle = makeItemBundle((b) => {
    b.builds[String(ITEM_HERO.Tigreal)].roam.items.length = 2;
    delete b.builds[String(ITEM_HERO.Chou)];
  });
  const draft = itemDraft(bundle, { ours: ["Tigreal", "Chou"], enemy: ["Karrie"] });
  const result = teamSwaps(bundle, draft);
  assert.deepEqual(entryFor(result, "Tigreal").swaps, []);
  assert.deepEqual(entryFor(result, "Chou").swaps, []);

  const fresh = makeItemBundle();
  const offLane = itemDraft(fresh, { ours: [["Tigreal", "mid"]], enemy: ["Karrie"] });
  const tigreal = entryFor(teamSwaps(fresh, offLane), "Tigreal");
  assert.equal(tigreal.buildLane, "roam");
  assert.equal(tigreal.swaps[0].in, "3212");
});

test("swapsForCandidate places a recommended hero in the lane", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { ours: ["Eudora"], enemy: ["Karrie"] });
  const entry = swapsForCandidate(bundle, draft, ITEM_HERO.Tigreal, "roam");
  assert.equal(entry.heroId, ITEM_HERO.Tigreal);
  assert.equal(entry.swaps[0].in, "3212");
  assert.equal(draft.ourPicks.roam, null); // input draft untouched
});

test("full board runs under 5 ms", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, {
    ours: ["Tigreal", "Eudora", "Miya", "Chou", "Ling"],
    enemy: [["Karrie", "gold"], ["Claude", "exp"], ["Kagura", "mid"], ["Pharsa", "jungle"], ["Estes", "roam"]],
  });
  const times = [];
  for (let i = 0; i < 50; i += 1) {
    const start = performance.now();
    teamSwaps(bundle, draft);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  assert.ok(times[25] < 5, `median ${times[25]} ms`);
});

test("placeCandidate moves the hero into the lane without touching the input draft", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { ours: [["Tigreal", "jungle"]], enemy: ["Karrie"] });
  const placed = placeCandidate(bundle, draft, ITEM_HERO.Tigreal, "roam");
  assert.equal(placed.lane, "roam");
  assert.equal(placed.draft.ourPicks.roam, ITEM_HERO.Tigreal);
  assert.equal(placed.draft.ourPicks.jungle, null);
  assert.equal(draft.ourPicks.jungle, ITEM_HERO.Tigreal);
  assert.equal(placeCandidate(bundle, draft, ITEM_HERO.Tigreal, null).lane, "roam"); // usual lane
  assert.equal(placeCandidate(bundle, draft, 999, "roam"), null);
});

test("a hero with no item data or no usable build is marked advice false, not \"nothing needed\"", () => {
  const plain = makeItemBundle();
  const draftFor = (bundle) => itemDraft(bundle, { ours: ["Tigreal"], enemy: ["Karrie"] });
  assert.equal(entryFor(teamSwaps(plain, draftFor(plain)), "Tigreal").advice, true);
  const cases = [
    makeItemBundle((b) => delete b.heroes[ITEM_HERO.Tigreal - 1].itemAffinity),
    makeItemBundle((b) => (b.heroes[ITEM_HERO.Tigreal - 1].itemAffinity = { builds: 0, items: {}, byLane: {} })),
    makeItemBundle((b) => (b.builds[String(ITEM_HERO.Tigreal)].roam.items.length = 2)),
  ];
  for (const bundle of cases) {
    const entry = entryFor(teamSwaps(bundle, draftFor(bundle)), "Tigreal");
    assert.equal(entry.advice, false);
    assert.deepEqual(entry.swaps, []);
    assert.deepEqual(entry.notes, []);
  }
});

test("only one core item is protected per threat, so a redundant counter can be swapped", () => {
  const bundle = makeItemBundle((b) => {
    // Dominance Ice and Athena's Shield both counter magic; one is enough.
    b.builds[String(ITEM_HERO.Tigreal)].roam.items = [3203, 3206, 3205].map((id) => ({ id, name: String(id), icon: "" }));
  });
  const draft = itemDraft(bundle, {
    ours: ["Tigreal"],
    enemy: [["Kagura", "mid"], ["Pharsa", "jungle"], ["Karrie", "gold"]],
  });
  const tigreal = entryFor(teamSwaps(bundle, draft), "Tigreal");
  assert.deepEqual(tigreal.swaps.map((s) => [s.out, s.in, s.threat]), [["3205", "3212", "marksman"]]);
  assert.deepEqual(tigreal.notes, [{ kind: "alreadyInBuild", threat: "magic", itemId: "3206" }]);
});

test("only heroes whose primary role is marksman count as enemy marksmen", () => {
  const bundle = makeItemBundle((b) => (b.heroes[ITEM_HERO.Balmond - 1].roles = ["fighter", "marksman"]));
  const draft = itemDraft(bundle, { ours: ["Tigreal"], enemy: [["Balmond", "exp"], ["Kagura", "mid"]] });
  assert.equal(enemyProfile(bundle, draft).marksmen, 0);
  assert.deepEqual(enemyThreats(bundle, draft), []);
});

test("real exported bundle: full board under 5 ms, and swaps only use known items", (t) => {
  const bundlePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "draft-data.json");
  if (!fs.existsSync(bundlePath)) {
    t.skip("exported bundle not present");
    return;
  }
  const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  const id = (name) => bundle.heroes.find((hero) => hero.name === name).id;
  const draft = {
    ourPicks: { roam: id("Tigreal"), jungle: id("Ling"), mid: id("Eudora"), gold: id("Miya"), exp: id("Chou") },
    enemyPicks: { roam: id("Estes"), jungle: id("Balmond"), mid: id("Kagura"), gold: id("Karrie"), exp: id("Esmeralda") },
    enemyFlex: [],
  };
  const times = [];
  for (let i = 0; i < 50; i += 1) {
    const start = performance.now();
    teamSwaps(bundle, draft);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  assert.ok(times[25] < 5, `median ${times[25]} ms`);

  // Which swaps appear depends on the week's builds; the rules are covered on fixtures above.
  for (const entry of Object.values(teamSwaps(bundle, draft).byLane)) {
    assert.ok(entry.swaps.length <= 2);
    for (const swap of entry.swaps) {
      assert.ok(bundle.items[swap.in], `unknown item in: ${swap.in}`);
      assert.ok(bundle.items[swap.out], `unknown item out: ${swap.out}`);
    }
  }
});
