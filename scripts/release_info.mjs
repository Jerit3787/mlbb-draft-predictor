/** Writes web/version.json for the commit being built, and prints the same JSON for the image label. */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SERVER_VERSION } from "../server/updater.mjs";

const MAX_CHANGES = 40;
const log = execFileSync("git", ["log", `-${MAX_CHANGES}`, "--no-merges", "--format=%H%x09%cI%x09%s"], {
  encoding: "utf8",
});
const changes = log
  .trim()
  .split("\n")
  .map((line) => line.split("\t"))
  .map(([commit, date, ...subject]) => ({ commit, date, subject: subject.join(" ") }));
const [commit, committedAt] = execFileSync("git", ["log", "-1", "--format=%H%x09%cI"], { encoding: "utf8" })
  .trim()
  .split("\t");

const json = JSON.stringify({ commit, committedAt, server: SERVER_VERSION, changes });
writeFileSync(fileURLToPath(new URL("../web/version.json", import.meta.url)), json);
console.log(json);
