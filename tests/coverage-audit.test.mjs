import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { coverageFixture, temp } from "./helpers.mjs";
import { ROOT } from "../tooling/runtime/core.mjs";

function runAudit(t, mapping) {
  const root = temp(t),
    design = path.join(root, "design.json"),
    human = path.join(root, "human.json"),
    map = path.join(root, "mapping.csv");
  fs.writeFileSync(design, JSON.stringify(coverageFixture()));
  fs.writeFileSync(
    human,
    JSON.stringify(
      Array.from({ length: 10 }, (_, i) => ({
        id: "H-" + String(i + 1).padStart(3, "0"),
        text: "human leaf " + (i + 1),
      })),
    ),
  );
  fs.writeFileSync(map, mapping);
  return spawnSync(
    process.execPath,
    [
      path.join(ROOT, "tooling/coverage-audit.mjs"),
      "--design",
      design,
      "--human",
      human,
      "--mapping",
      map,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
}

test("coverage audit refuses to report alignment when leaves are unmapped", (t) => {
  const result = runAudit(
    t,
    "human_id,status,design_refs,note\nH-001,matched,,missing evidence\n",
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Unmapped \| 9/);
  assert.match(result.stdout, /Invalid mapping \| 1/);
  assert.match(result.stdout, /Mapping is incomplete/);
  assert.match(result.stdout, /Direct alignment \| n\/a/);
  assert.doesNotMatch(result.stdout, /100\.0%/);
});

test("coverage audit requires a valid design reference for matched rows", (t) => {
  const result = runAudit(
    t,
    [
      "human_id,status,design_refs,note",
      "H-001,matched,TP-LOGIN-SUCCESS,ok",
      ...Array.from(
        { length: 9 },
        (_, i) => "H-" + String(i + 2).padStart(3, "0") + ",missing,,not covered",
      ),
    ].join("\n"),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Direct alignment \| 10\.0%/);
  assert.match(result.stdout, /Inclusive alignment \| 10\.0%/);
});
