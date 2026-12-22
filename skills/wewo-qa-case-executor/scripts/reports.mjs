import { approved } from "./assignment.mjs";
import { pointLookup } from "../../../tooling/runtime/assessment.mjs";
import fs from "node:fs";
import path from "node:path";
import {
  ValidationFailure,
  clone,
  equal,
  sameSet,
  difference,
  byId,
  loadJson,
  sha256,
  fileHash,
  existsFile,
  timestamp,
  pyJson,
} from "../../../tooling/runtime/core.mjs";
import {
  ExcelJS,
  workbookBytes,
  wrappedLines,
} from "../../../tooling/runtime/office.mjs";
import {
  translator,
  outputLanguage,
} from "../../wewo-qa-case-designer/scripts/labels.mjs";
import {
  validateProfileFile,
  validateResultsFile,
} from "../../../tooling/runtime/validation.mjs";
import {
  selectedPairs,
  isExternal,
  blockedInputItems,
  preparationErrors,
} from "./execution.mjs";
import {
  evaluateObservations,
  directExecutionIssues,
} from "./observations.mjs";
import {
  invocationReceipts,
  receiptFile,
  nativeTests,
  nativeRunErrors,
  lifecycleFor,
  readEvents,
} from "./native.mjs";
const error = (s) => {
  throw new ValidationFailure([s]);
};
const pair = (r) => r.case_id + "/" + r.target_id;
export function directInvocations(base) {
  const found = [];
  for (const name of fs
    .readdirSync(base)
    .filter((n) => /^execution-results\..+\.json$/u.test(n))
    .sort()) {
    const p = path.join(base, name);
    if (name.endsWith(".judged.json")) {
      if (!existsFile(path.join(base, name.replace(".judged.json", ".json"))))
        error("judged invocation has no original results: " + name);
      continue;
    }
    const d = loadJson(p),
      run = d.run ?? {},
      id = run.invocation_id ?? "";
    if (
      name !== "execution-results." + id + ".json" ||
      run.run_id !== path.basename(base)
    )
      error("result does not identify its actual invocation: " + name);
    if (run.execution_mode === "direct") {
      if (run.execution_status === "running")
        error(
          "unfinished direct invocation; preserve and recover original evidence: " +
            id,
        );
      found.push([p, d]);
    } else if (!existsFile(path.join(base, "native", id, "receipt.json")))
      error(
        "invocation has neither direct execution nor a native receipt: " + id,
      );
  }
  return found.sort(
    (a, b) =>
      timestamp(a[1].run.started_at) - timestamp(b[1].run.started_at) ||
      a[0].localeCompare(b[0]),
  );
}
export function judgmentInputs(data) {
  const original = clone(data);
  for (const r of original.results) {
    for (const key of ["status", "failure_reason", "blocker"]) delete r[key];
    for (const a of r.assertions)
      for (const key of ["actual", "status", "reason", "judgments"])
        delete a[key];
  }
  return original;
}
export function assetSignature(r, b) {
  const entries = r.bindings.map((b) => b.asset.replaceAll("\\", "/")),
    own = b.asset.replaceAll("\\", "/"),
    relevant = r.assets
      .filter((a) => a.path === own || !entries.includes(a.path))
      .map((a) => [a.path, a.sha256])
      .sort((a, b) => a[0].localeCompare(b[0]));
  return sha256(pyJson(relevant));
}
export async function aggregate(manifestPath, profilePath) {
  const { profile, manifest: m } = await validateProfileFile(
    profilePath,
    manifestPath,
  );
  if (profile.schema_version !== "1.2")
    error(
      "run aggregation requires profile 1.2; retain legacy reports as historical evidence",
    );
  const base = path.dirname(profilePath),
    sources = [],
    history = {},
    unexecuted = {},
    receipts = invocationReceipts(base),
    direct = directInvocations(base);
  let started = profile.collected_at,
    finished = profile.collected_at;
  for (const receiptPath of receipts) {
    const receipt = loadJson(receiptPath),
      id = path.basename(path.dirname(receiptPath)),
      raw = path.join(base, "execution-results." + id + ".json"),
      judged = path.join(base, "execution-results." + id + ".judged.json");
    if (!existsFile(raw))
      error(
        "invocation has no result file; recover its original evidence before summarizing: " +
          id,
      );
    const { results: original } = await validateResultsFile(raw, manifestPath),
      p = existsFile(judged) ? judged : raw,
      { results } = await validateResultsFile(p, manifestPath);
    if (!equal(judgmentInputs(original), judgmentInputs(results)))
      error("judged native result changed original observations or lifecycle");
    if (
      receipt.profile_sha256 !== fileHash(profilePath) ||
      receipt.manifest_sha256 !== fileHash(manifestPath)
    )
      error(
        "invocation belongs to a different frozen profile or case baseline",
      );
    if (
      results.run.invocation_id !== id ||
      results.run.run_id !== path.basename(base)
    )
      error("result does not identify its actual invocation");
    const digest = fileHash(receiptPath);
    if (!sources.length) started = receipt.started_at;
    if (!sources.length || timestamp(receipt.finished_at) > timestamp(finished))
      finished = receipt.finished_at;
    sources.push({
      invocation_id: id,
      receipt: path.relative(base, receiptPath).replaceAll("\\", "/"),
      receipt_sha256: digest,
      original: path.basename(raw),
      original_sha256: fileHash(raw),
      results: path.basename(p),
      results_sha256: fileHash(p),
    });
    for (const b of receipt.bindings) {
      const key = pair(b),
        r = results.results.find((r) => pair(r) === key);
      if (r.native_test?.receipt_sha256 !== digest)
        error("result replaced its original native execution mapping");
      const previous = (history[key] ??= []),
        rerun = b.rerun ?? {};
      if (
        previous.length &&
        rerun.previous_receipt_sha256 !== previous.at(-1).receipt_sha256
      )
        error("invocation history omits or mislinks an earlier attempt");
      if (!previous.length && Object.keys(rerun).length)
        error("rerun has no preserved initial attempt");
      previous.push({
        source: path.basename(p),
        receipt_sha256: digest,
        mode: "native",
        asset_signature: assetSignature(receipt, b),
        status: r.status,
        rerun,
        result: clone(r),
      });
    }
  }
  for (const [raw, original] of direct) {
    await validateResultsFile(raw, manifestPath);
    const judged = raw.replace(/\.json$/u, ".judged.json"),
      p = existsFile(judged) ? judged : raw,
      { results } = await validateResultsFile(p, manifestPath);
    if (!equal(judgmentInputs(original), judgmentInputs(results)))
      error(
        "judged direct result changed original actions, observations or lifecycle",
      );
    const run = results.run;
    if (!sources.length || timestamp(run.started_at) < timestamp(started))
      started = run.started_at;
    if (!sources.length || timestamp(run.finished_at) > timestamp(finished))
      finished = run.finished_at;
    const digest = fileHash(raw);
    sources.push({
      invocation_id: run.invocation_id,
      mode: "direct",
      original: path.basename(raw),
      original_sha256: digest,
      results: path.basename(p),
      results_sha256: fileHash(p),
    });
    for (const r of results.results) {
      const key = pair(r);
      if (!r.attempts) {
        unexecuted[key] = clone(r);
        continue;
      }
      const previous = (history[key] ??= []),
        rerun = r.direct_execution?.rerun ?? {};
      if (previous.length && previous.at(-1).mode !== "direct")
        error(
          "changing direct/scripted execution for the same case requires a new linked run",
        );
      if (
        previous.length &&
        rerun.previous_results_sha256 !== previous.at(-1).original_sha256
      )
        error("direct invocation history omits or mislinks an earlier attempt");
      if (!previous.length && Object.keys(rerun).length)
        error("direct rerun has no preserved initial attempt");
      if (
        rerun.kind === "retry" &&
        previous.some((a) => a.rerun.kind === "retry")
      )
        error(
          "only one controlled direct retry is allowed; retain the result and investigate",
        );
      previous.push({
        source: path.basename(p),
        original_sha256: digest,
        mode: "direct",
        asset_signature: "direct",
        status: r.status,
        rerun,
        result: { ...clone(r), execution_source: path.basename(p) },
      });
    }
  }
  const run = {
      run_id: path.basename(base),
      manifest_path: profile.manifest_path,
      manifest_sha256: fileHash(manifestPath),
      execution_profile_path: path.basename(profilePath),
      execution_profile_sha256: fileHash(profilePath),
      case_workbook_sha256: profile.case_workbook_sha256,
      suite: profile.suite,
      targets: profile.targets,
      environments: profile.environments,
      environment: Object.fromEntries(
        ["name", "kind", "build"].map((k) => [k, profile.environments[0][k]]),
      ),
      started_at: started,
      finished_at: finished,
      ...(profile.notes ? { notes: profile.notes } : {}),
    },
    presentation = [],
    pairs = [],
    historyRows = [];
  for (const [c, target, auto] of selectedPairs(
    m,
    profile.suite,
    profile.targets,
  )) {
    const attempts = history[c.id + "/" + target] ?? [];
    let r;
    if (attempts.length) {
      const latest = attempts.at(-1);
      r = clone(latest.result);
      const failures = attempts
        .slice(0, -1)
        .filter((a) => a.status === "failed");
      let note = "";
      if (r.status === "passed" && failures.length) {
        if (
          failures.some((a) => a.asset_signature === latest.asset_signature)
        ) {
          r.status = "flaky";
          note =
            "Equivalent execution/environment attempts include failure and pass; inspect all preserved evidence.";
        } else if (latest.rerun.kind !== "test-repair") {
          r.status = "blocked";
          note =
            "Earlier failure followed by changed test assets without a documented test repair.";
        } else
          note =
            "Current test revision passed after a documented test repair; original failures are retained. " +
            latest.rerun.reason;
      }
      if (note) {
        r.history_note = note;
        if (r.status === "blocked") r.blocker = note;
        else if (r.status === "flaky") r.failure_reason = note;
      }
      r.attempts = attempts.length;
    } else {
      const ready = profile.case_readiness.find(
        (r) => r.case_id === c.id && r.target_id === target,
      );
      r = unexecuted[c.id + "/" + target] ?? {
        case_id: c.id,
        target_id: target,
        status:
          auto.feasibility === "manual" || ready.status === "ready"
            ? "not-run"
            : "blocked",
        attempts: 0,
        tool: "",
        assertions: [],
        evidence: [],
        blocker:
          (auto.feasibility === "manual" ? "manual-only: " : "") +
          (ready.reason || "尚未执行；后续按本用例的准备条件继续。"),
      };
    }
    if (
      !r.attempts &&
      profile.approval &&
      !approved(profile, c.id, target) &&
      auto.feasibility !== "manual"
    ) {
      r.status = "not-run";
      r.blocker =
        outputLanguage(m) === "en"
          ? "Outside confirmed Skills scope"
          : "未纳入本次确认的 Skills 执行范围";
    }
    presentation.push(r);
    pairs.push({
      case_id: c.id,
      target_id: target,
      status: r.status,
      attempts: attempts.length,
      latest_source: attempts.at(-1)?.source ?? "",
      note: r.history_note ?? r.blocker ?? "",
    });
    attempts.forEach((a, i) =>
      historyRows.push({
        case_id: c.id,
        target_id: target,
        attempt: i + 1,
        status: a.status,
        source: a.source,
        kind: a.rerun.kind ?? "initial",
        reason: a.rerun.reason ?? "",
        reset_note: a.rerun.reset_note ?? "",
      }),
    );
  }
  return {
    summary: { format: "wewo-qa-run-summary/1", run, sources, pairs },
    view: {
      run,
      results: presentation,
      history: historyRows,
      readiness: clone(profile.case_readiness),
    },
    manifest: m,
  };
}
export async function loadSummary(p, manifestPath) {
  const result = await aggregate(
    manifestPath,
    path.join(path.dirname(p), "execution-profile.json"),
  );
  if (!equal(loadJson(p), result.summary))
    error(
      "run summary is stale or modified; regenerate it from every preserved invocation",
    );
  return { results: result.view, manifest: result.manifest };
}
export function judge(data, m, base) {
  const candidate = clone(data),
    cases = byId(m.cases);
  for (const r of candidate.results) {
    if (!r.attempts) continue;
    const c = cases[r.case_id];
    if (!c) error("unknown case in observations");
    if (preparationErrors(c, r.target_id).length)
      error("cannot judge unprepared execution metadata");
    const planned = byId(
        c.assertions.filter((a) => a.target_ids.includes(r.target_id)),
      ),
      evidence = byId(r.evidence),
      evaluated = [];
    for (const a of r.assertions) {
      if (a.status === "not-evaluated") continue;
      const original = planned[a.assertion_id];
      if (!original || a.expected !== original.expected)
        error("unknown assertion or changed frozen oracle");
      const vs = evaluateObservations(
        a,
        original,
        evidence,
        candidate.run,
        r,
        base,
        { fillActual: true },
      );
      a.status = vs.every(Boolean) ? "passed" : "failed";
      evaluated.push(vs);
    }
    const complete =
        evaluated.length === Object.keys(planned).length &&
        sameSet(
          r.assertions.map((a) => a.assertion_id),
          Object.keys(planned),
        ),
      passed = complete
        ? Array.from({ length: r.attempts }, (_, i) =>
            evaluated.every((v) => v[i]),
          )
        : [];
    if (passed.length && passed.some(Boolean) && !passed.every(Boolean))
      Object.assign(r, {
        status: "flaky",
        failure_reason:
          "Preserved equivalent attempts include both passing and failing outcomes; investigate cause.",
      });
    else if (r.assertions.some((a) => a.status === "failed"))
      Object.assign(r, {
        status: "failed",
        failure_reason:
          "Preserved UI observation differs from the frozen check; inspect linked evidence.",
      });
    else if (complete && passed.every(Boolean)) {
      const blockers = [],
        auto = c.automation.find((a) => a.target_id === r.target_id);
      if (
        difference(
          auto.required_evidence,
          r.evidence.map((e) => e.type),
        ).length
      )
        blockers.push("Missing required case-level evidence.");
      if (r.direct_execution)
        blockers.push(...directExecutionIssues(r, c, candidate.run, base));
      if (r.native_test) {
        const receipt = loadJson(
            path.resolve(base, r.native_test.receipt_path),
          ),
          outcomes = nativeTests(
            receiptFile(base, receipt, "report"),
            receipt.report_format,
          );
        blockers.push(...nativeRunErrors(receipt, outcomes));
        if (
          !equal(outcomes[r.native_test.test_id] ?? [], ["passed"]) ||
          receipt.timeout
        )
          blockers.push("Native runner did not pass this case.");
        if (receipt.format === "wewo-qa-native-run/2")
          blockers.push(
            ...lifecycleFor(
              receipt,
              readEvents(receiptFile(base, receipt, "observations")),
              receipt.bindings.find((b) => pair(b) === pair(r)),
            ).errors,
          );
      }
      if (blockers.length)
        Object.assign(r, { status: "blocked", blocker: blockers.join("; ") });
      else {
        r.status = "passed";
        delete r.failure_reason;
        delete r.blocker;
      }
    } else
      Object.assign(r, {
        status: "blocked",
        blocker:
          r.blocker ?? "Required checks were interrupted or not evaluated.",
      });
  }
  return candidate;
}
export const STATUS_LABELS = {
  passed: "通过",
  failed: "失败",
  blocked: "阻塞",
  flaky: "不稳定",
  "not-run": "未执行",
  "not-evaluated": "未检查",
};
export function automaticGate(d, m) {
  const cases = byId(m.cases),
    relevant = d.results.filter(
      (r) =>
        cases[r.case_id].automation.find((a) => a.target_id === r.target_id)
          ?.feasibility !== "manual",
    );
  if (
    relevant.some(
      (r) => preparationErrors(cases[r.case_id], r.target_id).length,
    )
  )
    return "INCOMPLETE";
  if (relevant.some((r) => r.status === "failed")) return "FAILED";
  if (m.intake && blockedInputItems(m, d.run.suite, d.run.targets).length)
    return "INCOMPLETE";
  if (!relevant.length) return "NO_AUTOMATABLE_CASES";
  if (relevant.some((r) => r.status !== "passed")) return "INCOMPLETE";
  if (relevant.some((r) => !r.native_test && !r.direct_execution))
    return "NO_CODE_EXECUTION";
  return "PASSED";
}

// One business case per row; detailed receipts remain the authoritative evidence.
export function businessResults(d, m) {
  const rows = [];
  for (const c of m.cases.filter((c) =>
    c.suite_membership.includes(d.run.suite),
  )) {
    const targets = c.applicable_targets.filter((t) =>
      d.run.targets.includes(t),
    );
    if (!targets.length) continue;
    const parts = targets.map((t) =>
      d.results.find((r) => r.case_id === c.id && r.target_id === t),
    );
    const attempted = parts.some((r) => r?.attempts > 0);
    const checked = parts.some(
      (r) =>
        r?.status === "passed" ||
        r?.assertions.some((a) => a.status !== "not-evaluated"),
    );
    const status = parts.some((r) => r?.status === "failed")
      ? "failed"
      : parts.some((r) => r?.status === "flaky")
        ? "flaky"
        : parts.every((r) => r?.status === "passed")
          ? "passed"
          : checked
            ? "partial"
            : parts.some((r) => r?.status === "blocked")
              ? "blocked"
              : "not-run";
    rows.push({
      case: c,
      parts: parts.filter(Boolean),
      targets,
      status,
      attempted,
    });
  }
  return rows;
}
export async function renderReport(
  d,
  m,
  { resultsDir = null, reportDir = null, assignment = null } = {},
) {
  const en = outputLanguage(m) === "en",
    t = (zh, english) => (en ? english : zh),
    book = new ExcelJS.Workbook(),
    rows = businessResults(d, m),
    blocked = blockedInputItems(m, d.run.suite, d.run.targets),
    counts = Object.fromEntries(
      ["passed", "failed", "flaky", "partial", "blocked", "not-run"].map(
        (s) => [s, rows.filter((r) => r.status === s).length],
      ),
    );
  counts.blocked += blocked.length;
  const labels = {
    passed: t("通过", "Passed"),
    failed: t("发现问题", "Failed"),
    flaky: t("结果不稳定", "Inconsistent"),
    partial: t("部分完成", "Partly checked"),
    blocked: t("暂不能测", "Blocked"),
    "not-run": t("未执行", "Not run"),
  };
  const displayId = (c) =>
    m.intake?.items.find((i) => i.case_id === c.id)?.original_id || c.id;
  const targetName = (id) =>
    m.project.targets.find((x) => x.id === id)?.name || id;
  const distinct = (values) => [...new Set(values.filter(Boolean))].join("\n");
  const link = (p) =>
    resultsDir && reportDir
      ? path
          .relative(reportDir, path.resolve(resultsDir, p))
          .replaceAll("\\", "/")
      : p;
  const evidenceLink = (parts) => {
    const evidence = parts.flatMap((r) => r.evidence ?? []);
    const item = evidence.find((e) => e.type === "screenshot") || evidence[0];
    const source =
      item?.path || parts.find((r) => r.execution_source)?.execution_source;
    return source
      ? { text: t("查看证据", "View evidence"), hyperlink: link(source) }
      : "";
  };
  const manual =
    assignment?.assigned.filter((x) => x.method === "manual") ?? [];
  const issues = [];
  for (const row of rows)
    for (const r of row.parts) {
      const c = row.case;
      for (const a of r.assertions.filter((a) => a.status === "failed")) {
        const planned = c.assertions.find((x) => x.id === a.assertion_id);
        issues.push([
          t("产品问题", "Product mismatch"),
          displayId(c),
          c.title,
          c.steps.map((s, i) => i + 1 + ". " + s.action).join("\n"),
          planned?.expected || a.expected,
          a.judgments?.findLast((j) => j.status === "failed")?.reason ||
            r.failure_reason ||
            r.observed ||
            a.actual,
          evidenceLink([
            {
              ...r,
              evidence: r.evidence.filter((e) =>
                a.evidence_refs.includes(e.id),
              ),
            },
          ]),
        ]);
      }
      if (r.status !== "passed" && r.status !== "failed")
        issues.push([
          labels[r.status] || labels.partial,
          displayId(c),
          c.title,
          targetName(r.target_id),
          t("完成该用例的全部检查", "Complete all required checks"),
          distinct([r.blocker, r.history_note, r.failure_reason]) ||
            t("尚无完整的执行结果", "No complete execution result yet"),
          evidenceLink([r]),
        ]);
      for (const e of r.lifecycle ?? [])
        if (e.phase === "cleanup" && e.status === "failed")
          issues.push([
            t("数据清理未完成", "Cleanup failed"),
            displayId(c),
            c.title,
            c.safety.cleanup_steps.join("\n"),
            t("恢复测试数据", "Restore test data"),
            e.detail,
            evidenceLink([r]),
          ]);
    }
  for (const i of blocked)
    issues.push([
      labels.blocked,
      i.original_id || i.id,
      i.title,
      "",
      t("补齐用例信息", "Resolve case input"),
      i.reason,
      "",
    ]);
  const headers = [
    t("用例编号", "Case ID"),
    t("业务场景", "Scenario"),
    t("结果", "Result"),
    t("实际情况", "What happened"),
    t("未完成项或下一步", "Remaining work / next action"),
    t("证据", "Evidence"),
  ];
  const rank = {
    failed: 0,
    flaky: 1,
    partial: 2,
    passed: 3,
    blocked: 4,
    "not-run": 5,
  };
  rows.sort(
    (a, b) =>
      (a.attempted ? rank[a.status] : 6) - (b.attempted ? rank[b.status] : 6) ||
      a.case.id.localeCompare(b.case.id),
  );
  const pointStatuses = new Map(),
    pointsFor = pointLookup(m);
  const pointSummary = (row) => {
    const points = pointsFor(row.case);
    if (!m.tree && !points[0]?.source_ref) return [];
    return points.map((p) => {
      const checks = row.targets.flatMap((target) => {
        const part = row.parts.find((r) => r.target_id === target);
        return p.assertion_ids
          .filter((id) =>
            row.case.assertions.some(
              (a) => a.id === id && a.target_ids.includes(target),
            ),
          )
          .map(
            (id) => part?.assertions.find((a) => a.assertion_id === id)?.status,
          );
      });
      const status = checks.includes("failed")
        ? "failed"
        : checks.length && checks.every((s) => s === "passed")
          ? "passed"
          : checks.some((s) => s === "passed")
            ? "partial"
            : "not-run";
      if (!pointStatuses.has(p.id)) pointStatuses.set(p.id, []);
      pointStatuses.get(p.id).push(status);
      return p.id + "  " + labels[status] + "  " + p.title;
    });
  };
  const values = rows.map((row) => [
    displayId(row.case),
    row.case.title,
    labels[row.status],
    distinct([
      ...row.parts.map(
        (r) =>
          targetName(r.target_id) +
          ": " +
          (r.observed || labels[r.status] || r.status),
      ),
      ...pointSummary(row),
    ]),
    distinct(
      row.parts.flatMap((r) => [
        r.failure_reason === r.observed ? "" : r.failure_reason,
        r.blocker,
        r.history_note,
        ...r.assertions
          .filter((a) => a.status === "not-evaluated")
          .map((a) => a.reason),
      ]),
    ) || "—",
    evidenceLink(row.parts),
  ]);
  for (const i of blocked)
    values.push([
      i.original_id || i.id,
      i.title,
      labels.blocked,
      "",
      i.reason,
      "",
    ]);
  for (const a of manual) {
    const status = labels[a.manual_result ?? "not-run"];
    const label =
      t("人工回填", "Tester entry") +
      " / " +
      (a.target_id ? targetName(a.target_id) : t("人工范围", "Human scope"));
    const line = [a.case_id, a.title, label + "  " + status, a.note, "", ""];
    if (a.excluded) values.push(line);
    else {
      const index = rows.findIndex((r) => r.case.id === a.case_id);
      values[index][3] = distinct([values[index][3], line[2], a.note]);
    }
    if (["failed", "blocked"].includes(a.manual_result))
      issues.push([label, a.case_id, a.title, "", status, a.note, ""]);
  }
  const tr = translator(outputLanguage(m));
  const sheet = tr.addTable(
    book,
    t("执行结果", "Execution Results"),
    headers,
    values,
    Object.fromEntries(headers.map((h, i) => [h, [22, 32, 14, 50, 48, 14][i]])),
  );
  const summary = [
    [m.project.name],
    [
      t("范围", "Scope"),
      t(
        { smoke: "冒烟", regression: "回归", full: "全量" }[d.run.suite],
        d.run.suite,
      ),
      t("用例数", "Cases"),
      rows.length + blocked.length,
      t("已尝试", "Attempted"),
      rows.filter((r) => r.attempted).length,
    ],
    [
      t("通过", "Passed"),
      counts.passed,
      t("发现问题", "Failed"),
      counts.failed,
      t("部分完成", "Partly checked"),
      counts.partial,
    ],
    [
      t("暂不能测", "Blocked"),
      counts.blocked,
      t("未执行", "Not run"),
      counts["not-run"],
      t("结果不稳定", "Inconsistent"),
      counts.flaky,
    ],
    [
      t("环境与版本", "Environment / build"),
      distinct(
        (d.run.environments ?? [d.run.environment]).map(
          (e) =>
            (e.name || targetName(e.target_id)) +
            " / " +
            (e.build || t("环境尚未核实", "Environment not verified")),
        ),
      ),
    ],
    [
      t("执行时间", "Execution time"),
      d.run.started_at + " — " + d.run.finished_at,
    ],
    [
      t("说明", "Note"),
      t(
        "部分完成不计通过。未开始的用例已折叠，可点左侧 + 展开；详细记录和历史结果见证据目录。",
        "Partly checked is not passed. Never-started cases are folded; expand the + outline to view them. Detailed records and history remain in the evidence folder.",
      ),
    ],
    [
      t("覆盖范围", "Coverage"),
      isExternal(m)
        ? t(
            "仅针对提供的用例，未证明需求全覆盖。",
            "Only supplied cases; not proof of complete requirement coverage.",
          )
        : t(
            "按当前确认的用例范围统计；未执行项仍保留在清单中。",
            "Counts follow the reviewed case scope; never-started cases remain in the inventory.",
          ),
    ],
  ];
  if (pointStatuses.size) {
    const statuses = [...pointStatuses.values()];
    summary[7][1] +=
      " " +
      t("测试点核对（通过 / 总数）", "Point checks (passed / total) ") +
      statuses.filter((xs) => xs.every((x) => x === "passed")).length +
      " / " +
      statuses.length;
  }
  if (manual.length)
    summary[6][1] =
      t(
        "统计只计 Skills。人工回填单列说明，已回填 ",
        "Counts cover Skills only. Separate tester entries received ",
      ) +
      manual.filter((a) => a.manual_result && a.manual_result !== "not-run")
        .length +
      " / " +
      manual.length;
  values.forEach((v, i) => {
    if (v[5]?.hyperlink) sheet.getCell(i + 2, 6).value = v[5];
  });
  sheet.spliceRows(1, 0, ...summary);
  sheet.mergeCells("A1:F1");
  for (const row of [5, 6, 7, 8]) sheet.mergeCells(row, 2, row, 6);
  const headerRow = summary.length + 1;
  rows.forEach((r, i) => {
    if (
      !r.attempted &&
      !manual.some((a) => !a.excluded && a.case_id === r.case.id)
    ) {
      const row = sheet.getRow(headerRow + i + 1);
      row.outlineLevel = 1;
      row.hidden = true;
    }
  });
  sheet.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: sheet.rowCount, column: headers.length },
  };
  sheet.views = [{ state: "frozen", ySplit: headerRow }];
  for (let i = 1; i <= summary.length; i++) {
    const lines = i >= 5 ? wrappedLines(summary[i - 1][1], 158) : 1;
    sheet.getRow(i).height = Math.max(24, lines * 16 + 8);
    sheet.getRow(i).font = { name: "Calibri", size: 11, bold: i === 1 };
    sheet.getRow(i).alignment = { vertical: "middle", wrapText: true };
  }
  const ih = [
    t("问题类型", "Type"),
    t("用例编号", "Case ID"),
    t("业务场景", "Scenario"),
    t("复现步骤或受阻位置", "Steps / blocked at"),
    t("应该怎样", "Expected"),
    t("实际怎样或需要补充什么", "Actual / required action"),
    t("证据", "Evidence"),
  ];
  const grouped = new Map();
  for (const issue of issues) {
    // Only identical explanations are grouped. This does not infer a product root cause.
    if (issue[0] === labels["not-run"]) continue;
    const key = JSON.stringify(
      issue[0] === labels.blocked
        ? [issue[0], issue[3], issue[4], issue[5]]
        : issue,
    );
    if (!grouped.has(key)) grouped.set(key, [...issue]);
    else {
      const row = grouped.get(key);
      row[1] = distinct([row[1], issue[1]]);
      row[2] = t(
        "多个用例受同一条件影响；完整清单见执行结果。",
        "Several cases share this prerequisite; see Execution Results.",
      );
    }
  }
  const issueRows = [...grouped.values()].map((row) => {
    const ids = row[1].split("\n");
    if (ids.length > 4)
      row[1] =
        ids.slice(0, 3).join("\n") +
        t(
          "\n等 " + ids.length + " 条，完整清单见执行结果",
          "\n" + ids.length + " cases; see Execution Results for the full list",
        );
    return row;
  });
  const issueSheet = tr.addTable(
    book,
    t("问题清单", "Issues"),
    ih,
    issueRows,
    Object.fromEntries(ih.map((h, i) => [h, [15, 22, 28, 40, 38, 52, 12][i]])),
  );
  issueRows.forEach((v, i) => {
    if (v[6]?.hyperlink) issueSheet.getCell(i + 2, 7).value = v[6];
  });
  for (const ws of book.worksheets)
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        if (cell.hyperlink)
          cell.font = {
            name: "Calibri",
            size: 11,
            color: { argb: "FF0563C1" },
            underline: true,
          };
      }),
    );
  return workbookBytes(book);
}

// Aggregate compatible batches automatically; changed baselines/builds stay separate.
export async function aggregateTask(manifestPath, profilePath) {
  const p = loadJson(profilePath),
    root = path.dirname(path.dirname(profilePath)),
    views = [],
    sources = [],
    separated = [];
  const compatibleEnvironment = (envs) =>
    envs.every((old) => {
      if (!old.verified) return true;
      const current = p.environments.find((e) => e.target_id === old.target_id);
      return (
        current?.verified &&
        ["kind", "entry", "build"].every((k) => old[k] === current[k])
      );
    });
  for (const entry of fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const pp = path.join(root, entry.name, "execution-profile.json");
    if (!existsFile(pp)) continue;
    const prior = loadJson(pp);
    if (
      prior.manifest_sha256 !== p.manifest_sha256 ||
      prior.case_workbook_sha256 !== p.case_workbook_sha256 ||
      prior.suite !== p.suite ||
      !sameSet(prior.targets, p.targets) ||
      !compatibleEnvironment(prior.environments ?? [])
    ) {
      separated.push({
        run: entry.name,
        reason:
          "Different case baseline, suite, targets or deployed build; not merged.",
      });
      continue;
    }
    const ownManifest = path.resolve(path.dirname(pp), prior.manifest_path);
    const result = await aggregate(ownManifest, pp);
    // Rebase evidence paths once so the task view can link every original batch.
    const prefix = entry.name + "/";
    for (const r of result.view.results) {
      r.evidence.forEach((e) => (e.path = prefix + e.path));
      if (r.execution_source) r.execution_source = prefix + r.execution_source;
    }
    result.view.history.forEach((h) => (h.source = prefix + h.source));
    sources.push({
      profile: prefix + "execution-profile.json",
      profile_sha256: fileHash(pp),
      summary: result.summary,
    });
    views.push(result.view);
  }
  if (!views.length) error("no compatible execution batches");
  views.sort(
    (a, b) =>
      timestamp(a.run.finished_at) - timestamp(b.run.finished_at) ||
      a.run.run_id.localeCompare(b.run.run_id),
  );
  const m = loadJson(manifestPath),
    latest = views.at(-1),
    history = views.flatMap((v) => v.history),
    results = [];
  for (const [c, target] of selectedPairs(m, p.suite, p.targets)) {
    const all = views.map((v) =>
      v.results.find((r) => r.case_id === c.id && r.target_id === target),
    );
    const attempts = all.filter((r) => r.attempts > 0),
      r = clone(attempts.at(-1) ?? all.at(-1));
    if (
      r.status === "passed" &&
      attempts.some((a) => ["failed", "flaky"].includes(a.status))
    ) {
      r.status = "flaky";
      r.history_note =
        "同一版本的此前执行曾失败，本次通过；请核对失败历史，未计为稳定通过。";
    }
    r.attempts = attempts.reduce((n, a) => n + a.attempts, 0);
    results.push(r);
  }
  const run = {
      ...latest.run,
      run_id: "task",
      started_at: views
        .map((v) => v.run.started_at)
        .sort((a, b) => timestamp(a) - timestamp(b))[0],
    },
    view = { run, results, history };
  const business = businessResults(view, m),
    inputBlocked = blockedInputItems(m, p.suite, p.targets),
    progress = {
      selected: business.length + inputBlocked.length,
      attempted: business.filter((r) => r.attempted).length,
      passed: business.filter((r) => r.status === "passed").length,
      failed: business.filter((r) => r.status === "failed").length,
      partial: business.filter((r) => r.status === "partial").length,
      remaining:
        business.filter((r) =>
          ["blocked", "not-run", "partial"].includes(r.status),
        ).length + inputBlocked.length,
    };
  const next = results
    .filter((r) => !["passed", "failed", "flaky"].includes(r.status))
    .map((r) => ({
      case_id: r.case_id,
      target_id: r.target_id,
      status: r.status,
      reason: r.blocker ?? "",
      last_step: r.direct_execution?.steps.at(-1)?.step ?? 0,
    }));
  return {
    summary: {
      format: "wewo-qa-task-summary/1",
      run,
      sources,
      separated,
      progress,
      next,
    },
    view,
    manifest: m,
    resultsDir: root,
  };
}
export async function loadTaskSummary(summaryPath, manifestPath) {
  const stored = loadJson(summaryPath),
    profilePath = path.resolve(path.dirname(summaryPath), stored.profile_path);
  const result = await aggregateTask(manifestPath, profilePath);
  const { profile_path, ...original } = stored;
  if (!equal(original, result.summary))
    error(
      "task summary is stale or modified; regenerate all compatible batches",
    );
  return {
    results: result.view,
    manifest: result.manifest,
    resultsDir: result.resultsDir,
  };
}
