import fs from "node:fs";
import path from "node:path";
import {
  ValidationFailure,
  clone,
  canonical,
  equal,
  sameSet,
  unique,
  byId,
  questionRefs,
  caseScopeErrors,
  scopeRows,
  sha256,
  parseJson,
  fileHash,
  writeBytes,
  workbookPath,
  clarificationPath,
  SUITES,
  operation,
} from "../../../tooling/runtime/core.mjs";
import {
  ExcelJS,
  loadExcel,
  textCell,
  cellText,
  workbookBytes,
  metaRows,
} from "../../../tooling/runtime/office.mjs";
import {
  validateManifest,
  validateManifestFile,
} from "../../../tooling/runtime/validation.mjs";
import {
  translator,
  outputLanguage,
  CASE_HEADERS,
  ASSERTION_HEADERS,
  DERIVATION_HEADERS,
  REVIEW_HEADERS,
  AUTOMATION_HEADERS,
  RUNTIME_HEADERS,
  FEASIBILITY,
  RISK,
  COMPARISONS,
  VALUE_TYPES,
  HEADERS,
  LEGACY_HEADERS,
  CASE_INSTRUCTIONS,
} from "./labels.mjs";
const error = (s) => {
  throw new ValidationFailure([s]);
};
const lines = (a) => a.join("\n");
const list = (s) =>
  s
    .replaceAll("\r", "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
export const numbered = (a) =>
  a.map((v, i) => `${i + 1}. ${v.replaceAll("\n", "\n   ")}`).join("\n");
export function parseNumbered(s, field) {
  const normalized = s.replaceAll("\r", ""),
    matches = [...normalized.matchAll(/^(\d+)\.\s/gmu)];
  if (!matches.length || normalized.slice(0, matches[0].index).trim())
    error(field + ": use consecutive numbered lines such as 1. Action");
  if (matches.some((m, i) => Number(m[1]) !== i + 1))
    error(field + ": numbering must start at 1 and be consecutive");
  return matches.map((m, i) =>
    normalized
      .slice(m.index + m[0].length, matches[i + 1]?.index ?? normalized.length)
      .trimEnd()
      .replaceAll("\n   ", "\n"),
  );
}
const items = (s, label) => (s ? parseNumbered(s, label) : []);
function yes(s, label, tr) {
  if (![tr("是"), tr("否")].includes(s))
    error(label + ": expected " + tr("是") + " or " + tr("否"));
  return s === tr("是");
}
function decode(s, labels, label) {
  const entry = Object.entries(labels).find(([, v]) => v === s);
  if (!entry) error(label + ": unrecognized value " + JSON.stringify(s));
  return entry[0];
}
const pendingText = (value, tr) =>
  tr("待确认") + ": " + questionRefs(value).join(", ");
export function comparisonCells(check, tr = translator()) {
  if (!Object.hasOwn(check, "expected_value")) return [tr("不适用"), ""];
  const v = check.expected_value;
  if (v === null) return [tr("空值"), ""];
  if (typeof v === "boolean") return [tr("布尔"), tr(v ? "是" : "否")];
  if (typeof v === "string") return [tr("文本"), v];
  return [
    tr(typeof v === "number" ? "数值" : Array.isArray(v) ? "列表" : "对象"),
    JSON.stringify(v),
  ];
}
export function comparisonValue(kind, s, tr = translator()) {
  kind = decode(
    kind,
    Object.fromEntries(VALUE_TYPES.map((v) => [v, tr(v)])),
    "comparison value type",
  );
  if (["不适用", "空值"].includes(kind)) {
    if (s) error(kind + ": comparison value must be empty");
    return kind === "不适用" ? {} : { expected_value: null };
  }
  if (kind === "文本") return { expected_value: s };
  if (kind === "布尔")
    return { expected_value: yes(s, "comparison boolean", tr) };
  const v = parseJson(s);
  if (
    (kind === "数值" && typeof v !== "number") ||
    (kind === "列表" && !Array.isArray(v)) ||
    (kind === "对象" && (!v || typeof v !== "object" || Array.isArray(v)))
  )
    error(kind + ": comparison value does not match its selected type");
  return { expected_value: v };
}
export function modulePaths(d) {
  const result = {};
  function visit(n, parents) {
    const current = [...parents, n.title];
    if (!n.children.length) result[n.id] = current.slice(1, -1).join(" / ");
    n.children.forEach((c) => visit(c, current));
  }
  if (d?.tree) visit(d.tree, []);
  return result;
}
function coverageSummary(m) {
  const conditions = m.conditions ?? [],
    inventory = m.inventory ?? [],
    operations = m.operations ?? [],
    highRisk = conditions.filter((c) => c.risk === "high"),
    highRiskCovered = highRisk.filter((c) => c.disposition === "covered"),
    visual = inventory.filter((i) => ["image", "table"].includes(i.kind)),
    summary = {
      conditions: conditions.length,
      covered: conditions.filter((c) => c.disposition === "covered").length,
      pending: conditions.filter((c) => c.disposition === "pending").length,
      not_applicable: conditions.filter(
        (c) => c.disposition === "not-applicable",
      ).length,
      high_risk: highRisk.length,
      high_risk_covered: highRiskCovered.length,
      high_risk_ratio: highRisk.length
        ? Math.round((highRiskCovered.length / highRisk.length) * 10000) /
          10000
        : null,
    };
  if (!["3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(m.schema_version)) return summary;
  const riskDecisions = operations.flatMap((op) => op.risk_decisions ?? []);
  return {
    ...summary,
    inventory_total: inventory.length,
    inventory_covered: inventory.filter((i) => i.disposition === "covered")
      .length,
    inventory_pending: inventory.filter((i) => i.disposition === "pending")
      .length,
    inventory_not_applicable: inventory.filter(
      (i) => i.disposition === "not-applicable",
    ).length,
    operations_total: operations.length,
    operations_with_conditions: operations.filter((op) =>
      conditions.some((c) => c.operation_ref === op.id),
    ).length,
    visual_inventory_total: visual.length,
    visual_inventory_reviewed: visual.filter(
      (i) => i.review_status === "reviewed",
    ).length,
    visual_inventory_unreadable: visual.filter(
      (i) => i.review_status === "unreadable",
    ).length,
    ...(["3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(m.schema_version)
      ? {
          operations_with_risk_decisions: operations.filter(
            (op) => (op.risk_decisions ?? []).length,
          ).length,
          risk_decisions_total: riskDecisions.length,
          risk_decisions_covered: riskDecisions.filter(
            (decision) => decision.disposition === "covered",
          ).length,
          risk_decisions_pending: riskDecisions.filter(
            (decision) => decision.disposition === "pending",
          ).length,
          risk_decisions_not_applicable: riskDecisions.filter(
            (decision) => decision.disposition === "not-applicable",
          ).length,
        }
      : {}),
  };
}
function metadata(book, rows, payloads) {
  const sheet = book.addWorksheet("_baseline", { state: "veryHidden" });
  for (const [key, value] of Object.entries(payloads))
    for (let i = 0, chars = [...value]; i < chars.length; i += 30000)
      rows.push([key, chars.slice(i, i + 30000).join("")]);
  rows.forEach((r, i) =>
    r.forEach((v, j) => textCell(sheet.getCell(i + 1, j + 1), v)),
  );
}
export async function renderCaseWorkbook(
  m,
  digest,
  paths = {},
  suite = "full",
  { draft = false } = {},
) {
  validateManifest(m, { final: !draft });
  if (draft !== (m.stage === "draft"))
    error(
      "draft export requires stage=draft; final export requires stage=final",
    );
  const language = outputLanguage(m),
    tr = translator(language),
    feas = tr.labels(FEASIBILITY),
    risk = tr.labels(RISK),
    comparisons = tr.labels(COMPARISONS),
    book = new ExcelJS.Workbook(),
    caseRows = [],
    assertionRows = [],
    autoRows = [];
  for (const c of m.cases.filter((c) => c.suite_membership.includes(suite))) {
    caseRows.push([
      c.id,
      lines(unique(c.test_point_refs.map((p) => paths[p] ?? ""))),
      c.title,
      c.priority,
      risk[c.risk],
      ...SUITES.map((s) => tr(c.suite_membership.includes(s) ? "是" : "否")),
      lines(c.applicable_targets),
      lines(c.automation.map((a) => a.target_id + ": " + feas[a.feasibility])),
      numbered(c.preconditions),
      numbered(c.test_data),
      numbered(c.steps.map((s) => s.action)),
      numbered(c.steps.map((s) => s.expected)),
      lines(c.test_point_refs),
      lines(c.source_refs),
      lines(c.runtime_requirement_refs),
      c.safety.impact,
      tr(c.safety.requires_confirmation ? "是" : "否"),
      numbered(c.safety.cleanup_steps),
      numbered(c.tags ?? []),
      c.notes ?? "",
      c.variant_of ?? "",
      tr(questionRefs(c).length ? "待确认" : "已明确"),
      lines(questionRefs(c)),
      c.suite_rationale,
    ]);
    for (const a of c.assertions) {
      const steps = c.steps.flatMap((s, i) =>
        s.assertion_refs.includes(a.id) ? [i + 1] : [],
      );
      assertionRows.push([
        c.id,
        a.id,
        lines(steps),
        lines(a.target_ids),
        lines(a.test_point_refs),
        a.description,
        a.observation,
        a.expected ?? pendingText(a, tr),
        lines(a.required_evidence),
        ...(a.check
          ? [
              comparisons[a.check.kind],
              ...comparisonCells(a.check, tr),
              a.check.timing,
              a.check.criteria ?? "",
            ]
          : ["", "", "", "", ""]),
        tr(a.status === "pending" ? "待确认" : "已明确"),
        lines(a.question_refs ?? []),
      ]);
    }
    for (const a of c.automation)
      autoRows.push([
        c.id,
        a.target_id,
        feas[a.feasibility],
        a.candidate_route,
        lines(a.runtime_requirement_refs),
        a.condition ?? "",
        a.reason ?? "",
        lines(a.required_evidence),
      ]);
  }
  tr.addTable(
    book,
    "测试用例",
    CASE_HEADERS,
    caseRows,
    {
      用例名称: 36,
      模块路径: 32,
      操作步骤: 55,
      步骤预期: 55,
      前置条件: 36,
      测试数据: 36,
      自动化评估: 27,
    },
    {
      冒烟: ["是", "否"],
      回归: ["是", "否"],
      全量: ["是", "否"],
      需确认: ["是", "否"],
      优先级: ["P0", "P1", "P2", "P3"],
      风险: ["高", "中", "低"],
    },
  );
  tr.addTable(
    book,
    "必检断言",
    ASSERTION_HEADERS,
    assertionRows,
    {
      检查内容: 36,
      观察位置: 40,
      预期结果: 55,
      检查时机: 40,
      判定标准: 55,
      比较值: 40,
    },
    { 比较方式: Object.values(COMPARISONS), 比较值类型: VALUE_TYPES },
  );
  tr.addTable(
    book,
    "自动化评估",
    AUTOMATION_HEADERS,
    autoRows,
    { 条件: 48, 原因: 48 },
    { 可行性: Object.values(FEASIBILITY) },
  );
  tr.addTable(
    book,
    "运行条件",
    RUNTIME_HEADERS,
    m.runtime_requirements.map((r) => [
      r.id,
      r.name,
      r.kind,
      r.scope,
      lines(r.target_ids ?? []),
      r.description,
      tr(r.sensitive ? "是" : "否"),
      r.collection,
      r.notes ?? "",
    ]),
    { 描述: 60 },
    { 敏感: ["是", "否"], 范围: ["run", "target", "case"] },
  );
  const derivations = [
      ...m.sources.map((s) => [
        s.id,
        s.locator,
        s.title,
        "",
        "",
        s.excerpts.map((x) => x.anchor + ": " + x.content).join("\n"),
      ]),
      ...m.decisions.map((d) => [
        d.id,
        d.evidence_ref,
        d.topic,
        "",
        "",
        d.resolution,
      ]),
    ],
    reviews = [
      [tr("测试用例"), "", "", "", m.review.notes ?? "", m.review.status, ""],
      ...(m.review.findings ?? []).map((f) => [
        tr("测试用例"),
        f.category,
        f.id,
        lines(f.scope_refs),
        f.description,
        f.status,
        f.resolution ?? "",
      ]),
    ];
  tr.addTable(book, "设计依据", DERIVATION_HEADERS, derivations, {
    条件: 40,
    预期: 50,
    方法数据: 65,
  });
  tr.addTable(book, "设计复查", REVIEW_HEADERS, reviews, {
    发现: 55,
    解决记录: 65,
  });
  tr.addTable(
    book,
    "使用说明",
    ["项目", "说明"],
    [
      [tr("项目"), m.project.name],
      [tr("设计状态"), tr(draft ? "草案（待确认）" : "正式版本")],
      [
        tr("用例集"),
        tr({ smoke: "冒烟", regression: "回归", full: "全量" }[suite]) +
          tr("用例文件；共享同一基线编号。"),
      ],
      ...CASE_INSTRUCTIONS.map((r) => r.map(tr)),
      ...scopeRows(m, language),
    ],
    { 项目: 24, 说明: 110 },
  );
  for (const s of [
    "设计依据",
    "设计复查",
    "运行条件",
    "必检断言",
    "自动化评估",
  ])
    book.getWorksheet(tr(s)).state = "hidden";
  const readableColumns = new Set([
    "用例编号",
    "模块路径",
    "用例名称",
    "优先级",
    "前置条件",
    "测试数据",
    "操作步骤",
    "步骤预期",
    "清理步骤",
    "设计状态",
  ]);
  CASE_HEADERS.forEach((h, i) => {
    book.getWorksheet(tr("测试用例")).getColumn(i + 1).hidden =
      !readableColumns.has(h);
  });
  if (draft)
    for (const sheet of book.worksheets)
      if (sheet.state === "visible")
        sheet.properties.tabColor = { argb: "FFF4B942" };
  const payload = canonical(m),
    pathsPayload = canonical(paths),
    design = canonical({ 设计依据: derivations, 设计复查: reviews });
  metadata(
    book,
    [
      ["format", "3.0"],
      ["output_language", language],
      ["suite", suite],
      ["manifest_sha256", digest],
      ["payload_sha256", sha256(payload)],
      ["paths_sha256", sha256(pathsPayload)],
      ["design_sha256", sha256(design)],
    ],
    { payload, paths: pathsPayload, design, coverage: canonical(coverageSummary(m)) },
  );
  return workbookBytes(book);
}
export async function readCaseWorkbook(p) {
  try {
    const book = await loadExcel(p),
      rows = metaRows(book),
      values = Object.fromEntries(
        rows.filter((r) => !["payload", "paths", "design"].includes(r[0])),
      ),
      payload = rows
        .filter((r) => r[0] === "payload")
        .map((r) => r[1])
        .join("");
    if (values.format !== "3.0")
      error(
        "unsupported case workbook format; preserve the old directory and import edits with its matching runtime before migrating",
      );
    if (sha256(payload) !== values.payload_sha256)
      error("Excel baseline metadata was modified");
    const original = parseJson(payload),
      suite = values.suite;
    if (!SUITES.includes(suite)) error("invalid workbook suite");
    const visible = original.cases
        .filter((c) => c.suite_membership.includes(suite))
        .map((c) => c.id),
      draft = original.stage === "draft",
      scopePending = original.cases.some((c) => caseScopeErrors(c).length);
    validateManifest(original, {
      final: !draft && !scopePending,
      importOnly: scopePending,
    });
    const language = values.output_language,
      tr = translator(language);
    if (language !== outputLanguage(original))
      error("Excel output language does not match its manifest baseline");
    if (
      !sameSet(
        book.worksheets.map((s) => s.name),
        [
          "测试用例",
          "必检断言",
          "自动化评估",
          "运行条件",
          "设计依据",
          "设计复查",
          "使用说明",
          "_baseline",
        ].map(tr),
      )
    )
      error(
        "Excel worksheets changed; preserve the template and its baseline metadata",
      );
    const chunks = (key) =>
        rows
          .filter((r) => r[0] === key)
          .map((r) => r[1])
          .join(""),
      pathPayload = chunks("paths"),
      designPayload = chunks("design");
    if (sha256(pathPayload) !== values.paths_sha256)
      error("Excel module path metadata was modified");
    if (sha256(designPayload) !== values.design_sha256)
      error("Excel design metadata was modified");
    const coveragePayload = chunks("coverage");
    if (
      coveragePayload &&
      coveragePayload !== canonical(coverageSummary(original))
    )
      error("Excel coverage metadata was modified");
    const paths = parseJson(pathPayload),
      generated = parseJson(designPayload);
    for (const [sheet, headers] of [
      ["设计依据", DERIVATION_HEADERS],
      ["设计复查", REVIEW_HEADERS],
    ])
      if (
        !equal(
          tr
            .readTable(book, sheet, headers)
            .map((r) => canonical(headers.map((h) => r[h])))
            .sort(),
          generated[sheet].map(canonical).sort(),
        )
      )
        error(
          sheet +
            ": generated design rows changed; update Designer baselines and rerender",
        );
    const candidate = clone(original),
      caseById = {},
      oldCases = byId(original.cases),
      feas = tr.labels(FEASIBILITY),
      risk = tr.labels(RISK),
      comparisons = tr.labels(COMPARISONS);
    candidate.cases = [];
    for (const row of tr.readTable(book, "测试用例", CASE_HEADERS)) {
      const id = row["用例编号"],
        old = oldCases[id];
      if (old && !visible.includes(id))
        error(id + ": belongs to another suite view");
      if (Object.hasOwn(caseById, id)) error("duplicate Excel case id: " + id);
      const actions = parseNumbered(row["操作步骤"], id + "/操作步骤"),
        expectations = parseNumbered(row["步骤预期"], id + "/步骤预期"),
        refs = list(row["测试点编号"]);
      if (actions.length !== expectations.length)
        error(id + ": action and expected step counts differ");
      if (row["模块路径"] !== lines(unique(refs.map((p) => paths[p] ?? ""))))
        error(
          id +
            ": module path is generated; update test-point references and rerender",
        );
      const c = {
        id,
        title: row["用例名称"],
        suite_rationale: row["集合选择依据"],
        source_refs: list(row["需求追溯"]),
        test_point_refs: refs,
        priority: row["优先级"],
        risk: decode(row["风险"], risk, id),
        suite_membership: SUITES.filter((s) =>
          yes(
            row[{ smoke: "冒烟", regression: "回归", full: "全量" }[s]],
            id,
            tr,
          ),
        ),
        applicable_targets: list(row["适用目标"]),
        runtime_requirement_refs: list(row["运行条件编号"]),
        preconditions: items(row["前置条件"], id),
        test_data: items(row["测试数据"], id),
        steps: actions.map((action, i) => ({
          action,
          expected: expectations[i],
          assertion_refs: [],
        })),
        assertions: [],
        automation: [],
        safety: {
          impact: row["影响"],
          requires_confirmation: yes(row["需确认"], id, tr),
          cleanup_steps: items(row["清理步骤"], id),
        },
      };
      for (const [field, label] of [
        ["tags", "标签"],
        ["notes", "备注"],
        ["variant_of", "变体来源"],
      ])
        if (row[label])
          c[field] = field === "tags" ? items(row[label], id) : row[label];
      if (old) {
        if (
          row["关联问题"] !== lines(questionRefs(old)) ||
          row["设计状态"] !== tr(questionRefs(old).length ? "待确认" : "已明确")
        )
          error(id + ": reconcile pending question links with Designer");
        if (sameSet(c.suite_membership, old.suite_membership))
          c.suite_membership = clone(old.suite_membership);
        if (old.scope_review) c.scope_review = clone(old.scope_review);
        for (const [field, label] of [
          ["preconditions", "前置条件"],
          ["test_data", "测试数据"],
        ])
          if (row[label] === numbered(old[field])) c[field] = clone(old[field]);
        if (row["清理步骤"] === numbered(old.safety.cleanup_steps))
          c.safety.cleanup_steps = clone(old.safety.cleanup_steps);
        for (const [field, label] of [
          ["action", "操作步骤"],
          ["expected", "步骤预期"],
        ])
          if (row[label] === numbered(old.steps.map((s) => s[field])))
            c.steps.forEach((s, i) => (s[field] = old.steps[i][field]));
        if (row["标签"] === numbered(old.tags ?? []) && "tags" in old)
          c.tags = clone(old.tags);
        if (old.safety.notes) c.safety.notes = old.safety.notes;
        for (const field of ["tags", "notes", "variant_of"])
          if (field in old && !(field in c))
            c[field] = field === "tags" ? [] : "";
      }
      candidate.cases.push(c);
      caseById[id] = { c, row };
    }
    for (const row of tr.readTable(book, "必检断言", ASSERTION_HEADERS)) {
      const id = row["用例编号"];
      if (!caseById[id]) error("assertion references unknown case " + id);
      const c = caseById[id].c,
        a = {
          id: row["断言编号"],
          description: row["检查内容"],
          observation: row["观察位置"],
          expected: row["预期结果"],
          target_ids: list(row["适用目标"]),
          test_point_refs: list(row["测试点编号"]),
          required_evidence: list(row["所需证据"]),
        },
        old = oldCases[id]?.assertions.find((x) => x.id === a.id) ?? {};
      if (old.runtime_requirement_refs)
        a.runtime_requirement_refs = clone(old.runtime_requirement_refs);
      if (
        old.id &&
        (row["关联问题"] !== lines(old.question_refs ?? []) ||
          row["设计状态"] !==
            tr(old.status === "pending" ? "待确认" : "已明确"))
      )
        error(a.id + ": reconcile pending question links with Designer");
      if (old.status === "pending") {
        if (
          ["比较方式", "比较值类型", "比较值", "检查时机", "判定标准"].some(
            (k) => row[k],
          )
        )
          error(
            a.id +
              ": pending assertion cannot contain an executable comparison",
          );
        Object.assign(a, {
          status: "pending",
          question_refs: clone(old.question_refs),
        });
        if (!("expected" in old) && row["预期结果"] === pendingText(old, tr))
          delete a.expected;
      } else if (
        original.schema_version !== "3.1" ||
        ["比较方式", "比较值类型", "比较值", "检查时机", "判定标准"].some(
          (k) => row[k],
        )
      ) {
        a.check = {
          kind: decode(row["比较方式"], comparisons, a.id),
          timing: row["检查时机"],
          ...comparisonValue(row["比较值类型"], row["比较值"], tr),
        };
        if (row["判定标准"] || "criteria" in (old.check ?? {}))
          a.check.criteria = row["判定标准"];
      }
      if ("status" in old) a.status = old.status;
      c.assertions.push(a);
      for (const s of list(row["步骤序号"])) {
        if (!/^[+-]?\d+$/u.test(s))
          error(id + "/" + a.id + ": invalid step number " + s);
        const n = Number(s);
        if (n < 1 || n > c.steps.length)
          error(id + "/" + a.id + ": step number is out of range");
        c.steps[n - 1].assertion_refs.push(a.id);
      }
    }
    for (const row of tr.readTable(book, "自动化评估", AUTOMATION_HEADERS)) {
      const id = row["用例编号"];
      if (!caseById[id]) error("automation references unknown case " + id);
      const a = {
          target_id: row["目标编号"],
          feasibility: decode(row["可行性"], feas, id),
          candidate_route: row["执行路线"],
          runtime_requirement_refs: list(row["运行条件编号"]),
          required_evidence: list(row["所需证据"]),
        },
        old =
          oldCases[id]?.automation.find(
            (a) => a.target_id === row["目标编号"],
          ) ?? {};
      for (const [field, label] of [
        ["condition", "条件"],
        ["reason", "原因"],
      ])
        if (row[label] || field in old) a[field] = row[label];
      caseById[id].c.automation.push(a);
    }
    for (const [id, { row }] of Object.entries(caseById)) {
      const summary = oldCases[id]
        ? lines(
            oldCases[id].automation.map(
              (a) => a.target_id + ": " + feas[a.feasibility],
            ),
          )
        : "";
      if (row["自动化评估"] !== summary)
        error(
          id +
            ": automation summary is generated; edit the automation assessment worksheet",
        );
    }
    candidate.runtime_requirements = tr
      .readTable(book, "运行条件", RUNTIME_HEADERS)
      .map((row) => {
        const r = {
            id: row["条件编号"],
            name: row["名称"],
            kind: row["类型"],
            scope: row["范围"],
            description: row["描述"],
            sensitive: yes(row["敏感"], row["条件编号"], tr),
            collection: row["提供方式"],
          },
          old = original.runtime_requirements.find((x) => x.id === r.id) ?? {};
        if (row["目标编号"] || "target_ids" in old)
          r.target_ids = list(row["目标编号"]);
        if (row["备注"] || "notes" in old) r.notes = row["备注"];
        return r;
      });
    candidate.cases.push(
      ...clone(original.cases.filter((c) => !visible.includes(c.id))),
    );
    const order = (rows, baseline, key) => {
      const ids = baseline.map((x) => x[key]);
      rows.sort(
        (a, b) =>
          (ids.includes(a[key]) ? ids.indexOf(a[key]) : ids.length) -
            (ids.includes(b[key]) ? ids.indexOf(b[key]) : ids.length) ||
          a[key].localeCompare(b[key]),
      );
    };
    order(candidate.cases, original.cases, "id");
    order(candidate.runtime_requirements, original.runtime_requirements, "id");
    for (const c of candidate.cases) {
      const old = oldCases[c.id];
      if (old) {
        order(c.automation, old.automation, "target_id");
        order(c.assertions, old.assertions, "id");
        c.steps.forEach((s, i) => {
          if (
            old.steps[i] &&
            sameSet(s.assertion_refs, old.steps[i].assertion_refs)
          )
            s.assertion_refs = clone(old.steps[i].assertion_refs);
        });
      }
    }
    const changed = !equal(candidate, original),
      scope = candidate.cases.some((c) => caseScopeErrors(c).length);
    if (changed || scope) {
      candidate.review.status = "pending";
      delete candidate.review.reviewed_at;
      candidate.review.notes =
        "Imported Excel edits require source, test-point, step, and assertion consistency review. Previous findings are retained; repeat checks for the new baseline.";
    }
    validateManifest(candidate, {
      final: !changed && !draft && !scope,
      importOnly: scope || changed,
    });
    return {
      edited: candidate,
      original,
      digest: values.manifest_sha256,
      suite,
    };
  } catch (e) {
    if (e instanceof ValidationFailure) throw e;
    throw new ValidationFailure(["invalid case workbook: " + e.message]);
  }
}
export async function validateCaseWorkbook(
  p,
  manifestPath,
  { draft = false } = {},
) {
  const manifest = await validateManifestFile(manifestPath, {
      final: !draft,
    }),
    data = await readCaseWorkbook(p);
  if (data.digest !== fileHash(manifestPath) || !equal(data.original, manifest))
    error(
      "Excel workbook belongs to a stale or different manifest; reconcile and rerender",
    );
  if (!equal(data.edited, manifest))
    error(
      "Excel has unreviewed edits; import-case-workbook, review, and rerender before execution",
    );
  return data;
}
export async function validateCaseWorkbooks(p, { draft = false } = {}) {
  for (const suite of SUITES) {
    const data = await validateCaseWorkbook(workbookPath(p, suite), p, {
      draft,
    });
    if (data.suite !== suite)
      error("workbook filename and suite metadata disagree");
  }
}
export function editsPreserved(before, edited, reviewed) {
  if (equal(before, edited)) return true;
  const object = (v) =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  if ([before, edited, reviewed].every(object))
    return unique([...Object.keys(before), ...Object.keys(edited)]).every((k) =>
      editsPreserved(before[k], edited[k], reviewed[k]),
    );
  if ([before, edited, reviewed].every(Array.isArray)) {
    if (
      [before, edited, reviewed].every((a) =>
        a.every((v) => object(v) && "id" in v),
      )
    )
      return editsPreserved(byId(before), byId(edited), byId(reviewed));
    if (before.length === edited.length && edited.length === reviewed.length)
      return before.every((v, i) => editsPreserved(v, edited[i], reviewed[i]));
  }
  return equal(edited, reviewed);
}
export async function renderCaseWorkbooks(p, { draft = false } = {}) {
  return operation(async () => {
    const m = await validateManifestFile(p, { final: !draft }),
      outputs = [];
    for (const suite of SUITES) {
      const output = workbookPath(p, suite);
      if (fs.existsSync(output)) {
        const { edited, original } = await readCaseWorkbook(output);
        for (const field of ["cases", "runtime_requirements"])
          if (
            !editsPreserved(
              byId(original[field]),
              byId(edited[field]),
              byId(m[field]),
            )
          )
            error(
              output +
                ": unreviewed edits; import and reconcile before exporting",
            );
      }
      outputs.push([
        output,
        await renderCaseWorkbook(m, fileHash(p), modulePaths(m), suite, {
          draft,
        }),
      ]);
    }
    for (const [output, data] of outputs) writeBytes(output, data);
    await validateCaseWorkbooks(p, { draft });
    return outputs.map(([p]) => p);
  });
}
export async function importCaseWorkbooks(p) {
  const m = await validateManifestFile(p, { final: false, importOnly: true }),
    merged = clone(m),
    changes = new Map();
  for (const suite of SUITES) {
    const { edited, original, digest } = await readCaseWorkbook(
      workbookPath(p, suite),
    );
    if (digest !== fileHash(p) || !equal(original, m))
      error("stale suite workbook; reconcile its baseline before import");
    for (const field of ["cases", "runtime_requirements"]) {
      const before = byId(original[field]),
        after = byId(edited[field]);
      for (const id of unique([
        ...Object.keys(before),
        ...Object.keys(after),
      ])) {
        if (equal(before[id], after[id])) continue;
        const key = field + "/" + id,
          value = after[id] ?? null;
        if (changes.has(key) && !equal(changes.get(key).value, value))
          error("conflicting edits across suite workbooks: " + id);
        changes.set(key, { field, id, value });
      }
    }
  }
  for (const { field, id, value } of changes.values()) {
    merged[field] = merged[field].filter((x) => x.id !== id);
    if (value !== null) merged[field].push(value);
  }
  const scope = merged.cases.some((c) => caseScopeErrors(c).length);
  if (changes.size || scope) {
    Object.assign(merged.review, {
      status: "pending",
      notes: "Suite workbook edits merged; semantic review is required.",
    });
    delete merged.review.reviewed_at;
  }
  validateManifest(merged, {
    final: !changes.size && merged.stage !== "draft" && !scope,
    importOnly: scope || !!changes.size,
  });
  return merged;
}

export function questionLinks(d) {
  return Object.fromEntries(
    d.questions.map((q) => {
      const cases = d.cases.filter(
        (c) =>
          questionRefs(c).includes(q.id) ||
          (q.point_refs ?? []).some((p) => c.test_point_refs.includes(p)),
      );
      return [
        q.id,
        {
          point_refs: unique([
            ...(q.point_refs ?? []),
            ...cases.flatMap((c) =>
              c.assertions
                .filter((a) => questionRefs(a).includes(q.id))
                .flatMap((a) => a.test_point_refs),
            ),
          ]).sort(),
          case_refs: cases.map((c) => c.id),
        },
      ];
    }),
  );
}
export function questionRow(q, tr) {
  let s = q.description;
  if (q.options?.length)
    s += "\n" + tr("参考选项") + ":\n" + q.options.join("\n");
  return [
    q.id,
    s,
    q.answers.at(-1)?.text ?? "",
    tr(
      { resolved: "已确认", excluded: "本次不涉及" }[q.status] ??
        (q.answers.length ? "待补充" : "待答复"),
    ),
    q.resolution ?? "",
  ];
}
export function clarificationRows(d) {
  const tr = translator(outputLanguage(d));
  return [...d.questions]
    .sort(
      (a, b) =>
        Number(a.status !== "open") - Number(b.status !== "open") ||
        Number(!(a.status === "open" && a.blocking)) -
          Number(!(b.status === "open" && b.blocking)),
    )
    .map((q) => questionRow(q, tr));
}
export async function renderClarificationBytes(d) {
  const tr = translator(outputLanguage(d)),
    rows = clarificationRows(d),
    book = new ExcelJS.Workbook(),
    sheet = tr.addTable(
      book,
      "需求澄清",
      HEADERS,
      rows,
      {
        编号: 12,
        需要你确认的问题: 52,
        你的答复: 36,
        状态: 16,
        确认结果: 40,
      },
      {},
      { headerRow: 2 },
    );
  sheet.mergeCells("A1:E1");
  let instruction = tr(
    "请填写黄色“你的答复”列；不确定可写“待定”，也可以按编号在聊天中回答。",
  );
  const open = d.questions.filter((q) => q.status === "open").length;
  if (!open) instruction = tr("当前没有待确认问题。") + " " + instruction;
  else if (open < rows.length)
    instruction += " " + tr("已处理的问题保留在下方，可展开查看。");
  textCell(sheet.getCell("A1"), instruction);
  sheet.getCell("A1").font = {
    name: "Calibri",
    size: 11,
    color: { argb: "FF444444" },
  };
  sheet.getCell("A1").alignment = { vertical: "middle", wrapText: true };
  sheet.getRow(1).height = 36;
  sheet.views = [
    { state: "frozen", xSplit: 1, ySplit: 2, showGridLines: false },
  ];
  sheet.pageSetup.paperSize = 9;
  for (let r = 3; r <= rows.length + 2; r++) {
    sheet.getCell(r, 3).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFFF2CC" },
    };
    if (open && open < rows.length && r >= open + 3) {
      sheet.getRow(r).outlineLevel = 1;
      sheet.getRow(r).hidden = true;
    }
  }
  sheet.properties.outlineProperties = { summaryBelow: false };
  tr.addTable(
    book,
    "范围说明",
    ["项目", "说明"],
    [[tr("项目"), d.project.name], ...scopeRows(d, outputLanguage(d))],
    { 项目: 24, 说明: 110 },
  );
  const payload = canonical({
    language: outputLanguage(d),
    rows,
    questions: byId(d.questions),
    links: questionLinks(d),
  });
  metadata(
    book,
    [
      ["format", "3.0"],
      ["sha256", sha256(payload)],
    ],
    { payload },
  );
  return workbookBytes(book);
}
export async function readClarification(p) {
  const book = await loadExcel(p),
    meta = metaRows(book),
    values = Object.fromEntries(meta.filter((r) => r[0] !== "payload")),
    payload = meta
      .filter((r) => r[0] === "payload")
      .map((r) => r[1])
      .join(""),
    version = values.format;
  if (!["3.0", "2.0"].includes(version) || values.sha256 !== sha256(payload))
    error("clarification workbook baseline changed or unsupported format");
  const baseline = parseJson(payload),
    tr = translator(baseline.language);
  if (
    !sameSet(
      book.worksheets.map((s) => s.name),
      [
        tr("需求澄清"),
        tr(version === "3.0" ? "范围说明" : "使用说明"),
        "_baseline",
      ],
    )
  )
    error("preserve the clarification workbook sheets");
  const headers = version === "3.0" ? HEADERS : LEGACY_HEADERS,
    answer = version === "3.0" ? 2 : LEGACY_HEADERS.indexOf("答复内容");
  let rows = tr
    .readTable(book, "需求澄清", headers, {
      headerRow: version === "3.0" ? 2 : 1,
    })
    .map((r) => headers.map((h) => r[h]));
  const original = Object.fromEntries(baseline.rows.map((r) => [r[0], r]));
  if (
    rows.length !== Object.keys(original).length ||
    !sameSet(
      rows.map((r) => r[0]),
      Object.keys(original),
    )
  )
    error("clarification question IDs/rows changed; retain every question");
  for (const r of rows)
    if (r.some((v, i) => i !== answer && v !== original[r[0]][i]))
      error(r[0] + ": only the clarification answer column is editable");
  if (version === "2.0") {
    const project = (r) => {
      const projected = questionRow(baseline.questions[r[0]], tr);
      projected[2] = r[answer];
      return projected;
    };
    rows = rows.map(project);
    baseline.rows = baseline.rows.map(project);
  }
  baseline._format = version;
  return { baseline, rows };
}
export async function protectAnswers(p, d) {
  const book = clarificationPath(p);
  if (!fs.existsSync(book)) return;
  const { baseline, rows } = await readClarification(book),
    before = Object.fromEntries(baseline.rows.map((r) => [r[0], r])),
    current = Object.fromEntries(clarificationRows(d).map((r) => [r[0], r]));
  if (Object.keys(before).some((id) => !current[id]))
    error(
      "retain resolved questions before updating the clarification workbook",
    );
  for (const r of rows)
    if (r[2] !== before[r[0]][2]) {
      const prior = baseline.questions[r[0]],
        q = d.questions.find((q) => q.id === r[0]);
      if (
        ["description", "options", "source_refs", "impact"].some(
          (k) => !equal(q[k], prior[k]),
        )
      )
        error(
          r[0] +
            ": answer addresses a changed question; retain the original and reconcile its reply first",
        );
      if (r[2] !== current[r[0]][2])
        error(
          r[0] +
            ": unreviewed clarification answer; import and reconcile before exporting",
        );
    }
}
export async function validateClarification(p) {
  const d = await validateManifestFile(p, { final: false }),
    { baseline, rows } = await readClarification(clarificationPath(p));
  if (baseline._format !== "3.0")
    error(
      "legacy clarification workbook: import replies and regenerate the five-column view",
    );
  if (
    baseline.language !== outputLanguage(d) ||
    !equal(
      rows.map(canonical).sort(),
      clarificationRows(d).map(canonical).sort(),
    ) ||
    !equal(baseline.questions, byId(d.questions)) ||
    !equal(baseline.links, questionLinks(d))
  )
    error(
      "clarification workbook has unreviewed answers or stale question/status/case links; reconcile and rerender",
    );
}
export async function renderClarification(p) {
  const d = await validateManifestFile(p, { final: false });
  await protectAnswers(p, d);
  const output = clarificationPath(p);
  writeBytes(output, await renderClarificationBytes(d));
  await validateClarification(p);
  return output;
}
export async function importAnswers(p) {
  const d = await validateManifestFile(p, { final: false }),
    book = clarificationPath(p),
    { baseline, rows } = await readClarification(book),
    before = Object.fromEntries(baseline.rows.map((r) => [r[0], r])),
    questions = byId(d.questions),
    responses = [];
  for (const r of rows) {
    if (r[2] === before[r[0]][2]) continue;
    const current = questions[r[0]] ?? {},
      prior = baseline.questions[r[0]];
    if (
      ["description", "options", "source_refs", "impact"].some(
        (k) => !equal(current[k], prior[k]),
      )
    )
      error(
        r[0] +
          ": answer addresses a changed or missing question; reconcile its prior wording first",
      );
    responses.push({ question_id: r[0], text: r[2] });
  }
  return { workbook: book, sha256: fileHash(book), responses };
}
