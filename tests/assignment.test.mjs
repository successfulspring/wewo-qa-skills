import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  temp,
  externalSet,
  executionSet,
  nativePlan,
  readyProfile,
} from "./helpers.mjs";
import {
  fileHash,
  writeJson,
  writeBytes,
  clone,
} from "../tooling/runtime/core.mjs";
import {
  ExcelJS,
  workbookBytes,
  JSZip,
  readZip,
  parseXml,
} from "../tooling/runtime/office.mjs";
import {
  validateManifestFile,
  validateManifest,
} from "../tooling/runtime/validation.mjs";
import { extractSource } from "../skills/wewo-qa-case-designer/scripts/sources.mjs";
import {
  buildAssignment,
  readAssignment,
  approveProfile,
} from "../skills/wewo-qa-case-executor/scripts/assignment.mjs";
import {
  buildProfile,
  validateInputFiles,
  startDirect,
  recordDirect,
} from "../skills/wewo-qa-case-executor/scripts/execution.mjs";
import { renderReport } from "../skills/wewo-qa-case-executor/scripts/reports.mjs";
import { execute } from "../skills/wewo-qa-case-executor/scripts/native.mjs";
const target = ["web-chrome"];
const excel = async (file) => {
  const b = new ExcelJS.Workbook();
  if (typeof file === "string") await b.xlsx.readFile(file);
  else await b.xlsx.load(file);
  return b;
};
test("XMind and PRD preserve original topics, grouped checks, conflicts and exclusions", async (t) => {
  const root = temp(t),
    { manifest: m, manifestPath: p } = await externalSet(root);
  const zip = new JSZip(),
    mind = path.join(root, "reviewed.xmind"),
    prd = path.join(root, "requirements.md");
  const kids = m.cases.flatMap((c) =>
    c.assertions.map((a) => ({ id: a.id, title: a.expected })),
  );
  kids.push(
    { id: "pending", title: "Which order?" },
    { id: "excluded", title: "Human scope" },
  );
  zip.file(
    "content.json",
    JSON.stringify([
      {
        title: "Original",
        rootTopic: {
          id: "parent",
          title: "Parent",
          children: { attached: kids },
        },
      },
    ]),
  );
  zip.file("resources/sample.txt", "retained");
  writeBytes(mind, await zip.generateAsync({ type: "nodebuffer" }));
  writeBytes(prd, "Original requirement");
  const items = [];
  m.intake.items = items;
  m.intake.workbooks = [];
  m.sources = [];
  for (const [file, id, type, role] of [
    [mind, "SRC-001", "xmind", "cases"],
    [prd, "SRC-002", "text", "reference"],
  ]) {
    const { segments } = await extractSource(
      file,
      id,
      path.join(root, id + ".json"),
      { excelCells: true },
    );
    m.sources.push({
      id,
      title: id,
      type,
      locator: file,
      scope: "included",
      authority: "authoritative",
      read_status: "read",
      sha256: fileHash(file),
      excerpts: segments.map(({ anchor, content }) => ({ anchor, content })),
    });
    m.intake.workbooks.push({
      source_id: id,
      path: path.basename(file),
      role,
      sha256: fileHash(file),
    });
  }
  const refs = m.sources[0].excerpts.map((x) => "SRC-001#" + x.anchor),
    support = "SRC-002#" + m.sources[1].excerpts[0].anchor;
  items.push({
    id: "branch",
    title: "Branch",
    disposition: "context",
    source_refs: refs.slice(0, 2),
    reason: "parent",
  });
  for (const c of m.cases) {
    const points = c.assertions.map((a) => ({
      id: "P-" + a.id,
      assertion_ids: [a.id],
      source_ref: refs.find((r) => r.endsWith(":" + a.id)),
    }));
    c.source_refs = [...points.map((x) => x.source_ref), support];
    items.push({
      id: c.id,
      title: c.title,
      case_id: c.id,
      disposition: "ready",
      source_refs: c.source_refs,
      points,
      suite_membership: c.suite_membership,
      target_ids: c.applicable_targets,
      reason: "Reviewed",
    });
  }
  items.push({
    id: "unresolved",
    title: "Order",
    source_refs: [refs.at(-2), support],
    disposition: "blocked",
    reason: "Conflicting rules",
  });
  items.push({
    id: "handoff",
    title: "Handoff",
    source_refs: [refs.at(-1)],
    disposition: "excluded",
    category: "economic",
    reason: "Excluded",
  });
  writeJson(p, m);
  await validateManifestFile(p);
  const scope = [m, p, "full", target],
    ask = path.join(root, "test-point-clarifications.xlsx"),
    plan = path.join(root, "test-execution-plan.xlsx");
  const out = await buildAssignment(...scope, root);
  assert.equal(out.files.length, 3);
  assert.equal(out.questions, 1);
  assert.equal((await excel(plan)).worksheets.length, 2);
  const b = await excel(ask);
  assert.equal(b.worksheets.length, 1);
  b.worksheets[0].getCell("D4").value = "Ascending";
  writeBytes(ask, await workbookBytes(b));
  assert.equal(
    (await readAssignment(...scope, ask, { questionsOnly: true })).questions[0]
      .answer,
    "Ascending",
  );
  await assert.rejects(buildAssignment(...scope, root), /Preserve/);
  const resultZip = await readZip(
    path.join(root, "test-points.classified.xmind"),
  );
  assert.equal(fileHash(mind), m.intake.workbooks[0].sha256);
  assert.equal(
    await resultZip.file("resources/sample.txt").async("string"),
    "retained",
  );
  const sheets = JSON.parse(
    await resultZip.file("content.json").async("string"),
  );
  assert.deepEqual(
    sheets.map((s) => s.title),
    ["执行分流", "待澄清与说明", "原始脑图"],
  );
  assert.deepEqual(
    sheets[2].rootTopic,
    JSON.parse(await zip.file("content.json").async("string"))[0].rootTopic,
  );
  assert.ok(JSON.stringify(sheets[1]).includes("Conflicting rules"));
  assert.ok(!JSON.stringify(sheets[0]).includes("Conflicting rules"));
  const duplicate = clone(m);
  const derived = path.join(root, "test-points.classified.xmind");
  duplicate.intake.workbooks[0].path = derived;
  duplicate.sources[0].sha256 = fileHash(derived);
  duplicate.intake.workbooks[0].sha256 = fileHash(derived);
  await assert.rejects(validateInputFiles(duplicate, p), /generated routing map/);
  const mapped = await extractSource(
    path.join(root, "test-points.classified.xmind"),
    "SRC-003",
    path.join(root, "reread.json"),
  );
  assert.ok(mapped.segments.some((s) => s.content.includes("Parent")));
  assert.ok(
    mapped.segments.some((s) => s.content.includes(items[1].points[0].id)),
  );
  const choice = await readAssignment(...scope, plan);
  assert.equal(choice.assigned.at(-1).method, "manual");
  const bad = clone(m);
  bad.intake.items[1].points[0].assertion_ids = ["unknown"];
  assert.throws(() => validateManifest(bad), /point links/);
  const other = clone(m);
  other.intake.items[1].source_refs = [support];
  assert.throws(() => validateManifest(other), /PRD/);
  writeBytes(prd, "Changed");
  await assert.rejects(validateManifestFile(p), /changed/);
});
test("plan choices, typed conditions and tester sign-off are separate gates", async (t) => {
  const root = temp(t),
    { manifest: m, manifestPath: p } = await externalSet(root),
    profilePath = path.join(root, "run", "execution-profile.json"),
    scope = [m, p, "full", target];
  const plan = path.join(root, "test-execution-plan.xlsx");
  await buildAssignment(...scope, root);
  const profile = readyProfile(
    await buildProfile(m, p, profilePath, "full", target),
    m,
  );
  writeJson(profilePath, profile);
  await assert.rejects(startDirect(p, profilePath), /confirmation/);
  const b = await excel(plan),
    [s, r] = b.worksheets;
  assert.equal(s.getCell("E5").value, "待选择");
  const old = fileHash(plan);
  s.getCell("E5").value = "人工";
  s.getCell("K5").value = "通过";
  r.getCell("D4").value = "sample";
  writeBytes(plan, await workbookBytes(b));
  const assign = await readAssignment(...scope, plan);
  assert.ok(assign.conditions.every((r) => !r.required));
  assert.equal(assign.assigned[1].manual_result, "passed");
  const args = [m, p, profile, profilePath, plan];
  await assert.rejects(approveProfile(...args, old, "tester"), /changed/);
  await assert.rejects(
    approveProfile(...args, assign.sha256, "tester", [m.cases[1].id]),
    /matching/,
  );
  await approveProfile(...args, assign.sha256, "tester", [m.cases[0].id]);
  writeJson(profilePath, profile);
  const result = await startDirect(p, profilePath);
  for (const c of m.cases.slice(1))
    await assert.rejects(
      recordDirect(result, p, {
        kind: "begin",
        case_id: c.id,
        target_id: target[0],
        tool: "fixture",
      }),
      /confirmation/,
    );
  const raw = JSON.parse(fs.readFileSync(result, "utf8"));
  const report = await excel(
    await renderReport(raw, m, { assignment: assign }),
  );
  assert.equal(report.worksheets.length, 2);
  assert.match(report.worksheets[0].getColumn(4).values.join(" "), /人工回填/);
  s.getCell("C4").value = "Edited";
  writeBytes(plan, await workbookBytes(b));
  await assert.rejects(startDirect(p, profilePath), /changed/);
  await assert.rejects(readAssignment(...scope, plan), /generated data/);
});
test("native runner rejects absent approval before spawning", async (t) => {
  const f = await executionSet(temp(t));
  delete f.profile.approval;
  writeJson(f.profilePath, f.profile);
  const plan = await nativePlan(f);
  await assert.rejects(
    execute(plan, f.manifestPath, f.profilePath),
    /confirmation/,
  );
});
test("confirmed scope still requires readiness before a direct action", async (t) => {
  const f = await executionSet(temp(t));
  const pair = f.profile.case_readiness[0];
  pair.status = "pending";
  writeJson(f.profilePath, f.profile);
  const result = await startDirect(f.manifestPath, f.profilePath);
  await assert.rejects(
    recordDirect(result, f.manifestPath, {
      kind: "begin",
      tool: "fixture",
      case_id: pair.case_id,
      target_id: pair.target_id,
    }),
    /readiness is pending/,
  );
});
test("manual and undecided pairs cannot be included by editing the profile", async (t) => {
  const f = await executionSet(temp(t), { suite: "full", external: true });
  const file = path.resolve(f.base, f.profile.approval.plan_path),
    b = await excel(file);
  b.worksheets[0].getCell("E5").value = "待选择";
  writeBytes(file, await workbookBytes(b));
  f.profile.approval.plan_sha256 = fileHash(file);
  writeJson(f.profilePath, f.profile);
  await assert.rejects(
    startDirect(f.manifestPath, f.profilePath),
    /outside Skills assignments/,
  );
});

test("legacy human map keeps both original sheets, namespace links and attachments", async (t) => {
  const root = temp(t),
    { manifest: m, manifestPath: p } = await externalSet(root);
  const zip = new JSZip(),
    file = path.join(root, "original.xmind");
  zip.file(
    "content.xml",
    `<?xml version="1.0" encoding="UTF-8"?><xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" xmlns:xlink="http://www.w3.org/1999/xlink">
 <sheet id="first"><topic id="p" xlink:href="xap:resources/example"><title>One &amp; only</title><notes><plain>note</plain></notes></topic><title>A</title></sheet>
 <sheet id="second"><topic id="q"><title>Two</title></topic><title>B</title></sheet></xmap-content>`,
  );
  zip.file("resources/example", "example");
  writeBytes(file, await zip.generateAsync({ type: "nodebuffer" }));
  m.intake.workbooks = [
    { source_id: "SRC-001", path: file, sha256: fileHash(file) },
  ];
  m.intake.items = m.intake.items.filter((i) => i.disposition === "ready");
  m.project.output_language = "en";
  await buildAssignment(m, p, "full", target, root);
  const output = await readZip(path.join(root, "test-points.classified.xmind"));
  const xml = await output.file("content.xml").async("string");
  const sheets = parseXml(xml)["xmap-content"].sheet;
  assert.deepEqual(
    sheets.map((s) => s.title),
    ["Execution routing", "Original map 1  A", "Original map 2  B"],
  );
  assert.equal(sheets[1].topic.title, "One & only");
  assert.equal(sheets[1].topic.notes.plain, "note");
  assert.match(xml, /xlink:href="xap:resources\/example"/);
  assert.equal(
    await output.file("resources/example").async("string"),
    "example",
  );
  assert.equal(fileHash(file), m.intake.workbooks[0].sha256);
});

test("Designer plan reuses the published map without a second classified file", async (t) => {
  const root = temp(t),
    { manifest: m, manifestPath: p } = await executionSet(root);
  const result = await buildAssignment(
    m,
    p,
    "full",
    target,
    path.join(root, "revision"),
  );
  assert.deepEqual(
    result.files.map((f) => path.basename(f)),
    ["test-execution-plan.xlsx"],
  );
});
