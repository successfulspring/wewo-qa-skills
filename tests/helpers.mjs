// Synthetic fixtures exercise artifact/protocol behavior, never product acceptance.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {
  ROOT,
  clone,
  loadJson,
  writeJson,
  writeBytes,
  fileHash,
  pyJson,
  operation,
} from "../tooling/runtime/core.mjs";
import { ExcelJS, workbookBytes } from "../tooling/runtime/office.mjs";
import { renderCaseWorkbooks } from "../skills/wewo-qa-case-designer/scripts/workbooks.mjs";
import { extractSource } from "../skills/wewo-qa-case-designer/scripts/sources.mjs";
import {
  buildProfile,
  selectedPairs,
} from "../skills/wewo-qa-case-executor/scripts/execution.mjs";
export const fixture = () =>
  loadJson(path.join(ROOT, "tests/fixtures/design.json"));
export function businessFixture() {
  const d = fixture();
  d.schema_version = "3.1";
  d.runtime_requirements = [];
  for (const c of d.cases) {
    c.automation = [];
    c.runtime_requirement_refs = [];
    for (const a of c.assertions) {
      delete a.check;
      delete a.runtime_requirement_refs;
      a.required_evidence = [];
    }
  }
  return d;
}
export function preparationChanges(prepared) {
  return [
    ...prepared.runtime_requirements.map((value) => ({
      op: "add",
      collection: "runtime_requirements",
      value,
    })),
    ...prepared.cases.flatMap((c) => [
      {
        op: "update",
        collection: "cases",
        id: c.id,
        value: {
          automation: c.automation,
          runtime_requirement_refs: c.runtime_requirement_refs,
        },
      },
      ...c.assertions.map((a) => ({
        op: "update",
        collection: "assertions",
        case_id: c.id,
        id: a.id,
        value: { check: a.check, required_evidence: a.required_evidence },
      })),
    ]),
  ];
}
export function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wewo-node-test-"));
  t?.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
export async function artifactSet(
  root,
  { language = "zh-CN", draft = false } = {},
) {
  const manifest = fixture();
  manifest.project.output_language = language;
  for (const c of manifest.cases) {
    for (const a of c.assertions) a.required_evidence = ["tool-output"];
    for (const a of c.automation)
      if (a.feasibility !== "manual") a.required_evidence = ["tool-output"];
  }
  if (draft) {
    manifest.stage = "draft";
    manifest.review = { status: "pending" };
  }
  const manifestPath = path.join(root, "design.json");
  writeJson(manifestPath, manifest);
  await renderCaseWorkbooks(manifestPath, { draft });
  return { root, manifest, manifestPath };
}
export function readyProfile(profile, m) {
  for (const b of profile.bindings) {
    const req = m.runtime_requirements.find((r) => r.id === b.requirement_id);
    Object.assign(b, {
      status: "resolved",
      source: req.sensitive ? "authenticated-session" : "user-input",
      ...(req.sensitive
        ? { session_ref: "synthetic-session" }
        : { value: "synthetic-value" }),
    });
  }
  for (const e of profile.environments)
    Object.assign(e, {
      name: "Synthetic QA",
      kind: "test",
      entry: "synthetic://fixture",
      build: "fixture-v1",
      verified: true,
      evidence: "Synthetic fixture identity; no product acceptance.",
    });
  for (const r of profile.case_readiness) {
    if (r.status !== "manual") r.status = "ready";
    for (const c of r.checks)
      Object.assign(c, {
        status: "verified",
        detail: "Synthetic verified " + c.area,
      });
  }
  return profile;
}
export async function executionSet(
  root,
  { suite = "smoke", external = false } = {},
) {
  const f = external ? await externalSet(root) : await artifactSet(root),
    base = path.join(root, "runs/synthetic-run"),
    profilePath = path.join(base, "execution-profile.json"),
    profile = readyProfile(
      await buildProfile(f.manifest, f.manifestPath, profilePath, suite, [
        "web-chrome",
      ]),
      f.manifest,
    );
  writeJson(profilePath, profile);
  return { ...f, base, profilePath, profile };
}
export function directResult(f, { id = "direct-01", wrong = false } = {}) {
  const { manifest: m, manifestPath, profile: p, profilePath, base } = f,
    run = {
      run_id: path.basename(base),
      invocation_id: id,
      execution_mode: "direct",
      execution_status: "completed",
      manifest_path: p.manifest_path,
      manifest_sha256: fileHash(manifestPath),
      case_workbook_sha256: p.case_workbook_sha256,
      execution_profile_path: path.basename(profilePath),
      execution_profile_sha256: fileHash(profilePath),
      suite: p.suite,
      targets: p.targets,
      environments: clone(p.environments),
      environment: {
        name: p.environments[0].name,
        kind: p.environments[0].kind,
        build: p.environments[0].build,
      },
      started_at: "2026-09-04T10:00:00+08:00",
      finished_at: "2026-09-04T10:01:00+08:00",
    },
    data = { schema_version: "1.4", run, results: [] };
  for (const [c, target, auto] of selectedPairs(m, p.suite, p.targets)) {
    const r = {
      case_id: c.id,
      target_id: target,
      status: "passed",
      attempts: 1,
      tool: "synthetic-browser",
      observed: "Synthetic original UI observations preserved",
      assertions: [],
      evidence: [],
    };
    if (auto.feasibility === "manual") {
      Object.assign(r, {
        status: "not-run",
        attempts: 0,
        blocker: "manual-only",
      });
      data.results.push(r);
      continue;
    }
    const evidence = (name, second, raw) => {
      const eid = c.id + "-" + name,
        relative = `evidence/${id}-${eid}.json`,
        captured_at = `2026-09-04T10:00:${String(second).padStart(2, "0")}+08:00`,
        record = {
          format: "wewo-qa-ui-observation/1",
          run_id: run.run_id,
          case_id: c.id,
          target_id: target,
          attempt: 1,
          tool: r.tool,
          subject: "synthetic-account",
          location: name,
          captured_at,
          raw,
        };
      writeJson(path.join(base, relative), record);
      r.evidence.push({
        id: eid,
        type: "tool-output",
        path: relative,
        description: "Synthetic original tool output",
        sha256: fileHash(path.join(base, relative)),
      });
      return { eid, captured_at };
    };
    r.direct_execution = {
      route: auto.candidate_route,
      tools: [r.tool],
      steps: [],
    };
    r.lifecycle = [];
    for (const [phase, second] of [
      ["environment", 0],
      ["preparation", 5],
      ["cleanup", 55],
    ]) {
      const { eid, captured_at } = evidence(phase, second, {
        phase,
        status: "passed",
      });
      r.lifecycle.push({
        phase,
        status: "passed",
        captured_at,
        detail: "Synthetic " + phase,
        evidence_refs: [eid],
        ...(phase === "environment"
          ? { entry: p.environments[0].entry, build: p.environments[0].build }
          : {}),
      });
    }
    c.steps.forEach((s, i) =>
      r.direct_execution.steps.push({
        step: i + 1,
        evidence_refs: [
          evidence("step-" + (i + 1), 10 + i, { action: s.action }).eid,
        ],
      }),
    );
    for (const [i, a] of c.assertions
      .filter((a) => a.target_ids.includes(target))
      .entries()) {
      const value =
          wrong && i === 0 ? "wrong synthetic value" : a.check.expected_value,
        { eid } = evidence(a.id, 30, { value });
      r.assertions.push({
        assertion_id: a.id,
        description: a.description,
        expected: a.expected,
        actual:
          typeof value === "string" ? value : pyJson(value, { sort: true }),
        status: wrong && i === 0 ? "failed" : "passed",
        observations: [
          {
            attempt: 1,
            phase: "after",
            evidence_id: eid,
            pointer: "/raw/value",
          },
        ],
        evidence_refs: [eid],
      });
    }
    if (wrong) {
      r.status = "failed";
      r.failure_reason = "Synthetic preserved mismatch";
    }
    data.results.push(r);
  }
  const output = path.join(base, "execution-results." + id + ".json");
  writeJson(output, data);
  return { data, output };
}
export async function nativePlan(f) {
  const workspace = path.join(f.root, "automation");
  fs.mkdirSync(workspace, { recursive: true });
  const c = f.manifest.cases[0],
    runner = path.join(workspace, "runner.mjs"),
    data = path.join(workspace, "inputs.json");
  writeJson(data, {
    case_id: c.id,
    target_id: "web-chrome",
    test_id: "Synthetic::acceptance",
    assertions: c.assertions.map((a) => ({
      id: a.id,
      value: a.check.expected_value,
    })),
  });
  writeBytes(
    runner,
    `import fs from 'node:fs';
const input=JSON.parse(fs.readFileSync(new URL('./inputs.json',import.meta.url),'utf8'));
const mode=process.argv[2]??'correct',profile=JSON.parse(fs.readFileSync(process.env.WEWO_QA_PROFILE_FILE,'utf8')),env=profile.environments[0],rows=[];
const identity={run_id:process.env.WEWO_QA_RUN_ID,case_id:input.case_id,target_id:input.target_id,test_id:input.test_id,attempt:1};
const life=(phase)=>rows.push({...identity,event:'lifecycle',phase,status:mode==='cleanup'&&phase==='cleanup'?'failed':'passed',detail:'Synthetic fixture only',captured_at:new Date().toISOString(),...phase==='environment'?{entry:env.entry,build:mode==='build'?'wrong':env.build}:{}});
life('environment');life('preparation');
for(const [i,a]of input.assertions.entries()){if(mode==='missing'&&i===0)continue;rows.push({...identity,assertion_id:a.id,phase:'after',subject:'synthetic-order',location:'synthetic-value',value:mode==='wrong'&&i===0?'wrong value':a.value,captured_at:new Date().toISOString()});}
life('cleanup');fs.writeFileSync(process.env.WEWO_QA_OBSERVATIONS_FILE,rows.map(r=>JSON.stringify(r)).join('\\n')+'\\n');
fs.writeFileSync(process.env.WEWO_QA_REPORT_FILE,mode==='zero'?'<testsuites/>':'<testsuite><testcase classname="Synthetic" name="acceptance">'+(mode==='skipped'?'<skipped/>':'')+'</testcase>'+(mode==='extra'?'<testcase classname="Other" name="outside"/>':'')+'</testsuite>');
console.log('Synthetic runner executed');
`,
  );
  const plan = {
    schema_version: "2",
    support_files: [{ path: "inputs.json", sha256: fileHash(data) }],
    workspace,
    runner: "synthetic-node-runner",
    argv: [process.execPath, runner, "correct"],
    manifest_sha256: fileHash(f.manifestPath),
    profile_sha256: fileHash(f.profilePath),
    report_format: "junit",
    bindings: [
      {
        case_id: c.id,
        target_id: "web-chrome",
        asset: "runner.mjs",
        asset_sha256: fileHash(runner),
        test_id: "Synthetic::acceptance",
        route: c.automation[0].candidate_route,
        review: "Synthetic protocol fixture; not product acceptance.",
        assertion_ids: c.assertions.map((a) => a.id),
      },
    ],
  };
  return plan;
}
export async function externalSet(root) {
  const original = fixture(),
    m = Object.fromEntries(
      [
        "generated_at",
        "project",
        "sources",
        "decisions",
        "runtime_requirements",
        "cases",
        "review",
      ].map((k) => [k, clone(original[k])]),
    );
  m.schema_version = "execution-cases/1";
  m.decisions = [];
  const book = new ExcelJS.Workbook(),
    sheet = book.addWorksheet("功能用例");
  sheet.addRow([
    "原始编号",
    "用例名称",
    "前置条件",
    "测试数据",
    "操作步骤",
    "预期结果",
    "用例集合",
  ]);
  const items = [
    {
      id: "header",
      title: "Headers",
      source_refs: [..."ABCDEFG"].map(
        (c) => "SRC-001#sheet:功能用例/cell:" + c + "1",
      ),
      disposition: "context",
      reason: "Column headers",
    },
  ];
  m.cases.forEach((c, i) => {
    c.test_point_refs = [];
    c.assertions.forEach((a) => {
      a.test_point_refs = [];
      a.required_evidence = ["tool-output"];
    });
    c.automation.forEach((a) => (a.required_evidence = ["tool-output"]));
    const row = i + 2,
      refs = [..."ABCDEFG"].map(
        (col) => "SRC-001#sheet:功能用例/cell:" + col + row,
      );
    c.source_refs = refs;
    sheet.addRow([
      "人工-" + (i + 1),
      c.title,
      c.preconditions.join("\n"),
      c.test_data.join("\n"),
      c.steps.map((s) => s.action).join("\n"),
      c.assertions.map((a) => a.expected).join("\n"),
      c.suite_membership.join(","),
    ]);
    items.push({
      id: "human-" + i,
      original_id: "人工-" + (i + 1),
      title: c.title,
      source_refs: refs,
      disposition: "ready",
      reason: "Synthetic mapping",
      case_id: c.id,
      suite_membership: clone(c.suite_membership),
      target_ids: clone(c.applicable_targets),
    });
  });
  sheet.getCell("A1").note = "Synthetic comment";
  const hidden = book.addWorksheet("说明", { state: "hidden" });
  hidden.getCell("A1").value = "Synthetic hidden context";
  hidden.mergeCells("A1:B1");
  const source = path.join(root, "人工功能用例.xlsx");
  writeBytes(source, await workbookBytes(book));
  const extraction = await extractSource(
      source,
      "SRC-001",
      path.join(root, "source.json"),
      { excelCells: true },
    ),
    known = items.flatMap((i) => i.source_refs);
  for (const [i, s] of extraction.segments.entries()) {
    const ref = "SRC-001#" + s.anchor;
    if (!known.includes(ref))
      items.push({
        id: "context-" + i,
        title: s.anchor,
        source_refs: [ref],
        disposition: "context",
        reason: "Synthetic note/layout inspected",
      });
  }
  m.sources = [
    {
      id: "SRC-001",
      title: "人工功能用例",
      type: "spreadsheet",
      locator: source,
      sha256: fileHash(source),
      authority: "authoritative",
      scope: "included",
      read_status: "read",
      excerpts: extraction.segments.map((s) => ({
        anchor: s.anchor,
        content: s.content,
      })),
    },
  ];
  m.intake = {
    coverage: "provided-cases-only",
    workbooks: [
      {
        source_id: "SRC-001",
        path: path.basename(source),
        sha256: fileHash(source),
      },
    ],
    items,
  };
  const manifestPath = path.join(root, "execution-cases.json");
  writeJson(manifestPath, m);
  return { root, manifest: m, manifestPath, source };
}
export function pdfFixture({ image = false } = {}) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  if (image)
    objects[2] = objects[2].replace(
      "/Resources <<",
      "/Resources << /XObject << /Im0 6 0 R >>",
    );
  const content =
    "BT /F1 12 Tf 20 100 Td (Synthetic PDF text) Tj ET" +
    (image ? "\nq 2 0 0 1 100 50 cm /Im0 Do Q" : "");
  objects.push(
    "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream",
  );
  if (image)
    objects.push(
      "<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 13 >>\nstream\nff000000ff00>\nendstream",
    );
  let text = "%PDF-1.4\n",
    offsets = [0];
  objects.forEach((s, i) => {
    offsets.push(Buffer.byteLength(text));
    text += i + 1 + " 0 obj\n" + s + "\nendobj\n";
  });
  const offset = Buffer.byteLength(text);
  text +=
    "xref\n0 " +
    (objects.length + 1) +
    "\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    "trailer\n<< /Size " +
    (objects.length + 1) +
    " /Root 1 0 R >>\nstartxref\n" +
    offset +
    "\n%%EOF\n";
  return Buffer.from(text);
}
export async function packageAcceptance({ folder, run, node }) {
  const designer = path.join(folder, "交付物"),
    designPath = path.join(designer, ".qa-state/design.json"),
    originalDesign = loadJson(designPath),
    changesPath = path.join(designer, ".qa-state/changes.json");
  writeJson(changesPath, {
    op: "update",
    collection: "cases",
    id: originalDesign.cases[0].id,
    value: { title: "Synthetic installed incremental update" },
  });
  run("inspect-design", designPath, "--case", originalDesign.cases[0].id);
  run(
    "apply-design",
    designPath,
    "--changes",
    changesPath,
    "--base-sha256",
    fileHash(designPath),
    "--review-notes",
    "Synthetic installed update review; only a title changed",
  );
  const updatedDesign = loadJson(designPath),
    expectedCases = clone(originalDesign.cases);
  expectedCases[0].title = "Synthetic installed incremental update";
  assert.deepEqual(updatedDesign.cases, expectedCases);
  run("build-deliverables", designer, "--stage", "final");
  run("validate-deliverables", designer);
  const nativeRoot = path.join(folder, "native-fixture"),
    manifestPath = path.join(nativeRoot, ".qa-state/design.json"),
    request = path.join(nativeRoot, ".qa-state/preparation.json"),
    base = path.join(nativeRoot, "runs/synthetic-run"),
    profilePath = path.join(base, "execution-profile.json"),
    pendingProfilePath = path.join(
      nativeRoot,
      "discovery/execution-profile.json",
    ),
    business = businessFixture(),
    prepared = fixture();
  writeJson(manifestPath, business);
  run("build-deliverables", nativeRoot, "--stage", "final");
  run(
    "prepare-execution-profile",
    manifestPath,
    "--suite",
    "smoke",
    "--target",
    "web-chrome",
    "--output",
    pendingProfilePath,
  );
  assert.ok(
    loadJson(pendingProfilePath).case_readiness.every(
      (r) => r.status === "pending",
    ),
  );
  for (const c of prepared.cases) {
    for (const a of c.assertions) a.required_evidence = ["tool-output"];
    for (const a of c.automation)
      if (a.feasibility !== "manual") a.required_evidence = ["tool-output"];
  }
  writeJson(request, preparationChanges(prepared));
  run(
    "apply-design",
    manifestPath,
    "--changes",
    request,
    "--base-sha256",
    fileHash(manifestPath),
    "--execution-only",
    "--change-note",
    "Synthetic installed preparation preserves reviewed business.",
  );
  const manifest = loadJson(manifestPath);
  assert.deepEqual(manifest.review, business.review);
  run("build-deliverables", nativeRoot, "--stage", "final");
  run(
    "prepare-execution-profile",
    manifestPath,
    "--suite",
    "smoke",
    "--target",
    "web-chrome",
    "--output",
    profilePath,
  );
  const profile = readyProfile(loadJson(profilePath), manifest);
  writeJson(profilePath, profile);
  const f = {
    root: nativeRoot,
    manifestPath,
    manifest,
    base,
    profilePath,
    profile,
  };
  const plan = await nativePlan(f),
    planPath = path.join(f.root, "plan.json");
  if (node) plan.argv[0] = node;
  writeJson(planPath, plan);
  run("run-native-tests", f.manifestPath, f.profilePath, planPath);
  run("summarize-execution", f.manifestPath, f.profilePath);
  run(
    "render-execution-report",
    path.join(f.base, "execution-summary.json"),
    f.manifestPath,
  );
  assert.equal(
    loadJson(path.join(f.base, "execution-summary.json")).pairs[0].status,
    "passed",
  );
  const extRoot = path.join(folder, "human");
  fs.mkdirSync(extRoot, { recursive: true });
  const ext = await externalSet(extRoot);
  run(
    "prepare-execution-profile",
    ext.manifestPath,
    "--suite",
    "full",
    "--target",
    "web-chrome",
    "--output",
    path.join(extRoot, "runs/execution-profile.json"),
  );
  const direct = await executionSet(path.join(folder, "human-direct"), {
    suite: "full",
    external: true,
  });
  const recorded = directResult(direct);
  run("validate-execution-results", recorded.output, direct.manifestPath);
  run("judge-execution-results", recorded.output, direct.manifestPath);
  run("summarize-execution", direct.manifestPath, direct.profilePath);
  run(
    "render-execution-report",
    path.join(direct.base, "execution-summary.json"),
    direct.manifestPath,
  );
  assert.ok(
    loadJson(path.join(direct.base, "execution-summary.json")).pairs.every(
      (p) => p.status === "passed",
    ),
  );
  const pdf = path.join(folder, "source.pdf"),
    output = path.join(folder, "pdf.json");
  writeBytes(pdf, pdfFixture({ image: true }));
  run("extract-source", pdf, "--source-id", "SRC-002", "--output", output);
  assert.match(
    loadJson(output).segments.find((s) => s.kind === "text").content,
    /Synthetic PDF text/u,
  );
  assert.equal(loadJson(output).inventory_status, "partial");
  assert.ok(
    loadJson(output).segments.some(
      (s) => s.kind === "image" && s.asset_paths?.length,
    ),
  );
}
