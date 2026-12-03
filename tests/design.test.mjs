import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  fixture,
  businessFixture,
  preparationChanges,
  temp,
  artifactSet,
} from "./helpers.mjs";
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
  applyDesignChanges,
  mergeDesignChanges,
  designCounts,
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

test("business design shorthand preserves authored outcomes and all suite views without guessing execution", async (t) => {
  const d = businessFixture(),
    authored = clone(d),
    root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  delete d.schema_version;
  for (const c of d.cases) {
    const assertions = c.assertions;
    delete c.assertions;
    delete c.automation;
    delete c.runtime_requirement_refs;
    for (const s of c.steps) {
      s.checks = s.assertion_refs.map((id) => {
        const a = assertions.find((x) => x.id === id);
        return {
          point: a.test_point_refs[0],
          observation: a.observation,
          targets: a.target_ids,
        };
      });
      delete s.assertion_refs;
    }
  }
  const n = normalize(d);
  assert.equal(n.schema_version, "3.1");
  assert.deepEqual(n.tree, normalize(authored).tree);
  for (const [i, c] of n.cases.entries()) {
    assert.deepEqual(
      c.steps.map((s) => [s.action, s.expected]),
      authored.cases[i].steps.map((s) => [s.action, s.expected]),
    );
    assert.deepEqual(
      c.assertions.map((a) => [a.expected, a.observation, a.target_ids]),
      authored.cases[i].assertions.map((a) => [
        a.expected,
        a.observation,
        a.target_ids,
      ]),
    );
    assert.deepEqual(c.automation, []);
    assert.ok(
      c.assertions.every((a) => !a.check && !a.required_evidence.length),
    );
  }
  const stored = await applyDesign(p, d, {
    reviewNotes:
      "Synthetic source, observations and suite comparison completed.",
  });
  await buildDelivery(root, "final");
  for (const suite of SUITES) {
    const read = await readCaseWorkbook(
      path.join(root, "test-cases." + suite + ".xlsx"),
    );
    assert.deepEqual(read.edited, stored);
  }
  const ambiguous = clone(d);
  delete ambiguous.cases[0].steps[0].checks[0].targets;
  assert.throws(() => normalize(ambiguous), /multi-target/);
  const wrongLeaf = clone(d);
  wrongLeaf.cases[0].steps[0].checks[0].point = "TP-MISSING";
  assert.throws(() => normalize(wrongLeaf), /unknown leaf/);
  const old = clone(n);
  old.schema_version = "3.0";
  assert.throws(() => validateManifest(old));
  const bad = clone(n);
  bad.cases[0].assertions[0].expected = "invented";
  assert.throws(() => validateManifest(bad), /expectation differs/);
});

test("first delivery preserves CRLF source and reply text without bypassing generated-sheet edit protection", async (t) => {
  const root = temp(t),
    d = businessFixture(),
    p = path.join(root, ".qa-state/design.json");
  const literal =
    "Confirmed answer:\r\n  first line\rsecond line\nLiteral entity &#13; remains text.";
  d.sources[0].excerpts[0].content += "\r\n" + literal;
  d.decisions[0].resolution += "\r\n" + literal;
  d.cases[0].preconditions.push(literal);
  await applyDesign(p, d, {
    reviewNotes: "Synthetic mixed-newline source and business review.",
  });
  const original = loadJson(p);
  await buildDelivery(root, "final");
  const bookPath = path.join(root, "test-cases.full.xlsx");
  assert.deepEqual((await readCaseWorkbook(bookPath)).edited, original);
  const book = await loadExcel(bookPath);
  const cell = book.getWorksheet("设计依据").getCell("F2");
  assert.ok(cell.value.includes(literal));
  cell.value = cell.value.replace("first line", "changed meaning");
  writeBytes(bookPath, await workbookBytes(book));
  await assert.rejects(
    readCaseWorkbook(bookPath),
    /generated design rows changed/,
  );
});

test("business shorthand keeps unknown outcomes pending through English draft roundtrip", async (t) => {
  const d = businessFixture(),
    p = path.join(temp(t), "design.json");
  d.project.output_language = "en";
  d.stage = "draft";
  d.review = { status: "pending" };
  const q = {
    id: "Q2.1",
    description: "Which nickname?",
    impact: "Displayed identity",
    source_refs: ["SRC-001"],
    status: "open",
    answers: [],
  };
  d.questions.push(q);
  const leaf = d.tree.children[0].children[1];
  Object.assign(leaf, { status: "pending", question_refs: [q.id] });
  delete leaf.verification.expected;
  const c = d.cases[0],
    assertions = c.assertions;
  c.steps[0] = {
    action: c.steps[0].action,
    checks: assertions.map((a) => ({
      point: a.test_point_refs[0],
      observation: a.observation,
      targets: a.target_ids,
    })),
  };
  c.assertions = [];
  const saved = await applyDesign(p, d);
  assert.match(saved.cases[0].steps[0].expected, /Pending: Q2.1/);
  assert.ok(
    saved.cases[0].assertions.some(
      (a) => a.status === "pending" && !a.expected && !a.check,
    ),
  );
  assert.throws(() => validateManifest(saved), /pending/);
  await renderCaseWorkbooks(p, { draft: true });
  assert.deepEqual(
    (await readCaseWorkbook(path.join(path.dirname(p), "test-cases.full.xlsx")))
      .edited,
    saved,
  );
});

test("execution-only preparation preserves business review and rejects business edits atomically", async (t) => {
  const root = temp(t),
    p = path.join(root, "design.json"),
    d = businessFixture();
  const original = await applyDesign(p, d, {
    reviewNotes: "Synthetic business review completed.",
  });
  const prepared = fixture(),
    changes = preparationChanges(prepared);
  const digest = fileHash(p),
    options = {
      baseSha256: digest,
      executionOnly: true,
      changeNote:
        "Synthetic execution routes and observations prepared against fixture.",
    };
  for (const extra of [
    {
      op: "update",
      collection: "cases",
      id: d.cases[0].id,
      value: { title: "changed business" },
    },
    {
      op: "update",
      collection: "design",
      value: { review: { notes: "forged review" } },
    },
    {
      op: "update",
      collection: "cases",
      id: d.cases[0].id,
      value: { suite_membership: ["full"] },
    },
  ]) {
    await assert.rejects(
      applyDesignChanges(p, [...changes, extra], options),
      /unchanged business/,
    );
    assert.equal(fileHash(p), digest);
  }
  await assert.rejects(
    applyDesignChanges(p, changes, { ...options, changeNote: null }),
    /actual change note/,
  );
  await applyDesignChanges(p, changes, options);
  const result = loadJson(p);
  assert.equal(result.stage, "final");
  assert.deepEqual(result.review, original.review);
  assert.deepEqual(result.tree, original.tree);
  assert.deepEqual(
    result.cases.map((c) => c.steps),
    original.cases.map((c) => c.steps),
  );
  assert.deepEqual(result.runtime_requirements, prepared.runtime_requirements);
  assert.match(
    loadJson(path.join(root, "history", digest + ".json")).change_note,
    /execution routes/,
  );
  await renderCaseWorkbooks(p);
  await validateCaseWorkbooks(p);
});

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
test("incremental updates retain omitted coverage, invalidate review and reject stale changes", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  await applyDesign(p, fixture(), {
    reviewNotes: "Synthetic baseline review",
  });
  const before = loadJson(p),
    digest = fileHash(p);
  const changes = [
    {
      op: "update",
      collection: "cases",
      id: before.cases[0].id,
      value: { title: "A clearer business title" },
    },
  ];
  const result = await applyDesignChanges(p, changes[0], {
    baseSha256: digest,
  });
  const after = loadJson(p);
  assert.equal(after.stage, "draft");
  assert.equal(after.review.status, "pending");
  assert.deepEqual(after.cases.slice(1), before.cases.slice(1));
  assert.deepEqual(after.cases[0].assertions, before.cases[0].assertions);
  assert.deepEqual(after.tree, before.tree);
  assert.deepEqual(after.questions, before.questions);
  assert.deepEqual(after.sources, before.sources);
  assert.deepEqual(result.before, result.after);
  assert.ok(
    fs.existsSync(path.join(root, ".qa-state/history", digest + ".json")),
  );
  await assert.rejects(
    applyDesignChanges(p, changes, { baseSha256: digest }),
    /stale/,
  );
});

test("incremental changes cannot silently replace child collections or remove covered content", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  await applyDesign(p, fixture(), { reviewNotes: "Synthetic review" });
  const d = loadJson(p),
    digest = fileHash(p);
  const invalid = [
    {
      op: "update",
      collection: "cases",
      id: d.cases[0].id,
      value: { assertions: [] },
    },
    {
      op: "update",
      collection: "tree",
      id: "TP-LOGIN",
      value: { children: [] },
    },
    { op: "remove", collection: "cases", id: d.cases[0].id },
    {
      op: "remove",
      collection: "cases",
      id: d.cases[0].id,
      reason: "Intentional removal but its points remain uncovered",
    },
    {
      op: "remove",
      collection: "tree",
      id: "TP-LOGIN",
      reason: "Cannot implicitly drop descendants",
    },
    {
      op: "move",
      collection: "tree",
      id: "TP-LOGIN",
      parent_id: "TP-LOGIN-SUCCESS",
    },
    {
      op: "update",
      collection: "cases",
      id: "QA-MISSING",
      value: { title: "Unknown" },
    },
    {
      op: "update",
      collection: "cases",
      id: d.cases[0].id,
      value: { suite_membership: ["full"] },
    },
    {
      op: "update",
      collection: "cases",
      id: d.cases[0].id,
      value: JSON.parse('{"__proto__":{"title":"bad"}}'),
    },
  ];
  for (const edit of invalid) {
    await assert.rejects(applyDesignChanges(p, [edit], { baseSha256: digest }));
    assert.equal(fileHash(p), digest);
  }
});

test("incremental additions and explicit removals preserve all suites and authored XMind branches", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  await applyDesign(p, fixture(), { reviewNotes: "Synthetic review" });
  const d = loadJson(p),
    extra = clone(d.cases[0]);
  extra.id = "QA-LOGIN-ALTERNATE-001";
  extra.title = "Synthetic second supported login entry";
  extra.assertions.forEach((a, i) => {
    const prior = a.id;
    a.id = "AS-ALTERNATE-" + i;
    extra.steps.forEach((s) => {
      s.assertion_refs = s.assertion_refs.map((id) =>
        id === prior ? a.id : id,
      );
    });
    delete a.expected;
  });
  await applyDesignChanges(
    p,
    [{ op: "add", collection: "cases", value: extra }],
    { baseSha256: fileHash(p) },
  );
  assert.equal(loadJson(p).cases.length, d.cases.length + 1);
  await applyDesignChanges(
    p,
    [
      {
        op: "remove",
        collection: "cases",
        id: extra.id,
        reason:
          "Synthetic owner confirmed this alternate entry is outside the agreed release",
      },
    ],
    { baseSha256: fileHash(p) },
  );
  const finalChanges = [
    { op: "update", collection: "design", value: { stage: "final" } },
  ];
  await applyDesignChanges(p, finalChanges, {
    baseSha256: fileHash(p),
    reviewNotes:
      "Rechecked original scope and suite selections after removing only the synthetic alternate entry",
  });
  assert.deepEqual(loadJson(p).cases, d.cases);
  await buildDelivery(root, "final");
  await validateDelivery(root);
  assert.deepEqual(
    (await readCaseWorkbook(path.join(root, "test-cases.full.xlsx"))).edited
      .cases,
    d.cases,
  );
  assert.deepEqual(designCounts(loadJson(p)), designCounts(d));
});

test("shared expectation changes require all affected assertions and preserve human edits", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  await applyDesign(p, fixture(), { reviewNotes: "Synthetic review" });
  const d = loadJson(p),
    leaf = d.tree.children[0].children[0];
  const treeChange = {
    op: "update",
    collection: "tree",
    id: leaf.id,
    value: {
      verification: { ...leaf.verification, expected: "New confirmed home" },
    },
  };
  await assert.rejects(
    applyDesignChanges(p, [treeChange], { baseSha256: fileHash(p) }),
    /expectation differs/,
  );
  await applyDesignChanges(
    p,
    [
      treeChange,
      {
        op: "update",
        collection: "assertions",
        case_id: d.cases[0].id,
        id: d.cases[0].assertions[0].id,
        value: {
          expected: "New confirmed home",
          check: {
            ...d.cases[0].assertions[0].check,
            expected_value: "New confirmed home",
          },
        },
      },
    ],
    { baseSha256: fileHash(p) },
  );
  await buildDelivery(root, "draft");
  const bookPath = path.join(root, "test-cases.full.xlsx"),
    b = await loadExcel(bookPath);
  b.getWorksheet("测试用例").getCell("C2").value = "Human revised title";
  writeBytes(bookPath, await workbookBytes(b));
  const digest = fileHash(p);
  await assert.rejects(
    applyDesignChanges(
      p,
      [
        {
          op: "update",
          collection: "cases",
          id: d.cases[1].id,
          value: { title: "Unrelated title change" },
        },
      ],
      { baseSha256: digest },
    ),
    /unreviewed edits/,
  );
  assert.equal(fileHash(p), digest);
  assert.equal(
    (await loadExcel(bookPath)).getWorksheet("测试用例").getCell("C2").value,
    "Human revised title",
  );
});

test("unfinished module findings survive incremental edits and prevent premature finalization", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json"),
    d = fixture();
  d.stage = "draft";
  d.review = {
    status: "pending",
    findings: [
      {
        id: "REV-REMAINING",
        category: "coverage",
        scope_refs: ["SRC-001"],
        description: "Remaining cross-module review is not complete",
        status: "open",
      },
    ],
  };
  await applyDesign(p, d);
  await applyDesignChanges(
    p,
    [
      {
        op: "update",
        collection: "cases",
        id: d.cases[0].id,
        value: { title: "Partial module update" },
      },
    ],
    { baseSha256: fileHash(p) },
  );
  assert.deepEqual(loadJson(p).review.findings, d.review.findings);
  for (const review of [undefined, { findings: [] }]) {
    const value = { stage: "final", ...(review ? { review } : {}) };
    await assert.rejects(
      applyDesignChanges(p, [{ op: "update", collection: "design", value }], {
        baseSha256: fileHash(p),
        reviewNotes: "Cannot claim complete while remaining work is open",
      }),
    );
  }
  const resolved = {
    ...d.review.findings[0],
    status: "resolved",
    resolution: "Synthetic cross-module comparison completed",
  };
  await applyDesignChanges(
    p,
    [
      {
        op: "update",
        collection: "design",
        value: { stage: "final", review: { findings: [resolved] } },
      },
    ],
    {
      baseSha256: fileHash(p),
      reviewNotes: "Synthetic complete coverage review",
    },
  );
  assert.equal(loadJson(p).stage, "final");
});

test("batch authoring expands explicit shared conditions without inventing scenarios or weakening checks", async (t) => {
  const d = normalize(fixture()),
    base = clone(d),
    shared = Object.fromEntries(
      [
        "priority",
        "risk",
        "runtime_requirement_refs",
        "preconditions",
        "test_data",
        "automation",
        "safety",
        "scope_review",
        "suite_membership",
        "suite_rationale",
        "applicable_targets",
      ].map((k) => [k, d.cases[0][k]]),
    );
  base.cases = [];
  const values = d.cases.map((c) => {
    const n = clone(c);
    for (const [k, v] of Object.entries(shared))
      if (JSON.stringify(n[k]) === JSON.stringify(v)) delete n[k];
    delete n.source_refs;
    delete n.test_point_refs;
    n.assertions.forEach((a) => {
      delete a.expected;
    });
    return n;
  });
  const changes = [
    { op: "add", collection: "cases", defaults: shared, values },
  ];
  const { candidate } = mergeDesignChanges(base, changes);
  validateManifest(candidate);
  assert.deepEqual(candidate, d);
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json"),
    initial = fixture();
  initial.stage = "clarification";
  initial.cases = [];
  initial.runtime_requirements = [];
  delete initial.tree;
  await applyDesign(p, initial);
  await applyDesignChanges(
    p,
    [
      { op: "update", collection: "design", value: { stage: "draft" } },
      ...d.runtime_requirements.map((value) => ({
        op: "add",
        collection: "runtime_requirements",
        value,
      })),
      { op: "add", collection: "tree", value: d.tree },
      ...changes,
    ],
    { baseSha256: fileHash(p) },
  );
  assert.deepEqual(loadJson(p).cases, d.cases);
  assert.throws(
    () =>
      mergeDesignChanges(base, [
        { ...changes[0], defaults: { ...shared, steps: d.cases[0].steps } },
      ]),
    /defaults/,
  );
  const bad = clone(changes);
  delete bad[0].values[0].assertions[0].check;
  assert.throws(() =>
    validateManifest(mergeDesignChanges(base, bad).candidate),
  );
});

test("full replacements cannot retire assertion coverage without an explicit change reason", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  await applyDesign(p, fixture(), { reviewNotes: "Synthetic review" });
  const d = loadJson(p),
    originalHash = fileHash(p);
  d.cases[0].assertions.splice(1, 1);
  d.cases[0].steps[0].assertion_refs.splice(1, 1);
  d.tree.children[0].children.splice(1, 1);
  await assert.rejects(
    applyDesign(p, d, {
      baseSha256: originalHash,
      reviewNotes: "Review does not imply removal authorization",
    }),
    /change note/,
  );
  assert.equal(fileHash(p), originalHash);
});

test("five-file delivery retains the authored tree in legacy and Zen XMind", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json"),
    d = fixture();
  writeJson(p, d);
  const report = await buildDelivery(root, "final");
  assert.equal(report.outputs.length, 5);
  assert.ok(report.timings.readback_validation_ms >= 0);
  assert.ok(report.timings.render_case_workbooks_ms >= 0);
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

test("new authoring requires the business explanation, historical reading does not invent confirmation", async (t) => {
  const root = temp(t),
    d = fixture();
  delete d.confirmation.business_summary;
  validateManifest(d);
  await assert.rejects(
    applyDesign(path.join(root, "design.json"), d, {
      reviewNotes: "Reviewed synthetic input",
    }),
    /business understanding/,
  );
  d.confirmation.business_summary =
    "Shown to user: valid login opens member home; rejected input retains the login state.";
  await applyDesign(path.join(root, "design.json"), d, {
    reviewNotes: "Reviewed synthetic input",
  });
  assert.equal(
    loadJson(path.join(root, "design.json")).confirmation.business_summary,
    d.confirmation.business_summary,
  );
});

test("inline business outcomes preserve the canonical design and reject ambiguous ownership", async (t) => {
  const d = businessFixture(),
    before = normalize(d),
    c = d.cases[0];
  const oldAssertions = c.assertions;
  c.assertions = [];
  for (const step of c.steps) {
    step.checks = step.assertion_refs.map((id) => {
      const a = oldAssertions.find((x) => x.id === id);
      return {
        point: a.test_point_refs[0],
        observation: a.observation,
        targets: a.target_ids,
      };
    });
    delete step.assertion_refs;
  }
  const check = c.steps[0].checks[0];
  function detach(n) {
    const i = (n.children ?? []).findIndex((x) => x.id === check.point);
    if (i >= 0)
      return { parent: n, leaf: n.children.splice(i, 1)[0], index: i };
    for (const child of n.children ?? []) {
      const found = detach(child);
      if (found) return found;
    }
  }
  const { parent, leaf } = detach(d.tree);
  const { id, children, ...definition } = leaf;
  check.define = { parent_id: parent.id, ...definition };
  const after = normalize(d);
  const flatten = (n) => [n, ...(n.children ?? []).flatMap(flatten)];
  const outcomes = (x) =>
    flatten(x.tree)
      .filter((n) => !n.children.length)
      .sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(outcomes(after), outcomes(before));
  assert.deepEqual(
    after.cases.map((x) => x.suite_membership),
    before.cases.map((x) => x.suite_membership),
  );
  assert.deepEqual(
    after.cases[0].assertions.map((a) => [
      a.expected,
      a.observation,
      a.target_ids,
    ]),
    before.cases[0].assertions.map((a) => [
      a.expected,
      a.observation,
      a.target_ids,
    ]),
  );
  assert.deepEqual(normalize(after), after);
  validateManifest(after);
  const root = temp(t);
  const stored = await applyDesign(
    path.join(root, ".qa-state/design.json"),
    d,
    { reviewNotes: "Compared authored outcomes, scope and suites." },
  );
  await buildDelivery(root, "final");
  for (const suite of SUITES)
    assert.deepEqual(
      (await readCaseWorkbook(path.join(root, "test-cases." + suite + ".xlsx")))
        .edited,
      stored,
    );
  assert.ok(check.define, "author input must not be mutated");
  const duplicate = clone(d);
  duplicate.tree.children.push(leaf);
  assert.throws(() => normalize(duplicate), /new ID/);
  const missing = clone(d);
  missing.cases[0].steps[0].checks[0].define.parent_id = "TP-MISSING";
  assert.throws(() => normalize(missing), /existing business group/);
  const invented = clone(d);
  invented.cases[0].steps[0].checks[0].define.trace_refs = ["SRC-001#made-up"];
  assert.throws(() => validateManifest(normalize(invented)));
});
