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
  readBytes,
  writeBytes,
  sha256,
  fileHash,
  existsFile,
  timestamp,
  pyJson,
} from "../../../tooling/runtime/core.mjs";
import { ExcelJS, workbookBytes } from "../../../tooling/runtime/office.mjs";
import {
  translator,
  outputLanguage,
  FEASIBILITY,
} from "../../wewo-qa-case-designer/scripts/labels.mjs";
import {
  validateProfileFile,
  validateResultsFile,
} from "../../../tooling/runtime/validation.mjs";
import { selectedPairs, isExternal, blockedInputItems } from "./execution.mjs";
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
    if (timestamp(receipt.finished_at) > timestamp(finished))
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
    if (timestamp(run.finished_at) > timestamp(finished))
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
        status: auto.feasibility === "manual" ? "not-run" : "blocked",
        attempts: 0,
        tool: "",
        assertions: [],
        evidence: [],
        blocker:
          (auto.feasibility === "manual" ? "manual-only: " : "") +
          (ready.reason ||
            "No recorded execution; required readiness or execution evidence is incomplete."),
      };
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
          .feasibility !== "manual",
    );
  if (relevant.some((r) => r.status === "failed")) return "FAILED";
  if (m.intake && blockedInputItems(m, d.run.suite, d.run.targets).length)
    return "INCOMPLETE";
  if (!relevant.length) return "NO_AUTOMATABLE_CASES";
  if (relevant.some((r) => r.status !== "passed")) return "INCOMPLETE";
  if (relevant.some((r) => !r.native_test && !r.direct_execution))
    return "NO_CODE_EXECUTION";
  return "PASSED";
}
export async function renderReport(
  d,
  m,
  { resultsDir = null, reportDir = null } = {},
) {
  const tr = translator(outputLanguage(m)),
    run = d.run,
    cases = byId(m.cases),
    book = new ExcelJS.Workbook(),
    counts = {},
    assertionRows = [],
    resultRows = [],
    evidenceRows = [];
  let plannedAuto = 0,
    evaluatedAuto = 0,
    passedAuto = 0;
  const link = (p) =>
    resultsDir && reportDir
      ? path
          .relative(reportDir, path.resolve(resultsDir, p))
          .replaceAll("\\", "/")
      : String(p);
  for (const r of d.results) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    const c = cases[r.case_id],
      auto = c.automation.find((a) => a.target_id === r.target_id),
      actuals = Object.fromEntries(
        r.assertions.map((a) => [a.assertion_id, a]),
      );
    for (const p of c.assertions.filter((a) =>
      a.target_ids.includes(r.target_id),
    )) {
      const a = actuals[p.id] ?? {},
        status = a.status ?? "not-evaluated";
      if (auto.feasibility !== "manual") {
        plannedAuto++;
        evaluatedAuto += status !== "not-evaluated";
        passedAuto += status === "passed";
      }
      assertionRows.push([
        c.id,
        r.target_id,
        p.id,
        p.description,
        p.observation,
        p.expected,
        a.actual ?? "",
        tr(STATUS_LABELS[status]),
        (a.evidence_refs ?? []).join("\n"),
        a.reason ?? r.blocker ?? "",
        p.check.kind,
        p.check.timing,
        pyJson(a.observations ?? []),
        pyJson(a.judgments ?? []),
      ]);
    }
    resultRows.push([
      c.id,
      c.title,
      r.target_id,
      tr(STATUS_LABELS[r.status]),
      tr(FEASIBILITY[auto.feasibility]),
      r.attempts,
      r.tool,
      r.observed ?? "",
      r.failure_reason ?? r.blocker ?? "",
      r.history_note ?? "",
    ]);
    for (const e of r.evidence)
      evidenceRows.push([
        c.id,
        r.target_id,
        e.id,
        e.type,
        e.description,
        link(e.path),
        e.sha256,
      ]);
  }
  const blocked = blockedInputItems(m, run.suite, run.targets).flatMap((i) =>
    run.targets
      .filter((t) => !i.target_ids?.length || i.target_ids.includes(t))
      .map((t) => [i, t]),
  );
  counts.blocked = (counts.blocked ?? 0) + blocked.length;
  for (const [i, t] of blocked)
    resultRows.push([
      i.original_id || i.id,
      i.title,
      t,
      tr("阻塞"),
      tr("待核验"),
      0,
      "",
      "",
      i.reason,
      i.source_refs.join("\n"),
    ]);
  const summary = [
    ["项目", m.project.name],
    ["执行门禁", automaticGate(d, m)],
    ["运行编号", run.run_id],
    ["用例集", run.suite],
    ["目标", run.targets.join("\n")],
    ["环境", run.environment.name],
    ["构建", run.environment.build],
    ["开始", run.started_at],
    ["结束", run.finished_at],
    ["用例基线 SHA256", run.manifest_sha256],
    ["用例 Excel SHA256", run.case_workbook_sha256],
    ["执行条件 SHA256", run.execution_profile_sha256],
  ];
  if (isExternal(m))
    summary.push(["覆盖范围", tr("仅针对提供的用例，未证明需求全覆盖。")]);
  for (const [status, label] of Object.entries(STATUS_LABELS))
    if (status !== "not-evaluated") summary.push([label, counts[status] ?? 0]);
  summary.push(
    ["自动化必检断言数", plannedAuto],
    ["已检查断言数", evaluatedAuto],
    ["通过断言数", passedAuto],
    [
      "断言检查覆盖率",
      plannedAuto ? evaluatedAuto + "/" + plannedAuto : tr("不适用"),
    ],
    [
      "说明",
      tr(
        "人工用例和阻塞项保留在明细；门禁仅反映已选自动化范围，不能证明整个项目无缺陷。",
      ),
    ],
  );
  if (run.notes) summary.push(["执行说明", run.notes]);
  summary.push(
    [
      "执行完成情况",
      d.results.filter((r) => r.attempts > 0).length +
        "/" +
        (d.results.length + blocked.length),
    ],
    [
      "人工用例数",
      d.results.filter(
        (r) =>
          cases[r.case_id].automation.find((a) => a.target_id === r.target_id)
            .feasibility === "manual",
      ).length,
    ],
  );
  tr.addTable(
    book,
    "执行汇总",
    ["项目", "内容"],
    summary.map(([k, v]) => [tr(k), v]),
    { 项目: 30, 内容: 100 },
  );
  tr.addTable(
    book,
    "用例结果",
    [
      "用例编号",
      "用例名称",
      "目标编号",
      "状态",
      "自动化评估",
      "尝试次数",
      "执行工具",
      "实际观察",
      "失败或阻塞原因",
      "历史说明",
    ],
    resultRows,
    { 用例名称: 40, 实际观察: 60, 失败或阻塞原因: 60 },
  );
  if (isExternal(m))
    tr.addTable(
      book,
      "用例来源",
      ["原始编号", "用例名称", "执行编号", "处理状态", "来源位置", "说明"],
      m.intake.items.map((i) => [
        i.original_id ?? "",
        i.title,
        i.case_id ?? "",
        i.disposition,
        i.source_refs.join("\n"),
        i.reason,
      ]),
      { 来源位置: 65, 说明: 80 },
    );
  const impl = [];
  for (const r of d.results) {
    if (r.direct_execution) {
      impl.push([
        r.case_id,
        r.target_id,
        r.direct_execution.tools.join(" / "),
        r.direct_execution.route,
        "",
        "",
        link(r.execution_source ?? ""),
        "",
      ]);
      continue;
    }
    const n = r.native_test;
    if (!n) continue;
    let code = n.asset,
      report = "";
    if (resultsDir) {
      const receipt = loadJson(path.resolve(resultsDir, n.receipt_path)),
        asset = receipt.assets.find(
          (a) => a.path.replaceAll("\\", "/") === n.asset.replaceAll("\\", "/"),
        );
      if (!asset)
        error("native test has no archived executable asset: " + n.asset);
      code = link(asset.evidence_path);
      const original = receipt.human_report ?? receipt.report;
      if (original) report = link(original.path);
    }
    impl.push([
      r.case_id,
      r.target_id,
      r.tool,
      n.route,
      code,
      n.test_id,
      link(n.receipt_path),
      report,
    ]);
  }
  const hyperlinks = (sheet, columns) => {
    sheet.eachRow((row, i) => {
      if (i === 1) return;
      for (const col of columns) {
        const c = row.getCell(col);
        if (c.value) {
          c.value = { text: String(c.value), hyperlink: String(c.value) };
          c.font = {
            name: "Calibri",
            size: 11,
            color: { argb: "FF0563C1" },
            underline: true,
          };
        }
      }
    });
  };
  const implSheet = tr.addTable(
    book,
    "自动化实现",
    [
      "用例编号",
      "目标编号",
      "运行框架",
      "证据路线",
      "测试代码快照",
      "框架测试编号",
      "执行记录",
      "框架原生报告",
    ],
    impl,
    { 测试代码快照: 60, 框架测试编号: 65, 执行记录: 65, 框架原生报告: 65 },
  );
  hyperlinks(implSheet, [5, 7, 8]);
  tr.addTable(
    book,
    "断言结果",
    [
      "用例编号",
      "目标编号",
      "断言编号",
      "检查内容",
      "观察位置",
      "预期结果",
      "实际结果",
      "状态",
      "证据编号",
      "未检查原因",
      "比较方式",
      "检查时机",
      "各次观察引用",
      "证据评判理由",
    ],
    assertionRows,
    { 预期结果: 50, 实际结果: 50, 未检查原因: 50 },
  );
  const evSheet = tr.addTable(
    book,
    "证据索引",
    ["用例编号", "目标编号", "证据编号", "类型", "说明", "文件路径", "SHA256"],
    evidenceRows,
    { 说明: 55, 文件路径: 65 },
  );
  hyperlinks(evSheet, [6]);
  tr.addTable(
    book,
    "准备与清理",
    ["用例编号", "目标编号", "阶段", "状态", "说明", "时间"],
    d.results.flatMap((r) =>
      (r.lifecycle ?? []).map((e) => [
        r.case_id,
        r.target_id,
        tr(
          {
            environment: "环境核验",
            preparation: "数据准备",
            cleanup: "数据清理",
          }[e.phase],
        ),
        tr(STATUS_LABELS[e.status] ?? "无需清理"),
        e.detail,
        e.captured_at,
      ]),
    ),
    { 说明: 70 },
  );
  if (d.history?.length) {
    const sheet = tr.addTable(
      book,
      "执行历史",
      [
        "用例编号",
        "目标编号",
        "次数",
        "状态",
        "重跑类型",
        "重跑原因",
        "重置依据",
        "结果记录",
      ],
      d.history.map((r) => [
        r.case_id,
        r.target_id,
        r.attempt,
        tr(STATUS_LABELS[r.status]),
        r.kind,
        r.reason,
        r.reset_note,
        link(r.source),
      ]),
      { 重跑原因: 60, 重置依据: 55 },
    );
    hyperlinks(sheet, [8]);
  }
  if (run.environments)
    tr.addTable(
      book,
      "环境与就绪",
      ["目标编号", "环境", "入口", "构建", "核验依据"],
      run.environments.map((e) => [
        e.target_id,
        e.name,
        e.entry,
        e.build,
        e.evidence,
      ]),
      { 核验依据: 80, 入口: 65 },
    );
  if (d.readiness?.length)
    tr.addTable(
      book,
      "用例就绪",
      [
        "用例编号",
        "目标编号",
        "就绪状态",
        "证据路线",
        "条件检查",
        "失败或阻塞原因",
      ],
      d.readiness.map((r) => [
        r.case_id,
        r.target_id,
        tr(
          {
            pending: "待核验",
            ready: "已就绪",
            blocked: "阻塞",
            manual: "人工执行",
          }[r.status],
        ),
        r.route,
        r.checks
          .map((c) => c.area + ": " + c.status + " — " + c.detail)
          .join("\n"),
        r.reason,
      ]),
      { 条件检查: 90, 失败或阻塞原因: 65 },
    );
  return workbookBytes(book);
}
