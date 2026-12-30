/** Gives a profile a new random PIN: node server/resetPin.mjs "Name" */
import { randomInt } from "node:crypto";

import { createProfiles } from "./profiles.mjs";

const name = process.argv[2];
if (!name) {
  console.error('Usage: node server/resetPin.mjs "Name"');
  process.exit(1);
}
const pin = String(randomInt(0, 1e8)).padStart(8, "0");
try {
  await createProfiles({ dataDir: process.env.DATA_DIR || "/data" }).resetPin(name, pin);
  console.log(`New PIN for ${name}: ${pin}\nEvery device must sign in again. Change the PIN in My results.`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
