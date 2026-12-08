import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../tooling/runtime/core.mjs";

const allowed = new Set([
  "skills/testing-scope.md",
  "skills/wewo-qa-case-designer/references/project-profiles.md",
]);
const terms = [
  /工单/u,
  /任务中心/u,
  /TaskList/iu,
  /Task List/iu,
  /Add Task/iu,
  /暂不处理/u,
  /自动挂起/u,
  /产品组/u,
  /工单号/u,
  /待选区/u,
  /Rivers Promo/iu,
  /玖礼/u,
  /卖家管理平台/u,
  /财务管理平台/u,
];
function skillFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) skillFiles(full, out);
    else if (/\.(md|mjs|json)$/u.test(entry.name)) out.push(full);
  }
  return out;
}

test("generic skill rules do not encode a single requirement's business terms", () => {
  const violations = [];
  for (const file of skillFiles(path.join(ROOT, "skills"))) {
    const relative = path.relative(ROOT, file).replaceAll("\\", "/");
    if (allowed.has(relative)) continue;
    fs.readFileSync(file, "utf8")
      .split(/\r?\n/u)
      .forEach((line, index) => {
        for (const term of terms)
          if (term.test(line))
            violations.push(relative + ":" + (index + 1) + ": " + line.trim());
      });
  }
  assert.deepEqual(violations, []);
});
