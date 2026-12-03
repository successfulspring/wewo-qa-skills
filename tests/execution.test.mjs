import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  temp,
  executionSet,
  nativePlan,
  directResult,
  externalSet,
  readyProfile,
  businessFixture,
} from "./helpers.mjs";
import {
  clone,
  loadJson,
  writeJson,
  writeBytes,
  fileHash,
  operation,
} from "../tooling/runtime/core.mjs";
import {
  validateManifestFile,
  validateProfile,
  validateResults,
  validateResultsFile,
} from "../tooling/runtime/validation.mjs";
import { compare } from "../skills/wewo-qa-case-executor/scripts/observations.mjs";
import {
  execute,
  invocationReceipts,
} from "../skills/wewo-qa-case-executor/scripts/native.mjs";
import {
  judge,
  aggregate,
  loadSummary,
  automaticGate,
  renderReport,
  businessResults,
  aggregateTask,
  loadTaskSummary,
} from "../skills/wewo-qa-case-executor/scripts/reports.mjs";
import {
  buildProfile,
  startDirect,
  recordDirect,
  finishDirect,
  validateInputFiles,
} from "../skills/wewo-qa-case-executor/scripts/execution.mjs";
import { loadExcel, workbookBytes } from "../tooling/runtime/office.mjs";
import { renderCaseWorkbooks } from "../skills/wewo-qa-case-designer/scripts/workbooks.mjs";

test("business-only final design remains reportable but cannot execute, pass or bypass preparation", async (t) => {
  const root = temp(t),
    m = businessFixture(),
    manifestPath = path.join(root, "design.json"),
    base = path.join(root, "runs/business-only"),
    profilePath = path.join(base, "execution-profile.json");
  m.project.output_language = "en";
  writeJson(manifestPath, m);
  await renderCaseWorkbooks(manifestPath);
  const profile = await buildProfile(m, manifestPath, profilePath, "smoke", [
    "web-chrome",
  ]);
  assert.ok(
    profile.case_readiness.every(
      (r) => r.status === "pending" && r.route === "none",
    ),
  );
  assert.match(profile.case_readiness[0].reason, /not prepared yet/);
  profile.environments = readyProfile(clone(profile), m).environments;
  writeJson(profilePath, profile);
  const output = await startDirect(manifestPath, profilePath),
    data = loadJson(output),
    r = data.results[0];
  assert.equal(automaticGate(data, m), "INCOMPLETE");
  await assert.rejects(
    recordDirect(output, manifestPath, {
      kind: "begin",
      case_id: r.case_id,
      target_id: r.target_id,
      tool: "synthetic",
    }),
    /readiness is pending/,
  );
  const forged = clone(data);
  forged.results[0].status = "passed";
  forged.results[0].direct_execution = {
    route: "browser-ui",
    tools: ["synthetic"],
    steps: [],
  };
  assert.equal(automaticGate(forged, m), "INCOMPLETE");
  delete forged.results[0].direct_execution;
  await assert.rejects(
    validateResults(forged, m, manifestPath, base, profile),
    /unprepared/,
  );
  const ready = readyProfile(clone(profile), m);
  await assert.rejects(
    validateProfile(ready, m, manifestPath),
    /execution preparation/,
  );
  const manual = clone(profile);
  manual.case_readiness[0].status = "manual";
  manual.case_readiness[0].reason = "pretend manual";
  await assert.rejects(
    validateProfile(manual, m, manifestPath),
    /silently change/,
  );
  await finishDirect(output, manifestPath, {
    interrupted: true,
    reason: "Execution preparation pending.",
  });
  const report = await renderReport(loadJson(output), m, {
    base,
    output: path.join(root, "report.xlsx"),
  });
  assert.ok(report.length > 0);
  const external = await externalSet(path.join(root, "human"));
  delete external.manifest.cases[0].assertions[0].check;
  writeJson(external.manifestPath, external.manifest);
  await assert.rejects(validateManifestFile(external.manifestPath), /check/);
});

test("execution preparation is per selected case and partial readiness cannot hide an unprepared assertion", async (t) => {
  const f = await executionSet(temp(t), { suite: "full" });
  f.manifest.schema_version = "3.1";
  const c = f.manifest.cases[0],
    a = c.assertions[0];
  delete a.check;
  a.required_evidence = [];
  writeJson(f.manifestPath, f.manifest);
  await renderCaseWorkbooks(f.manifestPath);
  const p = readyProfile(
    await buildProfile(f.manifest, f.manifestPath, f.profilePath, "full", [
      "web-chrome",
    ]),
    f.manifest,
  );
  const r = p.case_readiness.find((r) => r.case_id === c.id);
  Object.assign(r, {
    status: "partial",
    reason: "Missing observation",
    deferred_assertions: [{ assertion_id: a.id, reason: "Missing metadata" }],
  });
  await assert.rejects(
    validateProfile(p, f.manifest, f.manifestPath),
    /comparator and evidence/,
  );
  r.status = "pending";
  delete r.deferred_assertions;
  await validateProfile(p, f.manifest, f.manifestPath);
  assert.ok(
    p.case_readiness.some((r) => r.case_id !== c.id && r.status === "ready"),
  );
});

const resultMutations = {
  "missing assertion": (d) => d.results[0].assertions.pop(),
  "duplicate assertion": (d) =>
    d.results[0].assertions.push(clone(d.results[0].assertions[0])),
  "changed frozen oracle": (d) =>
    (d.results[0].assertions[0].expected = "invented"),
  "changed actual text": (d) =>
    (d.results[0].assertions[0].actual = "invented"),
  "missing evidence": (d) => (d.results[0].evidence = []),
  "wrong evidence hash": (d) =>
    (d.results[0].evidence[0].sha256 = "0".repeat(64)),
  "evidence escape": (d) => (d.results[0].evidence[0].path = "../outside.json"),
  "duplicate evidence": (d) =>
    d.results[0].evidence.push(clone(d.results[0].evidence[0])),
  "changed baseline hash": (d) => (d.run.manifest_sha256 = "0".repeat(64)),
  "wrong target environment": (d) =>
    (d.run.environments[0].build = "different"),
  "wrong summary environment": (d) => (d.run.environment.build = "different"),
  "missing result": (d) => d.results.pop(),
  "duplicate result": (d) => d.results.push(clone(d.results[0])),
  "zero attempts pass": (d) => (d.results[0].attempts = 0),
  "evaluated missing observation": (d) =>
    (d.results[0].assertions[0].observations = []),
  "undeclared tool": (d) =>
    (d.results[0].direct_execution.tools = ["different"]),
  "missing direct step": (d) => d.results[0].direct_execution.steps.pop(),
  "wrong step order": (d) => (d.results[0].direct_execution.steps[0].step = 2),
  "changed route": (d) => (d.results[0].direct_execution.route = "api"),
  "missing preparation evidence": (d) =>
    (d.results[0].lifecycle[1].evidence_refs = []),
  "wrong actual build": (d) => (d.results[0].lifecycle[0].build = "wrong"),
  "cleanup failure marked pass": (d) =>
    (d.results[0].lifecycle[2].status = "failed"),
  "missing lifecycle": (d) => (d.results[0].lifecycle = []),
  "unfinished direct pass": (d) => (d.run.execution_status = "running"),
  "missing both execution routes": (d) => {
    delete d.results[0].direct_execution;
    delete d.run.execution_mode;
  },
  "not evaluated assertion marked pass": (d) => {
    d.results[0].assertions[0].status = "not-evaluated";
    d.results[0].assertions[0].reason = "Not checked";
  },
  "failed without mismatch": (d) => {
    d.results[0].status = "failed";
    d.results[0].failure_reason = "fake";
  },
  "blocked hides mismatch": (d) => {
    d.results[0].status = "blocked";
    d.results[0].blocker = "tool issue";
    d.results[0].assertions[0].status = "failed";
  },
  "deterministic check replaced by judgment": (d) =>
    (d.results[0].assertions[0].judgments = [
      { attempt: 1, status: "passed", reason: "Looks good" },
    ]),
};
test("direct execution rejects every missing or changed evidence obligation", async (t) => {
  const f = await executionSet(temp(t)),
    { data, output } = directResult(f);
  await validateResultsFile(output, f.manifestPath);
  await operation(async () => {
    for (const [name, mutate] of Object.entries(resultMutations))
      await t.test(name, async () => {
        const d = clone(data);
        mutate(d);
        await assert.rejects(
          validateResults(d, f.manifest, f.manifestPath, f.base, f.profile),
          undefined,
          name,
        );
      });
  });
});
test("profile readiness and sensitive prerequisite rules remain enforced", async (t) => {
  const f = await executionSet(temp(t));
  const mutations = {
    pending: (p) => (p.case_readiness[0].status = "pending"),
    missingBinding: (p) => p.bindings.pop(),
    unknownTarget: (p) => (p.targets = ["missing"]),
    wrongHash: (p) => (p.manifest_sha256 = "0".repeat(64)),
    unverified: (p) => (p.environments[0].verified = false),
    missingTooling: (p) =>
      (p.case_readiness[0].checks.find((c) => c.area === "tooling").status =
        "not-applicable"),
    wrongRoute: (p) => (p.case_readiness[0].route = "api"),
    sensitiveValue: (p) =>
      (p.bindings.find((b) => b.session_ref).value = "secret-in-plaintext"),
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const p = clone(f.profile);
    mutate(p);
    if (name === "pending") {
      const { data } = directResult(f);
      await assert.rejects(
        validateResults(data, f.manifest, f.manifestPath, f.base, p),
      );
    } else
      await assert.rejects(
        validateProfile(p, f.manifest, f.manifestPath),
        undefined,
        name,
      );
  }
});
for (const suite of ["smoke", "regression", "full"])
  test(suite + " direct invocation and complete-run report", async (t) => {
    const f = await executionSet(temp(t), { suite }),
      { output } = directResult(f);
    await validateResultsFile(output, f.manifestPath);
    const { summary, view } = await aggregate(f.manifestPath, f.profilePath);
    assert.equal(automaticGate(view, f.manifest), "PASSED");
    assert.equal(summary.pairs.length, view.results.length);
    const report = path.join(f.root, "report.xlsx");
    writeBytes(
      report,
      await renderReport(view, f.manifest, {
        resultsDir: f.base,
        reportDir: f.root,
      }),
    );
    const book = await loadExcel(report);
    assert.deepEqual(
      book.worksheets.map((s) => s.name),
      ["执行结果", "问题清单"],
    );
    assert.equal(book.getWorksheet("执行结果").columnCount, 6);
    assert.ok(book.getWorksheet("执行结果").getCell("F10").hyperlink);
  });
test("cleanup errors stay blocked after judging; actual mismatch stays failed", async (t) => {
  const f = await executionSet(temp(t)),
    { data } = directResult(f);
  data.results[0].lifecycle[2].status = "failed";
  assert.equal(judge(data, f.manifest, f.base).results[0].status, "blocked");
  const wrong = directResult(f, { id: "wrong", wrong: true });
  assert.equal(
    judge(wrong.data, f.manifest, f.base).results[0].status,
    "failed",
  );
});
test("direct failure then pass is flaky and prior evidence cannot disappear", async (t) => {
  const f = await executionSet(temp(t)),
    first = directResult(f, { wrong: true }),
    second = directResult(f, { id: "direct-02" });
  second.data.results[0].direct_execution.rerun = {
    previous_results_sha256: fileHash(first.output),
    kind: "retry",
    reason: "Synthetic diagnosis",
    reset_note: "Synthetic reset",
  };
  writeJson(second.output, second.data);
  const { summary, view } = await aggregate(f.manifestPath, f.profilePath);
  assert.equal(view.results[0].status, "flaky");
  assert.equal(summary.sources.length, 2);
  const p = path.join(f.base, "execution-summary.json");
  writeJson(p, summary);
  assert.equal(
    (await loadSummary(p, f.manifestPath)).results.results[0].status,
    "flaky",
  );
  fs.unlinkSync(first.output);
  await assert.rejects(
    aggregate(f.manifestPath, f.profilePath),
    /no preserved initial/u,
  );
});
test("judgment cannot rewrite original tool/action identity", async (t) => {
  const f = await executionSet(temp(t)),
    { data, output } = directResult(f);
  const altered = clone(data);
  altered.results[0].direct_execution.tools.push("extra");
  writeJson(output.replace(".json", ".judged.json"), altered);
  await assert.rejects(
    aggregate(f.manifestPath, f.profilePath),
    /changed original/u,
  );
});
for (const [mode, expected] of [
  ["correct", "passed"],
  ["wrong", "failed"],
  ["missing", "blocked"],
  ["skipped", "blocked"],
  ["zero", "blocked"],
  ["cleanup", "blocked"],
  ["build", "blocked"],
  ["extra", "blocked"],
])
  test("real Node runner: " + mode, async (t) => {
    const f = await executionSet(temp(t)),
      plan = await nativePlan(f);
    plan.argv[2] = mode;
    const out = await execute(plan, f.manifestPath, f.profilePath),
      d = loadJson(out);
    assert.equal(d.results[0].status, expected);
    assert.equal(judge(d, f.manifest, f.base).results[0].status, expected);
    const { view } = await aggregate(f.manifestPath, f.profilePath);
    assert.equal(view.results[0].status, expected);
  });
test("missing runner remains reportable as blocked and preserves an invocation", async (t) => {
  const f = await executionSet(temp(t)),
    plan = await nativePlan(f);
  plan.argv[0] = path.join(f.root, "missing-runner.exe");
  const out = await execute(plan, f.manifestPath, f.profilePath);
  assert.equal(loadJson(out).results[0].status, "blocked");
  assert.equal(invocationReceipts(f.base).length, 1);
  assert.equal(
    (await aggregate(f.manifestPath, f.profilePath)).view.results[0].status,
    "blocked",
  );
});
test("native repeated failure/pass retains history; stale profile or assets block execution", async (t) => {
  const f = await executionSet(temp(t)),
    plan = await nativePlan(f);
  plan.argv[2] = "wrong";
  await execute(plan, f.manifestPath, f.profilePath);
  const prior = invocationReceipts(f.base).at(-1);
  plan.argv[2] = "correct";
  await assert.rejects(
    execute(plan, f.manifestPath, f.profilePath),
    /repeat requires/u,
  );
  plan.bindings[0].rerun = {
    previous_receipt_sha256: fileHash(prior),
    kind: "repeat",
    reason: "Synthetic replay",
    reset_note: "Synthetic state reset",
  };
  await execute(plan, f.manifestPath, f.profilePath);
  assert.equal(
    (await aggregate(f.manifestPath, f.profilePath)).view.results[0].status,
    "flaky",
  );
  writeBytes(path.join(plan.workspace, "runner.mjs"), "changed");
  await assert.rejects(execute(plan, f.manifestPath, f.profilePath));
});
test("unrecorded/unfinished native invocation cannot vanish from aggregation", async (t) => {
  const f = await executionSet(temp(t));
  fs.mkdirSync(path.join(f.base, "native/unfinished"), { recursive: true });
  await assert.rejects(aggregate(f.manifestPath, f.profilePath), /no receipt/u);
});
test("tampered native report and observations invalidate preserved success", async (t) => {
  const f = await executionSet(temp(t)),
    plan = await nativePlan(f),
    out = await execute(plan, f.manifestPath, f.profilePath),
    d = loadJson(out),
    receipt = loadJson(
      path.join(f.base, d.results[0].native_test.receipt_path),
    );
  writeBytes(path.join(f.base, receipt.report.path), "<testsuites/>");
  await assert.rejects(
    validateResultsFile(out, f.manifestPath),
    /native runner evidence/u,
  );
});
for (const suite of ["smoke", "regression", "full"])
  test(
    "human Excel supports " + suite + " without Designer tree or exports",
    async (t) => {
      const f = await executionSet(temp(t), { suite, external: true });
      assert.equal(f.manifest.tree, undefined);
      assert.ok(!fs.existsSync(path.join(f.root, "test-cases.full.xlsx")));
      const { output } = directResult(f);
      await validateResultsFile(output, f.manifestPath);
      const { view } = await aggregate(f.manifestPath, f.profilePath);
      assert.equal(automaticGate(view, f.manifest), "PASSED");
    },
  );
test("human workbook edits, fake excerpts and hidden notes cannot be silently accepted", async (t) => {
  const f = await externalSet(temp(t));
  await validateManifestFile(f.manifestPath);
  const bad = clone(f.manifest);
  bad.sources[0].excerpts[0].content = "rewritten";
  await assert.rejects(validateInputFiles(bad, f.manifestPath), /literal/u);
  bad.sources[0].excerpts.pop();
  await assert.rejects(validateInputFiles(bad, f.manifestPath));
  const book = await loadExcel(f.source);
  book.getWorksheet("说明").getCell("A1").value = "changed hidden context";
  writeBytes(f.source, await workbookBytes(book));
  await assert.rejects(validateManifestFile(f.manifestPath), /changed/u);
});
test("missing human oracle keeps the item blocked and prevents an overall pass", async (t) => {
  const f = await executionSet(temp(t), { external: true }),
    d = f.manifest;
  const c = d.cases.pop(),
    item = d.intake.items.find((i) => i.case_id === c.id);
  item.disposition = "blocked";
  item.reason = "Missing independently observable expected result";
  delete item.case_id;
  const used = new Set(
    d.cases.flatMap((c) => [
      ...c.runtime_requirement_refs,
      ...c.automation.flatMap((a) => a.runtime_requirement_refs),
    ]),
  );
  d.runtime_requirements = d.runtime_requirements.filter((r) => used.has(r.id));
  writeJson(f.manifestPath, d);
  f.profile = readyProfile(
    await buildProfile(d, f.manifestPath, f.profilePath, "full", [
      "web-chrome",
    ]),
    d,
  );
  writeJson(f.profilePath, f.profile);
  const { view } = await aggregate(f.manifestPath, f.profilePath);
  assert.equal(automaticGate(view, d), "INCOMPLETE");
});
test("exact decimal arithmetic, typed equality and duplicate list values", () => {
  assert.equal(
    compare({ kind: "number-delta", expected_value: "0.2" }, "0.3", "0.1"),
    true,
  );
  assert.equal(
    compare(
      { kind: "number-delta", expected_value: "1" },
      "9007199254740993",
      "9007199254740992",
    ),
    true,
  );
  assert.equal(compare({ kind: "equals", expected_value: 1 }, true), false);
  assert.equal(compare({ kind: "equals", expected_value: "1" }, 1), false);
  assert.equal(
    compare({ kind: "unordered-equals", expected_value: [1, 1, 2] }, [1, 2, 2]),
    false,
  );
  assert.equal(compare({ kind: "unchanged" }, false, 0), false);
  for (const v of [true, null, "", Infinity])
    assert.throws(() =>
      compare({ kind: "number-equals", expected_value: 1 }, v),
    );
});

async function recordedCase(
  f,
  { partial = false, interrupted = false, wrong = false } = {},
) {
  const output = await startDirect(f.manifestPath, f.profilePath),
    c = f.manifest.cases[0],
    target_id = "web-chrome",
    tool = "synthetic-live-control";
  const send = (events) =>
    recordDirect(
      output,
      f.manifestPath,
      events.map((e) => ({ case_id: c.id, target_id, ...e })),
    );
  await send([{ kind: "begin", tool }]);
  const observe = (raw, extra = {}) => ({
    kind: "observe",
    tool,
    subject: "fixture-user",
    location: "fixture-page",
    captured_at: new Date().toISOString(),
    raw,
    ...extra,
  });
  await send([
    observe(
      { entry: "synthetic://fixture", build: "fixture-v1" },
      {
        lifecycle: {
          phase: "environment",
          status: "passed",
          detail: "Synthetic verified environment",
          entry: "synthetic://fixture",
          build: "fixture-v1",
        },
      },
    ),
    observe(
      { prepared: true },
      {
        lifecycle: {
          phase: "preparation",
          status: "passed",
          detail: "Synthetic prepared state",
        },
      },
    ),
  ]);
  for (let i = 0; i < c.steps.length; i++)
    await send([observe({ action: c.steps[i].action }, { step: i + 1 })]);
  for (const [i, a] of c.assertions.entries())
    if (!partial || i === 0)
      await send([
        observe(
          { value: wrong && i === 0 ? "wrong" : a.check.expected_value },
          { assertions: [{ id: a.id, pointer: "/raw/value" }] },
        ),
      ]);
  await send([
    observe(
      { restored: true },
      {
        lifecycle: {
          phase: "cleanup",
          status: "passed",
          detail: "Synthetic restored state",
        },
      },
    ),
  ]);
  await finishDirect(output, f.manifestPath, {
    interrupted,
    reason: partial ? "第二项观察条件未满足，未检查。" : "",
  });
  return { output, data: loadJson(output) };
}
test("direct recorder computes comparisons, keeps partial work and seals completed records", async (t) => {
  for (const mode of ["pass", "wrong", "partial", "pause"]) {
    const f = await executionSet(temp(t));
    const { output, data } = await recordedCase(f, {
      wrong: mode === "wrong",
      partial: mode === "partial",
      interrupted: mode === "pause",
    });
    assert.equal(
      data.results[0].status,
      mode === "wrong" ? "failed" : mode === "partial" ? "blocked" : "passed",
    );
    await validateResultsFile(output, f.manifestPath);
    assert.equal(fs.readdirSync(path.join(f.base, ".transactions")).length, 0);
    await assert.rejects(
      recordDirect(output, f.manifestPath, {
        kind: "note",
        case_id: f.manifest.cases[0].id,
        target_id: "web-chrome",
        observed: "overwrite",
      }),
      /immutable/,
    );
  }
});
test("recorder preserves case-sensitive observations without Windows filename collisions", async (t) => {
  const f = await executionSet(temp(t)),
    output = await startDirect(f.manifestPath, f.profilePath),
    case_id = f.manifest.cases[0].id,
    target_id = "web-chrome";
  await recordDirect(output, f.manifestPath, {
    kind: "begin",
    case_id,
    target_id,
    tool: "fixture",
  });
  const old = fileHash(output);
  await recordDirect(
    output,
    f.manifestPath,
    ["engineer", "ENGINEER", "EnGiNeEr"].map((subject) => ({
      kind: "observe",
      case_id,
      target_id,
      tool: "fixture",
      subject,
      location: "search",
      captured_at: new Date().toISOString(),
      raw: { value: subject },
    })),
    { baseSha256: old },
  );
  const items = loadJson(output).results[0].evidence;
  assert.equal(new Set(items.map((e) => e.path.toLowerCase())).size, 3);
  assert.deepEqual(
    items.map((e) => loadJson(path.join(f.base, e.path)).raw.value),
    ["engineer", "ENGINEER", "EnGiNeEr"],
  );
  await assert.rejects(
    recordDirect(
      output,
      f.manifestPath,
      { kind: "note", case_id, target_id, observed: "stale" },
      { baseSha256: old },
    ),
    /stale/,
  );
});
test("partial readiness defers observation-only checks, never common prerequisites or a full pass", async (t) => {
  const f = await executionSet(temp(t)),
    c = f.manifest.cases[0];
  const a = c.assertions[1];
  const r = f.profile.case_readiness[0];
  r.status = "partial";
  r.reason = "Independent UI check available; second observation unavailable";
  r.deferred_assertions = [
    { assertion_id: a.id, reason: "Observation unavailable" },
  ];
  r.checks.find((x) => x.area === "observation").status = "blocked";
  writeJson(f.profilePath, f.profile);
  await validateProfile(f.profile, f.manifest, f.manifestPath);
  const partial = await recordedCase(f, { partial: true });
  await validateResultsFile(partial.output, f.manifestPath);
  const d = clone(partial.data);
  d.results[0].status = "passed";
  await assert.rejects(
    validateResults(d, f.manifest, f.manifestPath, f.base, f.profile),
  );
  f.profile.bindings[0].status = "missing";
  delete f.profile.bindings[0].source;
  delete f.profile.bindings[0].value;
  delete f.profile.bindings[0].session_ref;
  await assert.rejects(
    validateProfile(f.profile, f.manifest, f.manifestPath),
    /unresolved/,
  );
});
test("task summary joins compatible batches, preserves earlier failures, rejects stale views", async (t) => {
  const f = await executionSet(temp(t));
  directResult(f, { wrong: true });
  const secondBase = path.join(f.root, "runs/second-run");
  fs.mkdirSync(secondBase, { recursive: true });
  const p = clone(f.profile);
  p.manifest_path = path
    .relative(secondBase, f.manifestPath)
    .replaceAll("\\", "/");
  const second = {
    ...f,
    base: secondBase,
    profilePath: path.join(secondBase, "execution-profile.json"),
    profile: p,
  };
  writeJson(second.profilePath, p);
  const later = directResult(second);
  later.data.run.finished_at = "2026-09-04T10:02:00+08:00";
  writeJson(later.output, later.data);
  const result = await aggregateTask(f.manifestPath, second.profilePath);
  assert.equal(result.summary.sources.length, 2);
  assert.equal(result.view.results[0].status, "flaky");
  assert.equal(result.view.history.length, 2);
  for (const r of result.view.results)
    for (const e of r.evidence)
      assert.ok(fs.existsSync(path.join(result.resultsDir, e.path)));
  const out = path.join(f.root, "task-summary.json");
  writeJson(out, {
    ...result.summary,
    profile_path: path
      .relative(f.root, second.profilePath)
      .replaceAll("\\", "/"),
  });
  await loadTaskSummary(out, f.manifestPath);
  fs.unlinkSync(path.join(secondBase, "execution-results.direct-01.json"));
  await assert.rejects(loadTaskSummary(out, f.manifestPath), /stale/);
});
test("business report keeps missing targets and human input blockers visible without internal worksheets", async (t) => {
  const f = await executionSet(temp(t), { external: true }),
    { data } = directResult(f);
  const c = f.manifest.cases[0];
  c.applicable_targets.push("other");
  data.run.targets.push("other");
  assert.equal(businessResults(data, f.manifest)[0].status, "partial");
  const bytes = await renderReport(data, f.manifest, {
    resultsDir: f.base,
    reportDir: f.root,
  });
  const book = new (
    await import("../tooling/runtime/office.mjs")
  ).ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  assert.equal(book.worksheets.length, 2);
  assert.equal(book.worksheets[0].getCell("C10").value, "部分完成");
});

test("report presents the recorded failure explanation instead of a raw browser dump", async (t) => {
  const f = await executionSet(temp(t)),
    { data } = directResult(f);
  const r = data.results[0],
    a = r.assertions[0];
  r.status = "failed";
  r.observed = r.failure_reason = "保存后重新打开，名称仍是原值。";
  a.status = "failed";
  a.actual = "Browser tree: " + "container text ".repeat(400);
  a.judgments = [{ attempt: 1, status: "failed", reason: r.failure_reason }];
  data.run.environments = [
    data.run.environment,
    { target_id: "unverified", name: "接口环境", verified: false },
  ];
  const original = clone(data);
  const book = new (
    await import("../tooling/runtime/office.mjs")
  ).ExcelJS.Workbook();
  await book.xlsx.load(
    await renderReport(data, f.manifest, {
      resultsDir: f.base,
      reportDir: f.root,
    }),
  );
  const issues = book.getWorksheet("问题清单"),
    results = book.getWorksheet("执行结果");
  assert.equal(issues.getCell("F2").value, r.failure_reason);
  assert.ok(issues.getCell("G2").hyperlink);
  assert.ok(issues.getRow(2).height < 200);
  assert.equal(results.getCell("E10").value, "—");
  assert.match(results.getCell("B5").value, /接口环境.*环境尚未核实/);
  assert.ok(results.getRow(5).height >= 40);
  assert.equal(results.getCell("A8").value, "覆盖范围");
  assert.deepEqual(data, original);
});

test("incremental recording rejects changed workbooks and permits only independent assertion dependencies", async (t) => {
  const f = await executionSet(temp(t));
  const output = await startDirect(f.manifestPath, f.profilePath),
    c = f.manifest.cases[0];
  await assert.rejects(
    startDirect(f.manifestPath, f.profilePath),
    /unfinished/,
  );
  fs.appendFileSync(path.join(f.root, "test-cases.full.xlsx"), "changed");
  await assert.rejects(
    recordDirect(output, f.manifestPath, {
      kind: "begin",
      case_id: c.id,
      target_id: "web-chrome",
      tool: "fixture",
    }),
    /workbook changed/,
  );
  const g = await executionSet(temp(t)),
    a = g.manifest.cases[0].assertions[1];
  g.manifest.runtime_requirements.push({
    id: "RT-OBSERVE",
    name: "Read protected state",
    kind: "capability",
    scope: "case",
    description: "Only second assertion needs this observation",
    sensitive: false,
    collection: "capability-check",
  });
  a.runtime_requirement_refs = ["RT-OBSERVE"];
  writeJson(g.manifestPath, g.manifest);
  await (
    await import("../skills/wewo-qa-case-designer/scripts/workbooks.mjs")
  ).renderCaseWorkbooks(g.manifestPath);
  const p = readyProfile(
    await buildProfile(g.manifest, g.manifestPath, g.profilePath, "smoke", [
      "web-chrome",
    ]),
    g.manifest,
  );
  const missing = p.bindings.find((b) => b.requirement_id === "RT-OBSERVE");
  Object.keys(missing)
    .filter((k) => k !== "requirement_id")
    .forEach((k) => delete missing[k]);
  missing.status = "missing";
  p.case_readiness[0].status = "partial";
  p.case_readiness[0].reason = "Observation unavailable";
  p.case_readiness[0].deferred_assertions = [
    { assertion_id: a.id, reason: "Read permission unavailable" },
  ];
  await validateProfile(p, g.manifest, g.manifestPath);
  p.case_readiness[0].deferred_assertions = [
    {
      assertion_id: g.manifest.cases[0].assertions[0].id,
      reason: "Wrong check",
    },
  ];
  await assert.rejects(
    validateProfile(p, g.manifest, g.manifestPath),
    /unresolved/,
  );
});

test("missing preparation is rejected at recording and the attempt can still close incomplete", async (t) => {
  const f = await executionSet(temp(t)),
    output = await startDirect(f.manifestPath, f.profilePath),
    case_id = f.manifest.cases[0].id,
    target_id = "web-chrome",
    tool = "fixture";
  await recordDirect(output, f.manifestPath, {
    kind: "begin",
    case_id,
    target_id,
    tool,
  });
  const observe = {
    kind: "observe",
    case_id,
    target_id,
    tool,
    subject: "fixture",
    location: "fixture",
    captured_at: new Date().toISOString(),
    raw: { visible: true },
  };
  await recordDirect(output, f.manifestPath, {
    ...observe,
    lifecycle: {
      phase: "environment",
      status: "passed",
      detail: "Synthetic environment",
      entry: "synthetic://fixture",
      build: "fixture-v1",
    },
  });
  await assert.rejects(
    recordDirect(output, f.manifestPath, { ...observe, step: 1 }),
    /preparation/,
  );
  await finishDirect(output, f.manifestPath, {
    interrupted: true,
    reason: "Preparation was not recorded; no business verdict.",
  });
  const result = await aggregate(f.manifestPath, f.profilePath);
  assert.equal(result.view.results[0].status, "blocked");
  assert.equal(
    result.view.results[0].assertions.filter(
      (a) => a.status !== "not-evaluated",
    ).length,
    0,
  );
});

test("pausing before a ready case starts reports not-run instead of a prerequisite blocker", async (t) => {
  const f = await executionSet(temp(t)),
    output = await startDirect(f.manifestPath, f.profilePath);
  await finishDirect(output, f.manifestPath, {
    interrupted: true,
    reason: "User paused before actions",
  });
  const result = await aggregate(f.manifestPath, f.profilePath);
  assert.ok(
    result.view.results.every(
      (r) => r.status === "not-run" && r.attempts === 0,
    ),
  );
  assert.ok(
    businessResults(result.view, f.manifest).every(
      (r) => r.status === "not-run",
    ),
  );
});

test("deterministic empty UI values remain evidence-backed observations", async (t) => {
  const f = await executionSet(temp(t));
  f.manifest.cases[0].assertions[0].check.expected_value = "";
  writeJson(f.manifestPath, f.manifest);
  await (
    await import("../skills/wewo-qa-case-designer/scripts/workbooks.mjs")
  ).renderCaseWorkbooks(f.manifestPath);
  f.profile = readyProfile(
    await buildProfile(f.manifest, f.manifestPath, f.profilePath, "smoke", [
      "web-chrome",
    ]),
    f.manifest,
  );
  writeJson(f.profilePath, f.profile);
  const { output, data } = directResult(f);
  await validateResultsFile(output, f.manifestPath);
  data.results[0].assertions[0].observations = [];
  await assert.rejects(
    validateResults(data, f.manifest, f.manifestPath, f.base, f.profile),
  );
});

test("task aggregation never merges a passing result from another deployed build", async (t) => {
  const f = await executionSet(temp(t));
  directResult(f, { wrong: true });
  const base = path.join(f.root, "runs/new-build"),
    pp = path.join(base, "execution-profile.json"),
    p = clone(f.profile);
  p.environments[0].build = "fixture-v2";
  p.manifest_path = path.relative(base, f.manifestPath).replaceAll("\\", "/");
  writeJson(pp, p);
  directResult({ ...f, base, profilePath: pp, profile: p });
  const result = await aggregateTask(f.manifestPath, pp);
  assert.equal(result.summary.sources.length, 1);
  assert.equal(result.summary.separated.length, 1);
  assert.equal(result.view.results[0].status, "passed");
  assert.equal(result.view.run.environments[0].build, "fixture-v2");
});
