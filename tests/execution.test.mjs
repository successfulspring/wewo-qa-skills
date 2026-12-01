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
} from "../skills/wewo-qa-case-executor/scripts/reports.mjs";
import {
  buildProfile,
  validateInputFiles,
} from "../skills/wewo-qa-case-executor/scripts/execution.mjs";
import { loadExcel, workbookBytes } from "../tooling/runtime/office.mjs";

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
    assert.equal(book.getWorksheet("执行汇总").getCell("B3").value, "PASSED");
    assert.ok(book.getWorksheet("自动化实现").getCell("G2").hyperlink);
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
