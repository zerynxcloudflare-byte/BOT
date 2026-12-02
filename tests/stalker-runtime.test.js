import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const index = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
const legacy = await readFile(new URL("../src/legacy-bot.js", import.meta.url), "utf8");
const archived = await readFile(new URL("../isolated/stalker.js", import.meta.url), "utf8");
const engagement = await readFile(new URL("../src/features/engagement.js", import.meta.url), "utf8");

test("STALKER is isolated and is not imported or dispatched by the Worker", () => {
  assert.doesNotMatch(index, /features\/stalker\.js|handleStalkerUpdate|stalker_dispatch|zerynx_stalker_reports/);
  assert.doesNotMatch(legacy, /menu:stalker|ZERYNX STALKER/);
  assert.doesNotMatch(engagement, /stalker:\s*["\x27]ZERYNX STALKER/);
  assert.match(engagement, /key===["\x27]stalker["\x27]\) return false/);
  assert.match(engagement, /filter\(x=>x\.feature_key!==["\x27]stalker["\x27]\)/);
  assert.match(archived, /handleStalkerUpdate/);
});

test("Google Dorking and OSINT are not present in the active Worker entry points", () => {
  assert.doesNotMatch(index + legacy, /Google Dorking|google dork|\bdork\b|OSINT/i);
});
