import fs from "node:fs";
import path from "node:path";
import {
  ValidationFailure,
  fileHash,
  sha256,
  canonical,
  now,
  sameSet,
  unique,
  publishBatch,
  SUITES,
} from "../../../tooling/runtime/core.mjs";
import {
  ExcelJS,
  addTable,
  readTable,
  loadExcel,
  workbookBytes,
} from "../../../tooling/runtime/office.mjs";
import { assessmentView } from "../../../tooling/runtime/assessment.mjs";
import { externalMaps } from "./original-map.mjs";

const reject = (message) => {
  throw new ValidationFailure([message]);
};
const key = (c, t) => JSON.stringify([c, t]);
function layout(m, manifestPath, suite, targets) {
  if (
    !SUITES.includes(suite) ||
    !targets.length ||
    unique(targets).length !== targets.length ||
    targets.some(
      (id) => !m.project.targets.some((t) => t.id === id && t.in_scope),
    )
  )
    reject("Invalid suite or target selection");
  const view = assessmentView(m, suite, targets);
  const { t, sources, types, entries, questions, requirements, reqs } = view;
  const manual = t("人工", "Manual"),
    pending = t("待选择", "Choose"),
    hold = t("暂不执行", "Hold");
  const resultLabels = [
    t("未执行", "Not run"),
    t("通过", "Passed"),
    t("失败", "Failed"),
    t("阻塞", "Blocked"),
  ];
  const stamp = sha256(
    canonical([fileHash(manifestPath), suite, [...targets].sort()]),
  );
  const plan = {
    name: t("执行安排", "Assignments"),
    columns: [
      t("用例编号", "Case ID"),
      t("目标", "Target"),
      t("场景", "Scenario"),
      t("自动化评估", "Feasibility"),
      t("本次方式", "Assignment"),
      t("条件编号", "Needs"),
      t("条件或原因", "Requirement or reason"),
      t("原始测试点", "Original points"),
      t("计划操作", "Actions"),
      t("验证内容", "Expected"),
      t("人工结果", "Manual result"),
      t("结果说明", "Notes"),
    ],
    widths: [22, 18, 32, 20, 18, 24, 40, 48, 44, 44, 18, 36],
    rows: entries.map((e) => [
      e.id,
      e.target,
      e.title,
      types[e.type],
      { automatable: "Skills", manual, conditional: pending, unprepared: hold }[
        e.type
      ],
      e.ids.join("\n"),
      e.reason,
      e.points.map((p) => p.id + " " + p.title).join("\n"),
      e.actions ?? "",
      e.expected ?? "",
      "",
      "",
    ]),
    editable: [4, 10, 11],
    keys: [0, 1],
  };
  const needs = {
    name: t("条件准备", "Preparation"),
    columns: [
      t("条件编号", "Need ID"),
      t("准备项目", "Requirement"),
      t("准备要求", "Preparation"),
      t("测试人员填写", "Tester input"),
      t("关联用例和目标", "Cases and targets"),
      t("核实说明", "Verification"),
      t("准备状态", "Status"),
    ],
    widths: [26, 28, 48, 36, 35, 42, 20],
    keys: [0],
    editable: [3],
    computed: [6],
    rows: [...requirements].map(([id, used]) => {
      const r = reqs[id];
      return [
        id,
        r.name,
        r.description,
        "",
        used.join("\n"),
        r.sensitive
          ? t(
              "只填授权会话或安全引用的别名，严禁填写凭据",
              "Authorized session alias only. Never enter secrets.",
            )
          : (r.notes ?? ""),
        "",
      ];
    }),
  };
  const ask = {
    name: t("测试点澄清", "Clarifications"),
    columns: [
      t("涉及编号", "Affected IDs"),
      t("原始测试点", "Points"),
      t("需确认的问题", "Question"),
      t("测试人员答复", "Answer"),
      t("原文依据", "Sources"),
    ],
    widths: [24, 38, 52, 48, 60],
    keys: [0],
    editable: [3],
    rows: [...questions].map(([reason, list]) => [
      list.map((i) => i.id).join("\n"),
      list.map((i) => (i.original_id || i.id) + " " + i.title).join("\n"),
      reason,
      "",
      unique(list.flatMap((i) => i.source_refs))
        .map((r) => r + "  " + sources.get(r))
        .join("\n"),
    ]),
  };
  return {
    ...view,
    stamp,
    manual,
    pending,
    hold,
    resultLabels,
    plan,
    needs,
    ask,
  };
}

const fill = (color) => ({
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF" + color },
});
function draw(book, spec, l) {
  const { name, columns, rows, widths } = spec;
  const s = addTable(
    book,
    name,
    columns,
    rows,
    Object.fromEntries(columns.map((k, i) => [k, widths[i]])),
    {},
    { headerRow: 3 },
  );
  s.mergeCells(1, 1, 1, columns.length);
  s.getCell("A1").value =
    l.m.project.name +
    "    " +
    name +
    "    " +
    l.t(
      "仅供审核，填写不启动执行",
      "Review only. Editing does not start execution.",
    );
  s.getCell("A1").font = { bold: true, size: 13, color: { argb: "FF12496B" } };
  s.getRow(1).height = 26;
  s.mergeCells(2, 1, 2, columns.length);
  s.getCell("A2").value = l.stamp;
  s.getCell("A2").font = { size: 8, color: { argb: "FF8295A1" } };
  s.getRow(2).hidden = true;
  s.views = [{ state: "frozen", xSplit: 1, ySplit: 3, showGridLines: false }];
  const choose = (cell, values) => {
    cell.dataValidation = {
      type: "list",
      formulae: ['"' + values.join(",") + '"'],
      showErrorMessage: true,
      errorStyle: "stop",
    };
  };
  for (let i = 0; i < rows.length; i++) {
    const r = i + 4;
    for (const j of spec.editable) {
      const cell = s.getCell(r, j + 1);
      if (spec === l.plan) {
        const type = l.entries[i].type;
        if (j === 4) {
          if (type !== "conditional") continue;
          choose(cell, [l.pending, "Skills", l.manual]);
        } else {
          if (!["manual", "conditional"].includes(type)) continue;
          if (j === 10) choose(cell, l.resultLabels);
        }
      }
      cell.fill = fill("FFF1C7");
      cell.numFmt = "@";
    }
    if (spec === l.plan)
      s.getCell(r, 4).fill = fill(
        { automatable: "DCF5EA", conditional: "FFE8BC", manual: "FCE3DF" }[
          l.entries[i].type
        ] ?? "E6EAF0",
      );
    if (spec === l.needs) {
      const end = l.plan.rows.length + 3;
      const uses = "'" + l.plan.name + "'!";
      const test =
        "SUMPRODUCT((" +
        uses +
        "$E$4:$E$" +
        end +
        '="Skills")*ISNUMBER(FIND(CHAR(10)&A' +
        r +
        "&CHAR(10),CHAR(10)&" +
        uses +
        "$F$4:$F$" +
        end +
        "&CHAR(10))))";
      s.getCell(r, 7).value = {
        formula:
          "IF(" +
          test +
          '=0,"' +
          l.t("暂不需要", "Unused") +
          '",IF(LEN(TRIM(D' +
          r +
          '&""))=0,"' +
          l.t("待填写", "Missing") +
          '","' +
          l.t("待核实", "Verify") +
          '"))',
      };
    }
  }
  if (spec === l.plan && rows.length) {
    s.unMergeCells("A1");
    s.mergeCells("A1:C1");
    s.mergeCells("D1:L1");
    const count = (v) => "COUNTIF(E4:E" + (rows.length + 3) + ',"' + v + '")';
    s.getCell("D1").value = {
      formula:
        '"Skills  "&' +
        count("Skills") +
        '&"     ' +
        l.manual +
        '  "&' +
        count(l.manual) +
        '&"     ' +
        l.pending +
        '  "&' +
        count(l.pending) +
        '&"     ' +
        l.t("需另行确认执行", "Separate confirmation required") +
        '"',
    };
    s.getCell("A1").value = l.m.project.name + "    " + name;
  }
}
function validateRows(book, spec, stamp) {
  const sheet = book.getWorksheet(spec.name);
  if (!sheet || sheet.getCell("A2").value !== stamp)
    reject(spec.name + ": stale plan or different source, suite or targets");
  // Calculated help is never an input, including after a spreadsheet recalculation.
  for (const j of spec.computed ?? [])
    for (let r = 4; r <= sheet.rowCount; r++)
      sheet.getCell(r, j + 1).value = null;
  const identity = (row) => canonical(spec.keys.map((k) => row[k]));
  const input = readTable(book, spec.name, spec.columns, { headerRow: 3 }).map(
    (r) => spec.columns.map((h) => r[h]),
  );
  const indexed = new Map(input.map((row) => [identity(row), row]));
  if (indexed.size !== input.length || input.length !== spec.rows.length)
    reject(spec.name + ": duplicate or missing rows");
  return spec.rows.map((row) => {
    const actual = indexed.get(identity(row));
    if (
      !actual ||
      row.some((v, j) => !spec.editable.includes(j) && actual[j] !== v)
    )
      reject(spec.name + ": generated data changed for " + row[0]);
    return actual;
  });
}
export async function buildAssignment(
  m,
  manifestPath,
  suite,
  targets,
  dir,
  { questionsOnly = false } = {},
) {
  const l = layout(m, manifestPath, suite, targets),
    files = new Map();
  async function save(name, specs) {
    const book = new ExcelJS.Workbook();
    for (const spec of specs) draw(book, spec, l);
    const bytes = await workbookBytes(book),
      check = new ExcelJS.Workbook();
    await check.xlsx.load(bytes);
    for (const spec of specs) validateRows(check, spec, l.stamp);
    files.set(path.join(dir, name), bytes);
  }
  if (l.ask.rows.length) await save("test-point-clarifications.xlsx", [l.ask]);
  if (!questionsOnly && l.entries.length) {
    await save("test-execution-plan.xlsx", [l.plan, l.needs]);
  }
  if (!questionsOnly && m.intake && (l.entries.length || l.questions.size)) {
    for (const [file, bytes] of await externalMaps(l, manifestPath))
      files.set(path.join(dir, file), bytes);
  }
  for (const file of files.keys())
    if (fs.existsSync(file))
      reject(
        "Preserve answers and choices; import first and use a fresh revision directory: " +
          file,
      );
  if (files.size)
    await publishBatch(
      files,
      path.join(dir, ".qa-state"),
      {},
      { retainJournal: false },
    );
  return {
    files: [...files.keys()],
    questions: l.ask.rows.length,
    assignments: l.entries.length,
    conditions: l.needs.rows.length,
  };
}

export async function readAssignment(
  m,
  manifestPath,
  suite,
  targets,
  file,
  { questionsOnly = false } = {},
) {
  const l = layout(m, manifestPath, suite, targets),
    book = await loadExcel(file);
  if (book.worksheets.length !== (questionsOnly ? 1 : 2))
    reject("unexpected worksheet count");
  const sha = fileHash(file);
  if (questionsOnly)
    return {
      sha256: sha,
      questions: validateRows(book, l.ask, l.stamp).map(
        ([items, , question, answer]) => ({
          items: items.split("\n"),
          question,
          answer,
        }),
      ),
    };
  const choices = validateRows(book, l.plan, l.stamp),
    values = validateRows(book, l.needs, l.stamp);
  const assigned = choices.map((row, i) => {
    const e = l.entries[i],
      mode = row[4],
      result = row[10],
      note = row[11];
    if (
      e.type === "conditional"
        ? ![l.pending, l.manual, "Skills"].includes(mode)
        : mode !== l.plan.rows[i][4]
    )
      reject(e.id + ": invalid assignment");
    const status = result
      ? ["not-run", "passed", "failed", "blocked"][
          l.resultLabels.indexOf(result)
        ]
      : null;
    if ((result && !status) || ((result || note) && mode !== l.manual))
      reject(e.id + ": invalid manual result or assignment");
    return {
      case_id: e.id,
      target_id: e.target,
      method:
        mode === l.manual ? "manual" : mode === "Skills" ? "skills" : "pending",
      requirements: e.ids,
      manual_result: status,
      note,
      excluded: !!e.excluded,
      title: e.title,
    };
  });
  const required = new Set(
    assigned
      .filter((a) => a.method === "skills")
      .flatMap((a) => a.requirements),
  );
  return {
    sha256: sha,
    assigned,
    conditions: values.map(([id, , , value]) => ({
      id,
      value,
      required: required.has(id),
    })),
  };
}

// A profile stores the scope attested by the host after a real user reply.
// Workbook choices and populated cells alone never authorize a run.
export async function approveProfile(
  m,
  manifestPath,
  p,
  profilePath,
  planPath,
  digest,
  reference,
  cases = [],
) {
  if (p.approval || p.schema_version !== "1.2" || !reference?.trim())
    reject("fresh profile and explicit tester confirmation reference required");
  const selection = await readAssignment(
    m,
    manifestPath,
    p.suite,
    p.targets,
    planPath,
  );
  if (selection.sha256 !== digest)
    reject("execution plan changed since review");
  const pairs = selection.assigned
    .filter(
      (a) =>
        a.method === "skills" && (!cases.length || cases.includes(a.case_id)),
    )
    .map(({ case_id, target_id }) => ({ case_id, target_id }));
  if (
    !pairs.length ||
    (cases.length && !sameSet(cases, unique(pairs.map((a) => a.case_id))))
  )
    reject("no matching Skills assignment for confirmed scope");
  p.approval = {
    authorization_ref: reference,
    confirmed_at: now(),
    plan_path: path
      .relative(path.dirname(profilePath), planPath)
      .replaceAll("\\", "/"),
    plan_sha256: digest,
    pairs,
  };
  return p;
}
export function approved(p, c, t) {
  return p.approval?.pairs.some((a) => a.case_id === c && a.target_id === t);
}
export async function verifyApproval(m, manifestPath, p, profilePath) {
  const a = p.approval;
  if (p.schema_version !== "1.2" || !a?.authorization_ref?.trim())
    reject("explicit tester confirmation required before execution");
  const file = path.resolve(path.dirname(profilePath), a.plan_path);
  if (!fs.existsSync(file) || fileHash(file) !== a.plan_sha256)
    reject("confirmed execution plan changed or unavailable");
  const plan = await readAssignment(m, manifestPath, p.suite, p.targets, file);
  if (plan.sha256 !== a.plan_sha256)
    reject("plan changed during approval verification");
  const allowed = new Set(
    plan.assigned
      .filter((r) => r.method === "skills")
      .map((r) => key(r.case_id, r.target_id)),
  );
  if (a.pairs.some((r) => !allowed.has(key(r.case_id, r.target_id))))
    reject("confirmation outside Skills assignments");
}
