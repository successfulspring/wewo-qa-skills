import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { basisFixture, temp } from "./helpers.mjs";
import {
  buildDelivery,
  validateDelivery,
} from "../skills/wewo-qa-case-designer/scripts/xmind.mjs";
import {
  validateSourceCache,
  validateSourceSections,
} from "../skills/wewo-qa-case-designer/scripts/sources.mjs";

function visualDesign() {
  const d = basisFixture();
  d.sources[0].type = "pdf";
  d.sources[0].excerpts.push(
    {
      anchor: "page:1/image:1",
      kind: "image",
      content: "权限弹窗原型",
    },
    {
      anchor: "page:1/visual",
      kind: "page",
      content: "页面视觉复核",
    },
  );
  d.inventory.push(
    {
      id: "INV-IMG",
      kind: "image",
      source_refs: ["SRC-001#page:1/image:1"],
      content: "权限弹窗：列=节点处理人/创建人/抄送人/默认",
      asset_ref: "a.png",
      review_status: "reviewed",
      disposition: "covered",
      condition_refs: ["COND-LOGIN-CROSS"],
      risk: "high",
    },
    {
      id: "INV-PAGE",
      kind: "image",
      source_refs: ["SRC-001#page:1/visual"],
      content: "页面布局已目视核对",
      review_status: "reviewed",
      disposition: "not-applicable",
      na_reason: "仅页面布局，不形成独立业务条件",
      risk: "normal",
    },
  );
  d.conditions
    .find((c) => c.id === "COND-LOGIN-CROSS")
    .inventory_refs.push("INV-IMG");
  return d;
}
function cacheFixture(t, { asset = true, root = temp(t) } = {}) {
  const cacheDir = path.join(root, "source-cache"),
    assetDir = path.join(cacheDir, "SRC-001.assets"),
    design = visualDesign();
  fs.mkdirSync(assetDir, { recursive: true });
  if (asset) fs.writeFileSync(path.join(assetDir, "a.png"), "png");
  fs.writeFileSync(
    path.join(cacheDir, "SRC-001.json"),
    JSON.stringify({
      source_id: "SRC-001",
      segments: [
        {
          anchor: "page:1/image:1",
          kind: "image",
          asset_paths: ["SRC-001.assets/a.png"],
        },
        { anchor: "page:1/visual", kind: "page" },
      ],
    }),
  );
  return { root, design };
}

test("source cache visual inventory validates", (t) => {
  const { root, design } = cacheFixture(t);
  assert.deepEqual(validateSourceCache(design, root), []);
});

test("delivery preserves a reviewed source cache under a Chinese Windows-style path", async (t) => {
  const parent = temp(t),
    root = path.join(parent, "任务中心V1.1-测试用例"),
    state = path.join(root, ".qa-state"),
    { design } = cacheFixture(t, { root: state });
  fs.writeFileSync(path.join(state, "design.json"), JSON.stringify(design));

  const report = await buildDelivery(root, "final");

  assert.equal(report.outputs.length, 5);
  await validateDelivery(root);
  assert.deepEqual(fs.readdirSync(parent), [path.basename(root)]);
});

test("source cache rejects an unreferenced image segment", (t) => {
  const { root, design } = cacheFixture(t);
  design.inventory = design.inventory.filter((i) => i.id !== "INV-PAGE");
  assert.ok(
    validateSourceCache(design, root).some((e) =>
      e.includes("no inventory item"),
    ),
  );
});

test("source cache rejects an unreviewed image", (t) => {
  const { root, design } = cacheFixture(t);
  design.inventory.find((i) => i.id === "INV-IMG").review_status = "pending";
  assert.ok(
    validateSourceCache(design, root).some((e) => e.includes("not reviewed")),
  );
});

test("source cache rejects a missing extracted asset", (t) => {
  const { root, design } = cacheFixture(t, { asset: false });
  assert.ok(
    validateSourceCache(design, root).some((e) => e.includes("asset is missing")),
  );
});

function sectionDesign(t) {
  const root = temp(t),
    file = path.join(root, "prd.md"),
    d = basisFixture();
  d.schema_version = "3.6";
  fs.writeFileSync(
    file,
    "# PRD\n\n## Scope\n\nText\n\n## Login\n\nText\n\n### Detail\n\nText\n",
  );
  d.sources.push({
    id: "SRC-002",
    title: "PRD",
    type: "text",
    locator: file,
    authority: "authoritative",
    scope: "included",
    read_status: "read",
    excerpts: [
      { anchor: "line:3", content: "## Scope" },
      { anchor: "line:7", content: "## Login" },
    ],
  });
  d.inventory.push(
    {
      id: "INV-SECTION-SCOPE",
      kind: "section",
      source_refs: ["SRC-002#line:3"],
      content: "Scope",
      review_status: "reviewed",
      disposition: "not-applicable",
      na_reason: "背景范围，不形成测试条件",
      risk: "normal",
    },
    {
      id: "INV-SECTION-LOGIN",
      kind: "section",
      source_refs: ["SRC-002#line:7"],
      content: "Login",
      review_status: "reviewed",
      disposition: "not-applicable",
      na_reason: "该章由 SRC-001 的条件覆盖",
      risk: "normal",
    },
  );
  return { root, d };
}

test("schema 3.6 inventories every level-2 document section", (t) => {
  const { root, d } = sectionDesign(t);
  assert.deepEqual(validateSourceSections(d, root), []);
});

test("schema 3.6 rejects an uninventoried document section", (t) => {
  const { root, d } = sectionDesign(t);
  d.inventory = d.inventory.filter((i) => i.id !== "INV-SECTION-LOGIN");
  assert.ok(
    validateSourceSections(d, root).some((e) =>
      e.includes("document section is not inventoried"),
    ),
  );
});

test("source cache rejects a different source revision", (t) => {
  const { root, design } = cacheFixture(t);
  design.sources[0].sha256 = "a".repeat(64);
  const cachePath = path.join(root, "source-cache", "SRC-001.json");
  const cache = JSON.parse(fs.readFileSync(cachePath, "utf8"));
  cache.sha256 = "b".repeat(64);
  fs.writeFileSync(cachePath, JSON.stringify(cache));
  assert.ok(
    validateSourceCache(design, root).some((e) =>
      e.includes("different source"),
    ),
  );
});
