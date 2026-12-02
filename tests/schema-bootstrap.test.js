import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Worker bundles all numbered D1 migrations for first-request bootstrap", () => {
  const source = readFileSync(new URL("../src/platform/schema-bootstrap.js", import.meta.url), "utf8");
  for (let version = 1; version <= 11; version++) {
    assert.match(source, new RegExp("import\\(\\\"\\.\\./\\.\\./migrations/" + String(version).padStart(4, "0")));
  }
  assert.match(source, /zerynx_schema_bootstrap/);
  assert.match(source, /FINAL_STALKER_SCHEMA/);
  assert.match(source, /FINAL_DELIVERY_SCHEMA/);
});
