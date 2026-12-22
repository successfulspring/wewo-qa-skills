import { approved, verifyApproval } from "./assignment.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import {
  ValidationFailure,
  fail,
  clone,
  loadJson,
  parseJson,
  writeJson,
  readBytes,
  schemaErrors,
  EXEC_SCHEMA,
  byId,
  unique,
  difference,
  sameSet,
  equal,
  fileHash,
  safePath,
  existsFile,
  timestamp,
  now,
  uuid,
} from "../../../tooling/runtime/core.mjs";
import {
  validateProfileFile,
  validateResultsFile,
} from "../../../tooling/runtime/validation.mjs";
import { selectedPairs, requireReady, pairRequirements } from "./execution.mjs";
import { evaluateObservations } from "./observations.mjs";
import { directInvocations, aggregate } from "./reports.mjs";
const error = (s) => {
  throw new ValidationFailure([s]);
};
const rel = (base, p) => path.relative(base, p).replaceAll("\\", "/");
export function nativeTests(p, kind) {
  const outcomes = {},
    add = (id, status) => (outcomes[id] ??= []).push(status);
  if (kind === "junit") {
    const xml = readBytes(p).toString("utf8");
    if (XMLValidator.validate(xml) !== true) error("invalid JUnit XML");
    const doc = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@",
      removeNSPrefix: true,
      parseTagValue: false,
    }).parse(xml);
    function visit(value, key) {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) {
        value.forEach((v) => visit(v, key));
        return;
      }
      if (key === "testcase")
        add(
          (value["@classname"] ?? "") + "::" + (value["@name"] ?? ""),
          Object.hasOwn(value, "failure") || Object.hasOwn(value, "error")
            ? "failed"
            : Object.hasOwn(value, "skipped")
              ? "skipped"
              : "passed",
        );
      else for (const [k, v] of Object.entries(value)) visit(v, k);
    }
    visit(doc, "");
  } else if (kind === "playwright-json") {
    function walk(suite, parents) {
      const titles = [...parents, ...(suite.title ? [suite.title] : [])];
      for (const spec of suite.specs ?? [])
        for (const test of spec.tests ?? []) {
          const id =
            [...titles, spec.title].join(" > ") +
            " [" +
            (test.projectName ?? "") +
            "]";
          for (const r of test.results ?? [])
            add(
              id,
              (test.expectedStatus ?? "passed") !== "passed"
                ? "skipped"
                : ["passed", "skipped"].includes(r.status)
                  ? r.status
                  : "failed",
            );
        }
      for (const s of suite.suites ?? []) walk(s, titles);
    }
    for (const suite of loadJson(p).suites ?? []) walk(suite, []);
  } else error("unsupported native report; use junit or playwright-json");
  return outcomes;
}
export function receiptFile(base, r, field) {
  const item = r[field],
    p = item ? safePath(base, item.path) : null;
  if (!existsFile(p) || fileHash(p) !== item.sha256)
    error(
      "native runner evidence is missing, outside run, or changed: " + field,
    );
  return p;
}
export const readEvents = (p) =>
  readBytes(p)
    .toString("utf8")
    .split(/\r?\n/u)
    .filter((s, i, a) => i < a.length - 1 || s !== "")
    .map(parseJson);
export function invocationReceipts(runDir) {
  const parent = path.join(runDir, "native");
  if (!fs.existsSync(parent)) return [];
  const result = [];
  for (const entry of fs
    .readdirSync(parent, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const p = path.join(parent, entry.name, "receipt.json");
    if (!existsFile(p))
      error(
        "unfinished native invocation has no receipt; preserve and recover its original evidence: " +
          entry.name,
      );
    const r = loadJson(p);
    if (r.status === "running" || !r.finished_at)
      error(
        "unfinished native invocation; verify the runner has stopped and recover its original evidence: " +
          entry.name,
      );
    result.push(p);
  }
  return result.sort(
    (a, b) =>
      timestamp(loadJson(a).started_at) - timestamp(loadJson(b).started_at),
  );
}
export function nativeRunErrors(r, outcomes) {
  const errors = [];
  if (r.interruption)
    errors.push("native invocation interrupted: " + r.interruption);
  const mapped = r.bindings.map((b) => b.test_id),
    extra = difference(Object.keys(outcomes), mapped);
  if (extra.length)
    errors.push(
      "unmapped native test(s) outside the execution plan: " +
        extra.sort().join(", "),
    );
  if (
    r.exit_code !== 0 &&
    !mapped.some((id) => outcomes[id]?.includes("failed"))
  )
    errors.push(
      "runner exited unsuccessfully without an attributable mapped native test failure",
    );
  return errors;
}
export function lifecycleFor(receipt, events, binding) {
  const selected = events.filter(
      (e) =>
        e &&
        e.event === "lifecycle" &&
        ["case_id", "target_id", "test_id"].every((k) => e[k] === binding[k]),
    ),
    records = [],
    errors = [];
  if (
    !equal(
      selected.map((e) => e.phase),
      ["environment", "preparation", "cleanup"],
    )
  )
    errors.push(
      "missing, duplicate or unordered environment/preparation/cleanup observations",
    );
  let previous = timestamp(receipt.started_at);
  for (const e of selected) {
    try {
      const t = timestamp(e.captured_at);
      if (
        e.run_id !== receipt.run_id ||
        e.attempt !== 1 ||
        t < previous ||
        t > timestamp(receipt.finished_at) ||
        typeof e.detail !== "string" ||
        !e.detail.trim() ||
        !["environment", "preparation", "cleanup"].includes(e.phase) ||
        !["passed", "failed", "not-required"].includes(e.status) ||
        ["entry", "build"].some((k) => k in e && typeof e[k] !== "string")
      )
        throw Error();
      previous = t;
      records.push(
        Object.fromEntries(
          ["phase", "status", "detail", "captured_at", "entry", "build"]
            .filter((k) => k in e)
            .map((k) => [k, e[k]]),
        ),
      );
    } catch {
      errors.push("invalid lifecycle identity, detail or timing");
    }
  }
  const phases = Object.fromEntries(records.map((e) => [e.phase, e])),
    actual = phases.environment ?? {},
    target = receipt.environments?.find(
      (e) => e.target_id === binding.target_id,
    );
  if (
    !target ||
    actual.status !== "passed" ||
    ["entry", "build"].some((k) => actual[k] !== target[k])
  )
    errors.push(
      "actual target entry/build was not verified against the frozen profile",
    );
  if (phases.preparation?.status !== "passed")
    errors.push("case starting data/state was not prepared and verified");
  const prepared = !errors.length;
  if (!["passed", "not-required"].includes(phases.cleanup?.status))
    errors.push("cleanup failed or was not verified");
  if (receipt.asset_changes?.length)
    errors.push("test workspace assets changed during execution");
  return { records, errors, prepared };
}
export function validateLifecycleResult(receipt, events, binding, result) {
  if (!binding) error("native binding missing");
  const { records, errors, prepared } = lifecycleFor(receipt, events, binding);
  if (!equal(result.lifecycle ?? [], records))
    error("result lifecycle differs from original runner events");
  if (result.status === "passed" && errors.length)
    error("incomplete execution lifecycle: " + errors.join("; "));
  if (result.assertions.some((a) => a.status !== "not-evaluated") && !prepared)
    error("business checks lack verified environment and preparation");
}
export function validateNativeObservation(
  record,
  base,
  run,
  result,
  assertionId,
) {
  const link = record.native,
    p = safePath(base, link.receipt_path);
  if (!existsFile(p) || fileHash(p) !== link.receipt_sha256)
    error("native run receipt is missing or changed");
  const r = loadJson(p);
  if (
    r.run_id !== run.run_id ||
    r.manifest_sha256 !== run.manifest_sha256 ||
    r.profile_sha256 !== run.execution_profile_sha256
  )
    error("native receipt belongs to another run or baseline");
  const bindings = r.bindings.filter(
    (b) => b.case_id === result.case_id && b.target_id === result.target_id,
  );
  if (bindings.length !== 1 || !bindings[0].assertion_ids.includes(assertionId))
    error("assertion is not mapped to this native test");
  const binding = bindings[0],
    outcomes = nativeTests(receiptFile(base, r, "report"), r.report_format),
    statuses = outcomes[binding.test_id] ?? [];
  if (statuses.length !== 1)
    error(
      "native test is absent or retry history is ambiguous; use separate invocations",
    );
  if (result.status === "passed" && (!equal(statuses, ["passed"]) || r.timeout))
    error("native runner did not pass this case");
  const errors = nativeRunErrors(r, outcomes);
  if (result.status === "passed" && errors.length) error(errors.join("; "));
  for (const asset of r.assets) {
    const frozen = safePath(base, asset.evidence_path);
    if (!existsFile(frozen) || fileHash(frozen) !== asset.sha256)
      error("frozen executable test asset changed");
  }
  const logs = readEvents(receiptFile(base, r, "observations")),
    event = logs[link.line - 1];
  if (!event) error("native observation line is missing");
  const expected = {
    ...Object.fromEntries(
      [
        "run_id",
        "case_id",
        "target_id",
        "attempt",
        "subject",
        "location",
        "captured_at",
      ].map((k) => [k, record[k]]),
    ),
    assertion_id: assertionId,
    test_id: binding.test_id,
    phase: link.phase,
  };
  if (
    Object.entries(expected).some(([k, v]) => !equal(event[k], v)) ||
    !equal(event.value, record.raw)
  )
    error("native observation differs from runner-produced data");
  if (
    timestamp(event.captured_at) < timestamp(r.started_at) ||
    timestamp(event.captured_at) > timestamp(r.finished_at)
  )
    error("native observation was not captured during this invocation");
}
export function collect(receiptPath, m, manifestPath, profile, profilePath) {
  const base = path.dirname(profilePath),
    receipt = loadJson(receiptPath),
    run = {
      run_id: receipt.run_id,
      manifest_path: profile.manifest_path,
      manifest_sha256: fileHash(manifestPath),
      execution_profile_path: rel(base, profilePath),
      execution_profile_sha256: fileHash(profilePath),
      case_workbook_sha256: profile.case_workbook_sha256,
      suite: profile.suite,
      targets: profile.targets,
      environment: Object.fromEntries(
        ["name", "kind", "build"].map((k) => [k, profile.environments[0][k]]),
      ),
      environments: clone(profile.environments),
      invocation_id: path.basename(path.dirname(receiptPath)),
      started_at: receipt.started_at,
      finished_at: receipt.finished_at,
    },
    candidate = { schema_version: "1.4", run, results: [] };
  let outcomes = {},
    events = [];
  try {
    outcomes = nativeTests(
      receiptFile(base, receipt, "report"),
      receipt.report_format,
    );
  } catch {}
  try {
    events = readEvents(receiptFile(base, receipt, "observations"));
  } catch {}
  const runErrors = nativeRunErrors(receipt, outcomes);
  for (const [c, target, auto] of selectedPairs(
    m,
    profile.suite,
    profile.targets,
  )) {
    const binding = receipt.bindings.find(
        (b) => b.case_id === c.id && b.target_id === target,
      ),
      r = {
        case_id: c.id,
        target_id: target,
        status: "blocked",
        attempts: binding ? 1 : 0,
        tool: receipt.runner,
        assertions: [],
        evidence: [],
        blocker: "No mapped native test or complete runner evidence.",
      };
    if (auto.feasibility === "manual")
      Object.assign(r, {
        status: "not-run",
        attempts: 0,
        blocker: "manual-only case",
      });
    else if (!binding && profile.approval && !approved(profile, c.id, target))
      Object.assign(r, {
        status: "not-run",
        blocker: "Outside confirmed Skills scope",
      });
    else if (!binding)
      r.blocker =
        profile.case_readiness.find(
          (r) => r.case_id === c.id && r.target_id === target,
        )?.reason ||
        "Ready case not mapped in this invocation; retained for run summary.";
    if (binding) {
      const life = lifecycleFor(receipt, events, binding),
        issues = [...life.errors, ...runErrors];
      r.lifecycle = life.records;
      r.native_test = {
        receipt_path: rel(base, receiptPath),
        receipt_sha256: fileHash(receiptPath),
        asset: binding.asset,
        test_id: binding.test_id,
        route: binding.route,
      };
      for (const planned of c.assertions.filter((a) =>
        a.target_ids.includes(target),
      )) {
        const a = {
          assertion_id: planned.id,
          description: planned.description,
          expected: planned.expected,
          actual: "",
          status: "not-evaluated",
          observations: [],
          evidence_refs: [],
          reason: "Missing or inconsistent native observations.",
        };
        for (const [i, e] of events.entries()) {
          if (
            !e ||
            !["case_id", "target_id", "assertion_id", "test_id"].every(
              (k) =>
                e[k] ===
                {
                  case_id: c.id,
                  target_id: target,
                  assertion_id: planned.id,
                  test_id: binding.test_id,
                }[k],
            ) ||
            !["before", "after"].includes(e.phase)
          )
            continue;
          const id = "EV-NATIVE-" + (i + 1),
            wrapper = {
              ...Object.fromEntries(
                [
                  "run_id",
                  "case_id",
                  "target_id",
                  "attempt",
                  "subject",
                  "location",
                  "captured_at",
                ].map((k) => [k, e[k] ?? null]),
              ),
              format: "wewo-qa-native-observation/1",
              tool: receipt.runner,
              raw: e.value ?? null,
              native: {
                receipt_path: rel(base, receiptPath),
                receipt_sha256: fileHash(receiptPath),
                line: i + 1,
                phase: e.phase,
              },
            },
            p = path.join(
              path.dirname(receiptPath),
              "observation-" + (i + 1) + ".json",
            );
          writeJson(p, wrapper);
          if (!r.evidence.some((e) => e.id === id))
            r.evidence.push({
              id,
              type: "tool-output",
              description: "Runner-produced observed value",
              path: rel(base, p),
              sha256: fileHash(p),
            });
          a.evidence_refs.push(id);
          a.observations.push({
            attempt: e.attempt ?? 1,
            phase: e.phase,
            evidence_id: id,
            pointer: "/raw",
          });
          for (const [index, attachment] of (e.attachments ?? []).entries()) {
            const attached = safePath(
              path.dirname(receiptPath),
              attachment.path,
            );
            if (!existsFile(attached)) continue;
            const aid = id + "-ATT-" + index;
            r.evidence.push({
              id: aid,
              type: attachment.type,
              description: attachment.description,
              path: rel(base, attached),
              sha256: fileHash(attached),
            });
            a.evidence_refs.push(aid);
          }
        }
        try {
          if (!life.prepared)
            error("Environment or preparation was not verified.");
          const verdicts = evaluateObservations(
              a,
              planned,
              byId(r.evidence),
              run,
              r,
              base,
              { fillActual: true },
            ),
            types = r.evidence
              .filter((e) => a.evidence_refs.includes(e.id))
              .map((e) => e.type);
          if (
            planned.check.kind === "evidence-review" ||
            difference(planned.required_evidence, types).length
          )
            error(
              "Requires additional original visual/native evidence and explicit review.",
            );
          a.status = verdicts.every(Boolean) ? "passed" : "failed";
          delete a.reason;
        } catch (e) {
          a.status = "not-evaluated";
          a.reason = e.message;
        }
        r.assertions.push(a);
      }
      const statuses = outcomes[binding.test_id] ?? [];
      if (
        difference(
          auto.required_evidence,
          r.evidence.map((e) => e.type),
        ).length
      )
        issues.push("Missing required case-level evidence.");
      if (r.assertions.some((a) => a.status === "failed")) {
        r.status = "failed";
        r.failure_reason =
          "Runner-produced value differs from the requirement-derived expected result.";
        delete r.blocker;
      } else if (
        equal(statuses, ["passed"]) &&
        r.assertions.length &&
        r.assertions.every((a) => a.status === "passed") &&
        !receipt.timeout &&
        !issues.length
      ) {
        r.status = "passed";
        delete r.blocker;
      } else
        r.blocker =
          issues.join("; ") ||
          "Native status " +
            JSON.stringify(statuses) +
            "; incomplete checks, skipped test, startup/test defect, or ambiguous retries.";
    }
    r.observed = r.assertions
      .filter((a) => a.actual)
      .map((a) => a.assertion_id + ": " + a.actual)
      .join("; ");
    candidate.results.push(r);
  }
  return candidate;
}
async function runProcess(argv, workspace, env, stdout, stderr, timeout) {
  return new Promise((resolve) => {
    let child,
      done = false,
      timer;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.off("SIGINT", interrupt);
      resolve(r);
    };
    const interrupt = () => {
      child?.kill();
      finish({ exit_code: -1, timeout: false, interruption: "SIGINT" });
    };
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: workspace,
        env,
        stdio: ["ignore", stdout, stderr],
        windowsHide: true,
        shell: false,
      });
    } catch (e) {
      finish({ exit_code: -1, timeout: false, startup_error: e.message });
      return;
    }
    process.once("SIGINT", interrupt);
    child.once("error", (e) =>
      finish({ exit_code: -1, timeout: false, startup_error: e.message }),
    );
    let timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout * 1000);
    child.once("close", (code, signal) =>
      finish({
        exit_code: code ?? -1,
        timeout: timedOut,
        ...(signal && !timedOut ? { interruption: signal } : {}),
      }),
    );
  });
}
export async function execute(
  plan,
  manifestPath,
  profilePath,
  environment = null,
  { timeout = 600 } = {},
) {
  fail(schemaErrors(plan, path.join(EXEC_SCHEMA, "native-plan.schema.json")));
  if (!Number.isInteger(timeout) || timeout < 1)
    error("timeout must be positive");
  const { profile, manifest: m } = await validateProfileFile(
    profilePath,
    manifestPath,
  );
  if (
    plan.manifest_sha256 !== fileHash(manifestPath) ||
    plan.profile_sha256 !== fileHash(profilePath)
  )
    error("native plan baseline is stale");
  await verifyApproval(m, manifestPath, profile, profilePath);
  if (profile.schema_version !== "1.2")
    error("new execution requires profile 1.2 discovery");
  if (
    environment &&
    (profile.environments.length !== 1 ||
      ["name", "kind", "build"].some(
        (k) => environment[k] !== profile.environments[0][k],
      ))
  )
    error("external environment differs from the frozen profile");
  const workspace = fs.realpathSync(plan.workspace),
    base = path.dirname(path.resolve(profilePath)),
    runId = path.basename(base);
  if (!fs.statSync(workspace).isDirectory() || !plan.argv.length)
    error("native plan requires a test workspace, runner and explicit argv");
  const pairs = selectedPairs(m, profile.suite, profile.targets).map(
      ([c, t]) => c.id + "/" + t,
    ),
    cases = byId(m.cases),
    seen = new Set(),
    assets = new Map(),
    previous = {};
  const direct = directInvocations(base);
  if (direct.length) {
    await aggregate(manifestPath, profilePath);
    const directPairs = direct.flatMap(([, d]) =>
      d.results
        .filter((r) => r.attempts)
        .map((r) => r.case_id + "/" + r.target_id),
    );
    if (
      plan.bindings.some((b) =>
        directPairs.includes(b.case_id + "/" + b.target_id),
      )
    )
      error(
        "changing direct/scripted execution for the same case requires a new linked run",
      );
  }
  for (const saved of invocationReceipts(base)) {
    const receipt = loadJson(saved);
    if (receipt.profile_sha256 !== fileHash(profilePath))
      error("profile changed after execution; preserve it and start a new run");
    for (const b of receipt.bindings) {
      const key = b.case_id + "/" + b.target_id;
      if (
        !previous[key] ||
        timestamp(receipt.finished_at) > timestamp(previous[key].finished)
      )
        previous[key] = {
          finished: receipt.finished_at,
          sha: fileHash(saved),
          binding: b,
        };
    }
  }
  function asset(relative, hash) {
    const p = safePath(workspace, relative);
    if (!existsFile(p) || fileHash(p) !== hash)
      error("test/support asset escapes workspace, is absent, or changed");
    assets.set(p, p);
  }
  for (const s of plan.support_files) asset(s.path, s.sha256);
  for (const b of plan.bindings) {
    const key = b.case_id + "/" + b.target_id;
    if (!approved(profile, b.case_id, b.target_id))
      error("native binding outside tester confirmation");
    if (!pairs.includes(key) || seen.has(key))
      error("native plan contains unexpected or duplicate case-target binding");
    seen.add(key);
    const c = cases[b.case_id],
      ready = requireReady(profile, b.case_id, b.target_id);
    if (b.route !== ready.route)
      error("execution route differs from the reviewed evidence surface");
    if (previous[key]) {
      if (b.rerun?.previous_receipt_sha256 !== previous[key].sha)
        error(
          "repeat requires a link to the latest invocation, reason and reset evidence",
        );
      if (
        b.rerun?.kind === "retry" &&
        previous[key].binding.rerun?.kind === "retry"
      )
        error(
          "one controlled retry allowed; investigate before further execution",
        );
    } else if (b.rerun)
      error("rerun references no previous attempt in this run");
    if (
      c.automation.find((a) => a.target_id === b.target_id).feasibility ===
      "manual"
    )
      error("manual-only case cannot have generated automation");
    if (c.safety.requires_confirmation && !b.authorization_ref)
      error(
        "consequential test needs the existing explicit authorization reference",
      );
    if (
      !sameSet(
        b.assertion_ids,
        c.assertions
          .filter((a) => a.target_ids.includes(b.target_id))
          .map((a) => a.id),
      )
    )
      error("native test mapping must cover exactly the planned assertions");
    if (
      difference(
        pairRequirements(profile, c, b.target_id),
        profile.bindings
          .filter((b) => b.status === "resolved")
          .map((b) => b.requirement_id),
      ).length
    )
      error("native plan contains an unresolved execution prerequisite");
    asset(b.asset, b.asset_sha256);
  }
  if (!seen.size) error("no executable mapped cases; do not start a runner");
  if (
    unique(plan.bindings.map((b) => b.test_id)).length !== plan.bindings.length
  )
    error("each case-target needs an unambiguous native test identifier");
  const invocation = path.join(base, "native", uuid());
  fs.mkdirSync(invocation, { recursive: true });
  const report = path.join(
      invocation,
      plan.report_format === "junit" ? "report.xml" : "report.json",
    ),
    observations = path.join(invocation, "observations.jsonl"),
    env = {
      ...process.env,
      WEWO_QA_RUN_ID: runId,
      WEWO_QA_OBSERVATIONS_FILE: observations,
      WEWO_QA_REPORT_FILE: report,
      WEWO_QA_PROFILE_FILE: profilePath,
    },
    argv = plan.argv.map((arg) =>
      arg
        .replaceAll("{report}", report)
        .replaceAll("{output_dir}", invocation)
        .replaceAll("{observations}", observations),
    ),
    receipt = {
      format: "wewo-qa-native-run/2",
      run_id: runId,
      runner: plan.runner,
      argv,
      workspace,
      environments: clone(profile.environments),
      manifest_sha256: fileHash(manifestPath),
      profile_sha256: fileHash(profilePath),
      bindings: clone(plan.bindings),
      report_format: plan.report_format,
      started_at: now(),
      status: "running",
      assets: [],
    };
  for (const asset of assets.values()) {
    const frozen = path.join(
      invocation,
      "assets",
      path.relative(workspace, asset),
    );
    fs.mkdirSync(path.dirname(frozen), { recursive: true });
    fs.copyFileSync(asset, frozen);
    receipt.assets.push({
      path: rel(workspace, asset),
      sha256: fileHash(frozen),
      evidence_path: rel(base, frozen),
    });
  }
  const receiptPath = path.join(invocation, "receipt.json");
  writeJson(receiptPath, receipt);
  const out = fs.openSync(path.join(invocation, "stdout.log"), "w"),
    err = fs.openSync(path.join(invocation, "stderr.log"), "w");
  try {
    Object.assign(
      receipt,
      await runProcess(argv, workspace, env, out, err, timeout),
    );
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
  receipt.status = receipt.interruption ? "interrupted" : "finished";
  receipt.finished_at = now();
  receipt.asset_changes = receipt.assets
    .filter(
      (a) =>
        !existsFile(path.join(workspace, a.path)) ||
        fileHash(path.join(workspace, a.path)) !== a.sha256,
    )
    .map((a) => a.path);
  for (const [field, p] of [
    ["report", report],
    ["observations", observations],
    ["stdout", path.join(invocation, "stdout.log")],
    ["stderr", path.join(invocation, "stderr.log")],
    ["human_report", path.join(invocation, "html-report/index.html")],
  ])
    if (existsFile(p))
      receipt[field] = { path: rel(base, p), sha256: fileHash(p) };
  writeJson(receiptPath, receipt);
  const results = collect(receiptPath, m, manifestPath, profile, profilePath),
    output = path.join(
      base,
      "execution-results." + path.basename(invocation) + ".json",
    );
  writeJson(output, results);
  await validateResultsFile(output, manifestPath);
  return output;
}
