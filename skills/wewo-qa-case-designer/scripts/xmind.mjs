import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ValidationFailure,
  clone,
  loadJson,
  writeBytes,
  writeJson,
  readBytes,
  fileHash,
  sha256,
  existsFile,
  publishBatch,
  uuid,
  operation,
  current,
  questionRefs,
} from "../../../tooling/runtime/core.mjs";
import {
  JSZip,
  readZip,
  loadExcel,
  wrappedLines,
  cellText,
} from "../../../tooling/runtime/office.mjs";
import { translator, outputLanguage } from "./labels.mjs";
import { validateStructure } from "./design.mjs";
import { validateManifestFile } from "../../../tooling/runtime/validation.mjs";
import {
  renderCaseWorkbooks,
  validateCaseWorkbooks,
  renderClarification,
  validateClarification,
} from "./workbooks.mjs";
const stable = (s) =>
  crypto.createHash("sha1").update(s).digest("hex").slice(0, 26);
const xmlText = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const element = (name, text) =>
  text === "" ? `<${name} />` : `<${name}>${xmlText(text)}</${name}>`;
export function topicTitle(n, language) {
  if (n.id === "TP-ROOT") return n.title;
  const sep = language === "zh-CN" ? "｜" : " | ",
    tr = translator(language);
  return (
    n.id +
    sep +
    (n.status === "pending"
      ? tr("待确认") + " [" + (n.question_refs ?? []).join(", ") + "]" + sep
      : "") +
    n.title
  );
}
export function topicNote(n, language) {
  const tr = translator(language),
    sep = language === "zh-CN" ? "：" : ": ",
    field = (label, value) => tr(label) + sep + value,
    lines = [
      field("编号", n.id),
      field("类型", n.kind),
      field("状态", n.status),
    ];
  for (const [k, label] of [
    ["requirement_unit_refs", "需求片段"],
    ["trace_refs", "追溯"],
  ])
    if (n[k]?.length) lines.push(field(label, n[k].join(", ")));
  if ("automation_candidate" in n)
    lines.push(field("自动化候选", tr(n.automation_candidate ? "是" : "否")));
  if (n.rationale) lines.push(field("依据", n.rationale));
  if (n.notes) lines.push(n.notes);
  if (n.rule_refs?.length)
    lines.push(field("业务规则", n.rule_refs.join(", ")));
  if (n.verification)
    for (const [k, label] of [
      ["condition", "条件"],
      ["action", "动作"],
      ["expected", "预期"],
    ])
      lines.push(
        field(
          label,
          n.verification[k] ?? tr("待确认") + ": " + questionRefs(n).join(", "),
        ),
      );
  return lines.join("\n");
}
export async function renderXmind(
  d,
  format = "legacy",
  { draft = false } = {},
) {
  if (d.stage === "draft" && !draft)
    throw new ValidationFailure([
      "draft test points must retain the visible draft label",
    ]);
  if (!["legacy", "zen"].includes(format))
    throw new ValidationFailure(["unsupported XMind format"]);
  d = clone(d);
  const language = outputLanguage(d),
    tr = translator(language);
  if (draft) {
    d.tree.title =
      tr("草案（待确认）") +
      (language === "zh-CN" ? "｜" : " | ") +
      d.tree.title;
    d.tree.notes =
      tr("供评审的草案，尚未成为已确认的用例或执行基线。") +
      (d.tree.notes ? "\n" + d.tree.notes : "");
  }
  const stamp = String(Date.parse(d.generated_at)),
    sheetId = stable("sheet:" + d.project.artifact_id),
    files = {};
  if (format === "zen") {
    function topic(n) {
      return {
        id: stable(n.id),
        class: "topic",
        title: topicTitle(n, language),
        notes: { plain: { content: topicNote(n, language) } },
        labels: [n.kind, n.status],
        ...(n.children.length
          ? { children: { attached: n.children.map(topic) } }
          : {}),
      };
    }
    files["content.json"] = JSON.stringify([
      {
        id: sheetId,
        class: "sheet",
        title: d.project.requirement + " " + tr("测试点"),
        rootTopic: topic(d.tree),
      },
    ]);
    files["metadata.json"] = JSON.stringify({
      creator: { name: "Wewo QA Case Designer" },
      dataStructureVersion: "2",
    });
    files["manifest.json"] = JSON.stringify({
      "file-entries": { "content.json": {}, "metadata.json": {} },
    });
  } else {
    function topic(n) {
      return (
        `<topic id="${stable(n.id)}" timestamp="${stamp}"${n.id === "TP-ROOT" ? ' structure-class="org.xmind.ui.logic.right"' : ""}>` +
        element("title", topicTitle(n, language)) +
        "<notes>" +
        element("plain", topicNote(n, language)) +
        "</notes><labels>" +
        [n.kind, n.status].map((v) => element("label", v)).join("") +
        "</labels>" +
        (n.children.length
          ? '<children><topics type="attached">' +
            n.children.map(topic).join("") +
            "</topics></children>"
          : "") +
        "</topic>"
      );
    }
    files["content.xml"] =
      "<?xml version='1.0' encoding='utf-8'?>\n" +
      `<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" version="2.0"><sheet id="${sheetId}" timestamp="${stamp}">` +
      topic(d.tree) +
      element("title", d.project.requirement + " " + tr("测试点")) +
      "</sheet></xmap-content>";
    const created =
      new Date(d.generated_at).toISOString().slice(0, 19).replace("T", " ") +
      " UTC";
    files["meta.xml"] =
      '<?xml version="1.0" encoding="UTF-8"?><meta xmlns="urn:xmind:xmap:xmlns:meta:2.0" version="2.0"><Author><Name>Wewo QA</Name><Email/><Org>Wewo</Org></Author><Create><Time>' +
      created +
      "</Time></Create><Creator><Name>Wewo QA Case Designer</Name><Version>0.3</Version></Creator></meta>";
    files["styles.xml"] =
      '<?xml version="1.0" encoding="UTF-8"?><xmap-styles xmlns="urn:xmind:xmap:xmlns:style:2.0" version="2.0"><automatic-styles/><master-styles/></xmap-styles>';
    files["META-INF/manifest.xml"] =
      '<?xml version="1.0" encoding="UTF-8"?><manifest xmlns="urn:xmind:xmap:xmlns:manifest:1.0"><file-entry full-path="content.xml" media-type="text/xml"/><file-entry full-path="meta.xml" media-type="text/xml"/><file-entry full-path="styles.xml" media-type="text/xml"/><file-entry full-path="META-INF/" media-type=""/><file-entry full-path="META-INF/manifest.xml" media-type="text/xml"/></manifest>';
  }
  const zip = new JSZip(),
    date = new Date(Math.max(Date.UTC(1980, 0, 1), Date.parse(d.generated_at)));
  for (const [name, content] of Object.entries(files))
    zip.file(name, content, {
      date,
      createFolders: false,
      unixPermissions: 0o600,
    });
  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    platform: "UNIX",
  });
}
export const PUBLIC = [
  "requirement-clarifications.xlsx",
  "test-points.xmind",
  "test-cases.smoke.xlsx",
  "test-cases.regression.xlsx",
  "test-cases.full.xlsx",
];
export async function validateDelivery(root, { draft = false } = {}) {
  const errors = [],
    allowed = [
      ...PUBLIC,
      ".qa-state",
      "test-execution-report.xlsx",
      "test-report",
    ];
  if (!fs.existsSync(path.join(root, ".qa-state")))
    errors.push("internal baselines must be under .qa-state");
  for (const n of PUBLIC)
    if (!existsFile(path.join(root, n)))
      errors.push("missing tester deliverable: " + n);
  for (const n of fs.readdirSync(root))
    if (!allowed.includes(n))
      errors.push(
        "not a tester deliverable; move task-owned scratch/state to private workspace: " +
          n,
      );
  if (errors.length) throw new ValidationFailure(errors);
  const p = path.join(root, ".qa-state/design.json"),
    d = loadJson(p);
  validateStructure(d, { final: !draft, requireTree: true });
  await validateCaseWorkbooks(p, { draft });
  await validateClarification(p);
  const actual = await readZip(path.join(root, "test-points.xmind")),
    format = actual.file("content.xml") ? "legacy" : "zen",
    content = format === "legacy" ? "content.xml" : "content.json",
    expected = await readZip(await renderXmind(d, format, { draft }));
  if (
    !actual.file(content) ||
    !Buffer.from(await actual.file(content).async("nodebuffer")).equals(
      await expected.file(content).async("nodebuffer"),
    )
  )
    throw new ValidationFailure([
      "delivered XMind differs from confirmed test points",
    ]);
}
export async function layoutReport(root) {
  const risks = [];
  for (const name of fs.readdirSync(root).filter((n) => n.endsWith(".xlsx"))) {
    const book = await loadExcel(path.join(root, name));
    for (const sheet of book.worksheets) {
      if (sheet.state !== "visible") continue;
      sheet.eachRow((row, r) => {
        if (r < 2) return;
        row.eachCell((cell) => {
          const needed =
              wrappedLines(
                cellText(cell),
                sheet.getColumn(cell.col).width ?? 24,
              ) *
                16 +
              10,
            actual = row.height ?? 15;
          if (needed > actual + 1)
            risks.push({
              file: name,
              sheet: sheet.name,
              cell: cell.address,
              estimated_height: needed,
              row_height: actual,
              reason: needed > 409 ? "row-height-limit" : "layout-needs-review",
            });
        });
      });
    }
  }
  return risks;
}
function copySourceCache(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name),
      to = path.join(destination, entry.name);
    if (entry.isDirectory()) copySourceCache(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else throw new ValidationFailure(["unsupported source cache entry: " + from]);
  }
}

export async function buildDelivery(root, stage = "draft") {
  return operation(async () => {
    root = path.resolve(root);
    if (!["clarification", "draft", "final"].includes(stage))
      throw new ValidationFailure(["unknown delivery stage"]);
    const state = path.join(root, ".qa-state"),
      p = path.join(state, "design.json");
    if (!existsFile(p))
      throw new ValidationFailure(["missing .qa-state/design.json"]);
    if (stage === "clarification" && loadJson(p).cases.length)
      throw new ValidationFailure([
        "existing cases require draft/final delivery; retain their clarification links",
      ]);
    const names = stage === "clarification" ? PUBLIC.slice(0, 1) : PUBLIC,
      expected = Object.fromEntries(
        names.map((n) => {
          const p = path.join(root, n);
          return [p, existsFile(p) ? fileHash(p) : null];
        }),
      ),
      token = uuid(),
      staging = path.join(state, "work/delivery", token),
      stagedState = path.join(staging, ".qa-state");
    fs.mkdirSync(stagedState, { recursive: true });
    const bytes = readBytes(p),
      digest = sha256(bytes);
    writeBytes(path.join(stagedState, "design.json"), bytes);
    const sourceCache = path.join(state, "source-cache");
    // Recursive cpSync on Windows Node 24.14.0 can corrupt Unicode paths.
    if (fs.existsSync(sourceCache))
      copySourceCache(sourceCache, path.join(stagedState, "source-cache"));
    for (const n of names)
      if (existsFile(path.join(root, n)))
        writeBytes(path.join(staging, n), readBytes(path.join(root, n)));
    const staged = path.join(stagedState, "design.json"),
      start = performance.now(),
      timings = {};
    let tick = start;
    const mark = (name) => {
      const end = performance.now();
      timings[name] = Math.round(end - tick);
      tick = end;
    };
    if (stage !== "clarification") {
      const points = await validateManifestFile(staged, {
        final: stage === "final",
      });
      validateStructure(points, {
        final: stage === "final",
        requireTree: true,
      });
      mark("validate_design_ms");
      writeBytes(
        path.join(staging, "test-points.xmind"),
        await renderXmind(points, "legacy", { draft: stage === "draft" }),
      );
      mark("render_xmind_ms");
      await renderCaseWorkbooks(staged, { draft: stage === "draft" });
      mark("render_case_workbooks_ms");
    }
    await renderClarification(staged);
    mark("render_clarification_ms");
    if (stage === "clarification") await validateClarification(staged);
    else await validateDelivery(staging, { draft: stage === "draft" });
    mark("readback_validation_ms");
    const risks = await layoutReport(staging);
    mark("layout_check_ms");
    if (sha256(fs.readFileSync(p)) !== digest)
      throw new ValidationFailure(["baseline changed during delivery: " + p]);
    await publishBatch(
      new Map(
        names.map((n) => [
          path.join(root, n),
          readBytes(path.join(staging, n)),
        ]),
      ),
      path.join(state, "work/transactions"),
      expected,
    );
    mark("publish_ms");
    const report = {
        stage,
        outputs: names.map((n) => path.join(root, n)),
        layout_review: risks,
        elapsed_ms: Math.round(performance.now() - start),
        timings,
        metrics: current()?.metrics ?? {},
      },
      reportPath = path.join(state, "work/performance", token + ".json");
    writeJson(reportPath, report);
    return { ...report, report: reportPath };
  });
}
