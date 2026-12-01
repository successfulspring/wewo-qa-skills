import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture, temp, artifactSet } from "./helpers.mjs";
import {
  clone,
  canonical,
  sha256,
  loadJson,
  writeJson,
  writeBytes,
  fileHash,
  operation,
  parseJson,
  publishBatch,
  questionRefs,
  SUITES,
} from "../tooling/runtime/core.mjs";
import {
  loadExcel,
  ExcelJS,
  workbookBytes,
  readZip,
  wrappedLines,
} from "../tooling/runtime/office.mjs";
import { validateManifest } from "../tooling/runtime/validation.mjs";
import {
  applyDesign,
  normalize,
} from "../skills/wewo-qa-case-designer/scripts/design.mjs";
import {
  renderCaseWorkbooks,
  readCaseWorkbook,
  validateCaseWorkbooks,
  importCaseWorkbooks,
  renderClarification,
  readClarification,
  importAnswers,
  protectAnswers,
  validateClarification,
  comparisonCells,
  comparisonValue,
} from "../skills/wewo-qa-case-designer/scripts/workbooks.mjs";
import {
  renderXmind,
  buildDelivery,
  validateDelivery,
} from "../skills/wewo-qa-case-designer/scripts/xmind.mjs";
import {
  translator,
  LEGACY_HEADERS,
} from "../skills/wewo-qa-case-designer/scripts/labels.mjs";

const badDesigns = {
  "duplicate case ID": (d) => d.cases.push(clone(d.cases[0])),
  "duplicate source": (d) => d.sources.push(clone(d.sources[0])),
  "unread source": (d) => (d.sources[0].read_status = "unread"),
  "excluded source": (d) => (d.sources[0].scope = "excluded"),
  "unknown anchor": (d) =>
    (d.tree.children[0].children[0].trace_refs = ["SRC-001#missing"]),
  "missing verification": (d) =>
    delete d.tree.children[0].children[0].verification,
  "duplicate point": (d) =>
    d.tree.children[0].children.push(clone(d.tree.children[0].children[0])),
  "uncovered point": (d) => {
    const n = clone(d.tree.children[0].children[0]);
    n.id = "TP-UNCOVERED";
    d.tree.children[0].children.push(n);
  },
  "group used for coverage": (d) => (d.cases[0].test_point_refs = ["TP-ROOT"]),
  "missing full": (d) =>
    (d.cases[0].suite_membership = ["smoke", "regression"]),
  "smoke without regression": (d) =>
    (d.cases[0].suite_membership = ["smoke", "full"]),
  "missing suite rationale": (d) => delete d.cases[0].suite_rationale,
  "review pending": (d) => (d.review.status = "pending"),
  "review without notes": (d) => (d.review.notes = ""),
  "draft execution": (d) => (d.stage = "draft"),
  "missing actual confirmation": (d) => delete d.confirmation,
  "company scope missing": (d) => delete d.cases[0].scope_review,
  "economic case": (d) => (d.cases[0].scope_review.category = "economic"),
  "Sage case": (d) => (d.cases[0].scope_review.category = "sage"),
  "customer case": (d) => (d.cases[0].scope_review.category = "customer"),
  "scope rationale missing": (d) => (d.cases[0].scope_review.reason = ""),
  "unknown case runtime": (d) =>
    d.cases[0].runtime_requirement_refs.push("RT-UNKNOWN"),
  "credential in plaintext": (d) => {
    const r = d.runtime_requirements.find((r) => r.sensitive);
    r.sensitive = false;
  },
  "sensitive user-input": (d) =>
    (d.runtime_requirements.find((r) => r.sensitive).collection = "user-input"),
  "unbound assertion": (d) =>
    d.cases[0].steps.forEach((s) => (s.assertion_refs = [])),
  "missing target assessment": (d) => d.cases[0].automation.pop(),
  "out-of-scope target": (d) => (d.project.targets[0].in_scope = false),
  "changed frozen expectation": (d) =>
    (d.cases[0].assertions[0].expected = "Unconfirmed rule"),
  "duplicate assertion": (d) =>
    d.cases[0].assertions.push(clone(d.cases[0].assertions[0])),
  "missing comparison": (d) => delete d.cases[0].assertions[0].check,
  "number comparator boolean": (d) =>
    Object.assign(d.cases[0].assertions[0].check, {
      kind: "number-equals",
      expected_value: true,
    }),
  "empty contains": (d) =>
    Object.assign(d.cases[0].assertions[0].check, {
      kind: "contains",
      expected_value: "",
    }),
  "external effect no confirmation": (d) =>
    (d.cases[0].safety = {
      impact: "external",
      requires_confirmation: false,
      cleanup_steps: [],
    }),
  "variant self": (d) => (d.cases[0].variant_of = d.cases[0].id),
  "unsupported language": (d) => (d.project.output_language = "xx"),
};
for (const [name, mutate] of Object.entries(badDesigns))
  test("reject design: " + name, () =>
    operation(async () => {
      const d = fixture();
      mutate(d);
      assert.throws(() => validateManifest(d));
    }),
  );
for (const language of ["zh-CN", "en"])
  test(
    language +
      " complete suite roundtrip, row sorting, literal comparison types",
    async (t) => {
      const f = await artifactSet(temp(t), { language });
      await validateCaseWorkbooks(f.manifestPath);
      for (const suite of SUITES) {
        const p = path.join(f.root, `test-cases.${suite}.xlsx`),
          d = await readCaseWorkbook(p);
        assert.deepEqual(d.edited, f.manifest);
        const b = await loadExcel(p),
          sheet = b.getWorksheet(language === "en" ? "Test Cases" : "测试用例");
        assert.equal(
          sheet.rowCount - 1,
          f.manifest.cases.filter((c) => c.suite_membership.includes(suite))
            .length,
        );
      }
      for (const value of [
        "",
        null,
        true,
        false,
        0,
        12.5,
        ["a", "a"],
        { x: "金额字面值" },
      ]) {
        const tr = translator(language),
          cells = comparisonCells({ expected_value: value }, tr);
        assert.deepEqual(comparisonValue(...cells, tr), {
          expected_value: value,
        });
      }
    },
  );
test("edited overlap is imported once; conflicting edits and formula edits block", async (t) => {
  const f = await artifactSet(temp(t));
  const p = path.join(f.root, "test-cases.smoke.xlsx"),
    b = await loadExcel(p);
  b.getWorksheet("测试用例").getCell("C2").value = "Changed title";
  writeBytes(p, await workbookBytes(b));
  await assert.rejects(validateCaseWorkbooks(f.manifestPath));
  const merged = await importCaseWorkbooks(f.manifestPath);
  assert.equal(merged.cases.length, f.manifest.cases.length);
  assert.equal(
    merged.cases.find((c) => c.id === f.manifest.cases[0].id).title,
    "Changed title",
  );
  assert.equal(merged.review.status, "pending");
  await assert.rejects(
    renderCaseWorkbooks(f.manifestPath),
    /unreviewed edits/u,
  );
  const reg = path.join(f.root, "test-cases.regression.xlsx"),
    r = await loadExcel(reg);
  r.getWorksheet("测试用例").getCell("C2").value = "Conflicting title";
  writeBytes(reg, await workbookBytes(r));
  await assert.rejects(
    importCaseWorkbooks(f.manifestPath),
    /conflicting edits/u,
  );
  b.getWorksheet("测试用例").getCell("C2").value = { formula: "1+1" };
  writeBytes(p, await workbookBytes(b));
  await assert.rejects(readCaseWorkbook(p), /formulas/u);
});
test("metadata, generated rows and wrong-suite substitution cannot authorize execution", async (t) => {
  const f = await artifactSet(temp(t)),
    p = path.join(f.root, "test-cases.smoke.xlsx"),
    original = fs.readFileSync(p);
  for (const mutate of [
    (b) => (b.getWorksheet("_baseline").getCell("B5").value = "bad hash"),
    (b) => (b.getWorksheet("设计依据").getCell("F2").value = "Invented source"),
    (b) => b.addWorksheet("Extra"),
    (b) => (b.getWorksheet("测试用例").getCell("B2").value = "Invented path"),
  ]) {
    const b = await loadExcel(p);
    mutate(b);
    writeBytes(p, await workbookBytes(b));
    await assert.rejects(readCaseWorkbook(p));
    writeBytes(p, original);
  }
  writeBytes(p, fs.readFileSync(path.join(f.root, "test-cases.full.xlsx")));
  await assert.rejects(
    validateCaseWorkbooks(f.manifestPath),
    /filename and suite/u,
  );
});
test("apply uses compare-and-swap, keeps history and does not duplicate no-op revision", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json"),
    d = fixture();
  await applyDesign(p, d, { reviewNotes: "Synthetic review" });
  const before = fileHash(p),
    saved = loadJson(p);
  await applyDesign(p, saved, { baseSha256: before });
  assert.equal(fileHash(p), before);
  saved.cases[0].title = "Reviewed revision";
  await assert.rejects(
    applyDesign(p, saved, {
      baseSha256: "0".repeat(64),
      reviewNotes: "Synthetic review",
    }),
    /stale/u,
  );
  await applyDesign(p, saved, {
    baseSha256: before,
    reviewNotes: "Synthetic review",
  });
  assert.ok(
    fs.existsSync(path.join(root, ".qa-state/history", before + ".json")),
  );
  assert.equal(loadJson(p).cases[0].title, "Reviewed revision");
});
test("five-file delivery retains the authored tree in legacy and Zen XMind", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json"),
    d = fixture();
  writeJson(p, d);
  const report = await buildDelivery(root, "final");
  assert.equal(report.outputs.length, 5);
  await validateDelivery(root);
  for (const format of ["legacy", "zen"]) {
    const zip = await readZip(await renderXmind(d, format)),
      text = await zip
        .file(format === "legacy" ? "content.xml" : "content.json")
        .async("string");
    assert.ok(text.includes(d.tree.children[0].title));
    assert.ok(
      text.indexOf(d.tree.children[0].children[0].title) <
        text.indexOf(d.tree.children[0].children[1].title),
    );
  }
  writeBytes(path.join(root, "notes.txt"), "unexpected public scratch");
  await assert.rejects(validateDelivery(root), /not a tester deliverable/u);
});
test("draft pending expectations remain non-executable and visibly labeled", async (t) => {
  const root = temp(t),
    d = fixture();
  d.stage = "draft";
  d.review = { status: "pending" };
  const q = {
    id: "Q2.1",
    description: "Which name?",
    impact: "Nickname",
    source_refs: ["SRC-001"],
    status: "open",
    answers: [],
  };
  d.questions.push(q);
  const leaf = d.tree.children[0].children[1],
    a = d.cases[0].assertions[1];
  Object.assign(leaf, { status: "pending", question_refs: [q.id] });
  delete leaf.verification.expected;
  Object.assign(a, { status: "pending", question_refs: [q.id] });
  delete a.expected;
  delete a.check;
  validateManifest(d, { final: false });
  assert.throws(() => validateManifest(d));
  const p = path.join(root, "design.json");
  writeJson(p, d);
  await renderCaseWorkbooks(p, { draft: true });
  assert.deepEqual(
    (await readCaseWorkbook(path.join(root, "test-cases.full.xlsx"))).edited,
    d,
  );
  await assert.rejects(renderXmind(d));
  const zip = await readZip(await renderXmind(d, "legacy", { draft: true }));
  assert.match(
    await zip.file("content.xml").async("string"),
    /草案（待确认）/u,
  );
});
test("clarification replies stay literal, protected and independent of approval", async (t) => {
  const root = temp(t),
    d = fixture();
  d.stage = "clarification";
  d.cases = [];
  d.runtime_requirements = [];
  delete d.tree;
  delete d.confirmation;
  d.review = { status: "pending" };
  d.decisions = [];
  d.questions = [
    {
      id: "Q1.1",
      description: "允许重复提交吗？",
      impact: "重复提交结果",
      source_refs: ["SRC-001"],
      status: "open",
      answers: [],
      options: ["忽略", "提示"],
    },
  ];
  const p = path.join(root, "design.json");
  writeJson(p, d);
  const output = await renderClarification(p),
    book = await loadExcel(output);
  assert.equal(book.getWorksheet("需求澄清").getRow(2).cellCount, 5);
  book.getWorksheet("需求澄清").getCell("C3").value = "待定；请保留原文";
  writeBytes(output, await workbookBytes(book));
  assert.equal((await importAnswers(p)).responses[0].text, "待定；请保留原文");
  assert.equal(loadJson(p).questions[0].status, "open");
  await assert.rejects(protectAnswers(p, d), /unreviewed/u);
  await assert.rejects(validateClarification(p));
  book.getWorksheet("需求澄清").getCell("E3").value = "伪造确认";
  writeBytes(output, await workbookBytes(book));
  await assert.rejects(
    readClarification(output),
    /only the clarification answer/u,
  );
});
test("no question inventory and resolved history are still readable in English", async (t) => {
  const f = await artifactSet(temp(t), { language: "en" });
  f.manifest.questions = [];
  f.manifest.decisions = [];
  f.manifest.cases = [];
  f.manifest.runtime_requirements = [];
  delete f.manifest.tree;
  delete f.manifest.confirmation;
  f.manifest.stage = "clarification";
  f.manifest.review = { status: "pending" };
  writeJson(f.manifestPath, f.manifest);
  const p = await renderClarification(f.manifestPath);
  assert.deepEqual((await importAnswers(f.manifestPath)).responses, []);
  const book = await loadExcel(p);
  assert.match(
    book.getWorksheet("Requirement Clarification").getCell("A1").value,
    /no open questions/u,
  );
});
test("JSON rejects duplicate keys and nonfinite values; session detects external file changes", async (t) => {
  for (const s of [
    '{"x":1,"x":2}',
    '{"x":NaN}',
    '{"x":1e999}',
    '{"x":9007199254740993}',
  ])
    assert.throws(() => parseJson(s));
  const p = path.join(temp(t), "file.json");
  writeJson(p, { x: 1 });
  await assert.rejects(
    operation(async () => {
      const d = loadJson(p);
      d.x = 9;
      assert.equal(loadJson(p).x, 1);
      fs.writeFileSync(p, '{"x":2}');
    }),
    /input changed/u,
  );
});
test("batch rollback restores completed writes and preserves a concurrent edit", async (t) => {
  const root = temp(t),
    a = path.join(root, "a"),
    b = path.join(root, "b");
  writeBytes(a, "old a");
  writeBytes(b, "old b");
  const original = fs.renameSync;
  let n = 0;
  fs.renameSync = (from, to) => {
    if (to === b) {
      fs.writeFileSync(a, "concurrent");
      throw new Error("synthetic replacement failure");
    }
    n++;
    return original(from, to);
  };
  try {
    await assert.rejects(
      publishBatch(
        new Map([
          [a, "new a"],
          [b, "new b"],
        ]),
        path.join(root, "journal"),
      ),
    );
  } finally {
    fs.renameSync = original;
  }
  assert.equal(fs.readFileSync(a, "utf8"), "concurrent");
  assert.equal(fs.readFileSync(b, "utf8"), "old b");
});
test("CJK wrapping accounts for word breaks and retains large business text", () => {
  assert.ok(wrappedLines("1. " + "中文".repeat(40), 20) > 4);
  const d = fixture();
  d.cases[0].notes = "很长的业务内容".repeat(200);
  assert.equal(normalize(d).cases[0].notes, d.cases[0].notes);
});

for (const language of ["zh-CN", "en"])
  test(
    language +
      " legacy clarification preserves literal replies through five-column migration",
    async (t) => {
      const root = temp(t),
        d = fixture();
      Object.assign(d, {
        stage: "clarification",
        cases: [],
        runtime_requirements: [],
        decisions: [],
        review: { status: "pending" },
        questions: [
          {
            id: "Q2.1",
            description: "允许重复提交吗？",
            impact: "提交结果",
            source_refs: ["SRC-001"],
            status: "open",
            answers: [],
          },
        ],
      });
      delete d.tree;
      delete d.confirmation;
      d.project.output_language = language;
      const p = path.join(root, "design.json");
      writeJson(p, d);
      const tr = translator(language),
        q = d.questions[0],
        rows = [
          [
            q.id,
            q.source_refs.join("\n"),
            q.description,
            q.impact,
            "",
            "",
            "",
            tr("待确认"),
            "",
            "",
            "",
            tr("否"),
          ],
        ],
        book = new ExcelJS.Workbook();
      tr.addTable(book, "需求澄清", LEGACY_HEADERS, rows);
      tr.addTable(book, "使用说明", ["项目", "说明"], []);
      const meta = book.addWorksheet("_baseline", { state: "veryHidden" }),
        payload = canonical({ language, rows, questions: { [q.id]: q } });
      meta.addRows([
        ["format", "2.0"],
        ["sha256", sha256(payload)],
        ["payload", payload],
      ]);
      const output = path.join(root, "requirement-clarifications.xlsx");
      writeBytes(output, await workbookBytes(book));
      book.getWorksheet(tr("需求澄清")).getCell("I2").value =
        "待定😀\n需负责人确认";
      writeBytes(output, await workbookBytes(book));
      assert.deepEqual((await importAnswers(p)).responses, [
        { question_id: q.id, text: "待定😀\n需负责人确认" },
      ]);
      const editedHash = fileHash(output);
      await assert.rejects(
        renderClarification(p),
        /unreviewed clarification answer/u,
      );
      assert.equal(fileHash(output), editedHash);
      q.answers.push({
        text: "待定😀\n需负责人确认",
        evidence_ref: "synthetic://legacy-reply",
        recorded_at: "2026-12-01T01:00:00Z",
      });
      writeJson(p, d);
      await renderClarification(p);
      await validateClarification(p);
      const { baseline, rows: current } = await readClarification(output);
      assert.equal(baseline._format, "3.0");
      assert.equal(current[0][2], "待定😀\n需负责人确认");
      assert.equal(baseline.questions[q.id].status, "open");
    },
  );
