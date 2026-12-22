import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  fixture,
  businessFixture,
  coverageFixture,
  basisFixture,
  riskFixture,
  atomicityFixture,
  patternFixture,
  structureFixture,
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
  metaRows,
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
  atomicityCandidates,
  conditionAtomicityCandidates,
  treeStructure,
  caseBundlingCandidates,
  smokeModuleGaps,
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

const badCoverageDesigns = {
  "duplicate condition": (d) => d.conditions.push(clone(d.conditions[0])),
  "unknown condition anchor": (d) =>
    (d.conditions[0].source_refs = ["SRC-001#missing"]),
  "covered condition without points": (d) =>
    delete d.conditions[0].point_refs,
  "covered condition point is a group": (d) =>
    (d.conditions[0].point_refs = ["TP-LOGIN"]),
  "leaf without condition refs": (d) =>
    delete d.tree.children[0].children[2].condition_refs,
  "unknown condition ref": (d) =>
    d.tree.children[0].children[0].condition_refs.push("COND-MISSING"),
  "leaf does not reference its condition": (d) =>
    (d.tree.children[0].children[5].condition_refs = []),
  "high-risk NA without review": (d) =>
    (d.review.findings = d.review.findings.filter(
      (f) => f.id !== "REV-COV-AUTH",
    )),
  "pending condition at final": (d) => {
    const c = d.conditions.find((x) => x.id === "COND-LOGIN-AUTH-NA");
    c.disposition = "pending";
    c.question_refs = ["Q-RU002-01"];
    delete c.na_reason;
  },
  "unreferenced included excerpt": (d) => {
    d.sources[0].excerpts.push({
      anchor: "未覆盖摘录",
      content: "这条摘录没有被条件、决定、排除或叶子引用。",
    });
  },
  "unknown review scope": (d) => {
    d.review.findings.push({
      id: "REV-UNKNOWN-SCOPE",
      category: "coverage",
      scope_refs: ["TP-MISSING"],
      description: "unknown scope",
      status: "resolved",
      resolution: "unknown scope",
    });
  },
};
for (const [name, mutate] of Object.entries(badCoverageDesigns))
  test("reject coverage design: " + name, () =>
    operation(async () => {
      const d = coverageFixture();
      mutate(d);
      assert.throws(() => validateManifest(d));
    }),
  );

test("schema 3.2 coverage ledger validates and counts", () =>
  operation(async () => {
    const d = coverageFixture();
    validateManifest(d, { final: false });
    const counts = designCounts(d);
    assert.equal(counts.conditions, 6);
    assert.equal(counts.conditions_covered, 4);
    assert.equal(counts.conditions_not_applicable, 2);
    assert.equal(counts.high_risk_conditions, 5);
    assert.equal(counts.high_risk_covered, 3);
    assert.equal(counts.high_risk_ratio, 0.6);
    assert.equal(counts.orphan_leaves, 0);
  }));

test("review findings may reference the root or a business group", () =>
  operation(async () => {
    const d = coverageFixture();
    d.review.findings.push({
      id: "REV-ROOT",
      category: "coverage",
      scope_refs: ["TP-ROOT", "TP-LOGIN"],
      description: "whole-scope review",
      status: "resolved",
      resolution: "reviewed the whole requirement",
    });
    validateManifest(d, { final: false });
  }));

test("condition ledger does not require every family for every operation", () =>
  operation(async () => {
    const d = coverageFixture();
    const allLeaves = [];
    const walk = (n) => {
      if (!(n.children ?? []).length) allLeaves.push(n.id);
      (n.children ?? []).forEach(walk);
    };
    walk(d.tree);
    d.conditions = [
      {
        ...d.conditions.find((c) => c.id === "COND-LOGIN-CROSS"),
        point_refs: allLeaves,
      },
    ];
    const setRefs = (n) => {
      if (!(n.children ?? []).length) n.condition_refs = ["COND-LOGIN-CROSS"];
      (n.children ?? []).forEach(setRefs);
    };
    setRefs(d.tree);
    d.decisions[0].source_refs = ["SRC-001#安全保护"];
    d.review.findings = [];
    validateManifest(d, { final: false });
  }));

const badBasisDesigns = {
  "condition without operation_ref": (d) => {
    delete d.conditions[0].operation_ref;
  },
  "condition without inventory_refs": (d) => {
    delete d.conditions[0].inventory_refs;
  },
  "inventory covered without condition link": (d) => {
    d.inventory[0].condition_refs = [];
  },
  "operation without condition": (d) => {
    d.operations.push({
      id: "OP-ORPHAN",
      name: "孤立操作",
      object: "对象",
      actors: ["用户"],
      source_refs: ["SRC-001#正常登录流程"],
      inventory_refs: ["INV-NORMAL"],
    });
  },
  "pending visual inventory at final": (d) => {
    d.inventory.push({
      id: "INV-IMAGE",
      kind: "image",
      source_refs: ["SRC-001#正常登录流程"],
      content: "原型截图",
      asset_ref: "missing.png",
      review_status: "pending",
      disposition: "covered",
      condition_refs: ["COND-LOGIN-CROSS"],
      risk: "high",
    });
  },
  "high-risk inventory NA without finding": (d) => {
    d.inventory.push({
      id: "INV-NA",
      kind: "rule",
      source_refs: ["SRC-001#正常登录流程"],
      content: "不适用规则",
      review_status: "reviewed",
      disposition: "not-applicable",
      na_reason: "不适用",
      risk: "high",
    });
  },
};
for (const [name, mutate] of Object.entries(badBasisDesigns))
  test("reject basis design: " + name, () =>
    operation(async () => {
      const d = basisFixture();
      mutate(d);
      assert.throws(() => validateManifest(d, { final: true }));
    }),
  );

test("schema 3.3 inventory and operations validate", () =>
  operation(async () => {
    const d = basisFixture();
    validateManifest(d, { final: true });
    const counts = designCounts(d);
    assert.equal(counts.inventory_total, 3);
    assert.equal(counts.operations_total, 1);
    assert.equal(counts.operations_with_conditions, 1);
  }));

const badRiskDesigns = {
  "missing failure risk decision": (d) => {
    d.operations[0].risk_decisions = d.operations[0].risk_decisions.filter(
      (decision) => decision.risk !== "failure",
    );
  },
  "covered risk with unknown condition": (d) => {
    d.operations[0].risk_decisions[0].condition_refs = ["COND-MISSING"];
  },
  "covered risk with another operation condition": (d) => {
    d.operations[0].risk_decisions[0].condition_refs = ["COND-LOGIN-CROSS"];
    d.conditions
      .find((c) => c.id === "COND-LOGIN-CROSS")
      .operation_ref = "OP-OTHER";
  },
  "pending risk without question": (d) => {
    d.operations[0].risk_decisions.push({
      risk: "collection",
      disposition: "pending",
    });
    d.operations[0].collections = ["任务列表"];
  },
  "NA failure with declared failure factor": (d) => {
    d.operations[0].risk_decisions[0] = {
      risk: "failure",
      disposition: "not-applicable",
      reason: "不适用",
    };
    d.operations[0].failures = ["提交失败"];
  },
  "collection operation missing collection decision": (d) => {
    d.operations[0].risk_profile = ["failure", "authorization", "collection"];
  },
};
for (const [name, mutate] of Object.entries(badRiskDesigns))
  test("reject risk design: " + name, () =>
    operation(async () => {
      const d = riskFixture();
      mutate(d);
      assert.throws(() => validateManifest(d, { final: true }));
    }),
  );

test("schema 3.4 risk decisions validate", () =>
  operation(async () => {
    const d = riskFixture();
    validateManifest(d, { final: true });
    const counts = designCounts(d);
    assert.equal(counts.operations_with_risk_decisions, 1);
    assert.equal(counts.risk_decisions_total, 2);
    assert.equal(counts.risk_decisions_covered, 1);
    assert.equal(counts.risk_decisions_not_applicable, 1);
  }));

test("schema 3.5 broad leaf requires atomicity review", () =>
  operation(async () => {
    const d = atomicityFixture();
    const walk = (n, out = []) => {
      out.push(n);
      (n.children ?? []).forEach((c) => walk(c, out));
      return out;
    };
    assert.equal(
      atomicityCandidates(walk(d.tree).filter((n) => !(n.children ?? []).length))
        .length,
      1,
    );
    assert.throws(() => validateManifest(d, { final: true }));
  }));

test("schema 3.5 resolved atomicity finding allows a reviewed leaf", () =>
  operation(async () => {
    const d = atomicityFixture();
    d.review.findings.push({
      id: "REV-ATOMIC",
      category: "atomicity",
      scope_refs: ["TP-LOGIN-SUCCESS"],
      description: "检查该叶子是否应拆分",
      status: "resolved",
      resolution: "同一页面同一次观察记录两个结果，保留为一个叶子。",
    });
    validateManifest(d, { final: true });
    const counts = designCounts(d);
    assert.equal(counts.atomicity_candidates, 1);
    assert.equal(counts.atomicity_reviewed, 1);
  }));

test("schema 3.7 condition with distinct outcomes requires atomicity review", () =>
  operation(async () => {
    const d = riskFixture();
    d.schema_version = "3.7";
    assert.throws(() => validateManifest(d, { final: true }));
  }));

test("schema 3.7 resolved condition atomicity findings pass", () =>
  operation(async () => {
    const d = riskFixture();
    d.schema_version = "3.7";
    const walk = (n, out = []) => {
      out.push(n);
      (n.children ?? []).forEach((c) => walk(c, out));
      return out;
    };
    const leaves = walk(d.tree).filter((n) => !(n.children ?? []).length);
    for (const condition of conditionAtomicityCandidates(d.conditions, {
      ...Object.fromEntries(leaves.map((leaf) => [leaf.id, leaf])),
    }))
      d.review.findings.push({
        id: "REV-COND-" + condition.id,
        category: "atomicity",
        scope_refs: [condition.id],
        description: "检查条件是否应拆分",
        status: "resolved",
        resolution: "同一条件的多个观察保留在一个条件内。",
      });
    for (const leaf of atomicityCandidates(leaves))
      d.review.findings.push({
        id: "REV-LEAF-" + leaf.id,
        category: "atomicity",
        scope_refs: [leaf.id],
        description: "检查叶子是否应拆分",
        status: "resolved",
        resolution: "同一观察保留在一个叶子内。",
      });
    validateManifest(d, { final: true });
    const counts = designCounts(d);
    assert.ok(counts.condition_atomicity_candidates > 0);
    assert.equal(
      counts.condition_atomicity_reviewed,
      counts.condition_atomicity_candidates,
    );
  }));

test("schema 3.8 covered risk requires all applicable pattern decisions", () =>
  operation(async () => {
    const d = patternFixture();
    d.operations[0].pattern_decisions = d.operations[0].pattern_decisions.filter(
      (decision) => decision.pattern !== "duplicate",
    );
    assert.throws(() => validateManifest(d, { final: true }));
  }));

test("schema 3.8 pattern decisions validate", () =>
  operation(async () => {
    const d = patternFixture();
    validateManifest(d, { final: true });
    const counts = designCounts(d);
    assert.equal(counts.pattern_decisions_total, 5);
    assert.equal(counts.pattern_decisions_covered, 1);
    assert.equal(counts.pattern_decisions_not_applicable, 4);
  }));

test("schema 3.9 deep feature groups validate and expose tree shape", () =>
  operation(async () => {
    const d = structureFixture();
    validateManifest(d, { final: true });
    const counts = designCounts(d);
    assert.equal(counts.tree_depth, 4);
    assert.equal(counts.flat_groups, 0);
    assert.equal(counts.average_leaves_per_case, 2.33);
    assert.equal(counts.smoke_modules_total, 1);
    assert.equal(counts.smoke_modules_covered, 1);
    assert.equal(counts.case_bundling_candidates, 0);
  }));

test("schema 3.9 flat feature requires branches or a structure finding", () =>
  operation(async () => {
    const d = patternFixture();
    d.schema_version = "3.9";
    const groups = treeStructure(d.tree, d.conditions).flat_groups;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].id, "TP-LOGIN");
    assert.throws(
      () => validateManifest(d, { final: true }),
      /branch by condition\/aspect/,
    );
    d.review.findings.push({
      id: "REV-STRUCT-FLAT",
      category: "structure",
      scope_refs: ["TP-LOGIN"],
      description: "检查该模块是否应增加中间分支",
      status: "resolved",
      resolution: "登录是单一简单表单，保留一层分组。",
    });
    validateManifest(d, { final: true });
  }));

test("schema 3.9 module without smoke requires a deliberate finding", () =>
  operation(async () => {
    const d = structureFixture();
    for (const c of d.cases)
      c.suite_membership = c.suite_membership.filter((s) => s !== "smoke");
    assert.equal(smokeModuleGaps(d.tree, d.cases)[0].id, "TP-LOGIN");
    assert.throws(
      () => validateManifest(d, { final: true }),
      /no smoke case/,
    );
    d.review.findings.push({
      id: "REV-STRUCT-SMOKE",
      category: "structure",
      scope_refs: ["TP-LOGIN"],
      description: "确认该模块无需冒烟用例",
      status: "resolved",
      resolution: "本模块在本迭代无变更且没有可独立执行的核心入口。",
    });
    validateManifest(d, { final: true });
  }));

test("schema 3.9 case bundling and smoke helpers detect coarse cases", () => {
  const d = structureFixture(),
    leaves = [...walkTree(d.tree)].filter((n) => !(n.children ?? []).length),
    leavesById = Object.fromEntries(leaves.map((n) => [n.id, n])),
    bundled = caseBundlingCandidates(
      [
        {
          id: "QA-BUNDLE-001",
          title: "一次走完全部登录场景",
          test_point_refs: leaves.slice(0, 6).map((n) => n.id),
        },
      ],
      leavesById,
      d.conditions,
    );
  assert.equal(bundled.length, 1);
  assert.ok(bundled[0].reasons.includes("leaves=6"));
  assert.equal(smokeModuleGaps(d.tree, d.cases).length, 0);
});
function walkTree(node, out = []) {
  out.push(node);
  (node.children ?? []).forEach((child) => walkTree(child, out));
  return out;
}

test("schema 3.2 condition changes preserve IDs and leaf links", () =>
  operation(async () => {
    const d = coverageFixture();
    const { candidate } = mergeDesignChanges(d, [
      {
        op: "add",
        collection: "conditions",
        value: {
          id: "COND-LOGIN-VALIDATION-EMPTY",
          operation: "会员登录",
          family: "validation",
          condition: "空密码提交被拒绝",
          risk: "normal",
          source_refs: ["SRC-001#输入校验"],
          disposition: "covered",
          point_refs: ["TP-LOGIN-PASSWORD-REQUIRED"],
        },
      },
      {
        op: "update",
        collection: "tree",
        id: "TP-LOGIN-PASSWORD-REQUIRED",
        value: {
          condition_refs: [
            "COND-LOGIN-VALIDATION",
            "COND-LOGIN-VALIDATION-EMPTY",
          ],
        },
      },
    ]);
    validateManifest(candidate, { final: false });
    assert.ok(
      candidate.conditions.some(
        (c) => c.id === "COND-LOGIN-VALIDATION-EMPTY",
      ),
    );
  }));

test("schema 3.3 workbook stores inventory coverage metadata", async (t) => {
  const d = basisFixture(),
    root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  d.stage = "draft";
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJson(p, d);
  await renderCaseWorkbooks(p, { draft: true });
  await validateCaseWorkbooks(p, { draft: true });
  const book = await loadExcel(path.join(root, "test-cases.full.xlsx")),
    coverage = metaRows(book)
      .filter((r) => r[0] === "coverage")
      .map((r) => r[1])
      .join("");
  assert.match(coverage, /"inventory_total":3/);
  assert.match(coverage, /"operations_total":1/);
  assert.match(coverage, /"visual_inventory_reviewed":0/);
});

test("schema 3.2 workbook stores hidden coverage metadata", async (t) => {
  const d = coverageFixture(),
    root = temp(t),
    p = path.join(root, ".qa-state/design.json");
  d.stage = "draft";
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJson(p, d);
  await renderCaseWorkbooks(p, { draft: true });
  await validateCaseWorkbooks(p, { draft: true });
  const book = await loadExcel(path.join(root, "test-cases.full.xlsx")),
    coverage = metaRows(book)
      .filter((r) => r[0] === "coverage")
      .map((r) => r[1])
      .join("");
  assert.match(coverage, /"conditions":6/);
  assert.match(coverage, /"high_risk_ratio":0.6/);
});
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
    assert.ok(
      text.indexOf("执行分流") >= 0 &&
        text.indexOf("原始脑图") > text.indexOf("执行分流"),
    );
    assert.ok(!text.includes("待澄清与说明"));
    for (const label of ["可自动化", "有条件自动化", "人工执行"])
      assert.ok(text.includes(label));
    if (format === "zen") {
      const [route, original] = JSON.parse(text);
      assert.deepEqual(
        route.rootTopic.children.attached.map((n) => n.title),
        ["可自动化", "有条件自动化", "人工执行"],
      );
      assert.equal(original.rootTopic.title, d.tree.title);
      for (const c of d.cases)
        for (const a of c.automation) {
          const group =
            route.rootTopic.children.attached[
              ["automatable", "conditional", "manual"].indexOf(a.feasibility)
            ];
          assert.ok(JSON.stringify(group).includes(a.target_id));
          assert.ok(JSON.stringify(group).includes(c.id));
        }
    }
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
  const zen = await readZip(await renderXmind(d, "zen", { draft: true }));
  const sheets = JSON.parse(await zen.file("content.json").async("string"));
  assert.deepEqual(
    sheets.map((s) => s.title),
    ["执行分流", "待澄清与说明", "原始脑图"],
  );
  assert.ok(!JSON.stringify(sheets[0]).includes(leaf.id));
  assert.ok(JSON.stringify(sheets[1]).includes(leaf.id));
  assert.ok(JSON.stringify(sheets[1]).includes(q.description));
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
test("clarification regeneration keeps resolved answers visible and imports corrections by ID", async (t) => {
  const root = temp(t),
    p = path.join(root, ".qa-state/design.json"),
    output = path.join(root, "requirement-clarifications.xlsx"),
    d = businessFixture();
  d.stage = "clarification";
  d.cases = [];
  d.runtime_requirements = [];
  d.decisions = [];
  delete d.tree;
  delete d.confirmation;
  d.review = { status: "pending" };
  const question = {
      id: "Q1.1",
      description: "提交失败后保留已填内容吗？",
      impact: "影响失败后的预期",
      source_refs: ["SRC-001"],
      status: "open",
      answers: [],
    },
    newQuestion = {
      ...question,
      id: "Q1.2",
      description: "取消后返回哪里？",
    },
    answer = (text) => ({
      text,
      evidence_ref: "requirement-clarifications.xlsx",
      recorded_at: "2026-12-09T01:00:00Z",
    });
  d.questions = [question];
  writeJson(p, d);
  await buildDelivery(root, "clarification");

  async function editRow(row, value) {
    const book = await loadExcel(output);
    book.getWorksheet("需求澄清").getCell(row, 3).value = value;
    writeBytes(output, await workbookBytes(book));
    const { responses } = await importAnswers(p);
    assert.deepEqual(responses, [{ question_id: question.id, text: value }]);
    return answer(responses[0].text);
  }

  const first = await editRow(3, "保留全部内容");
  const current = loadJson(p);
  current.questions = [
    { ...question, status: "resolved", answers: [first], resolution: first.text },
    newQuestion,
  ];
  await applyDesign(p, current, { baseSha256: fileHash(p) });
  await buildDelivery(root, "clarification");
  const sheet = (await loadExcel(output)).getWorksheet("需求澄清");
  assert.equal(sheet.getCell("A3").value, newQuestion.id);
  assert.equal(sheet.getCell("A4").value, question.id);
  assert.equal(sheet.getRow(4).hidden, false);
  assert.equal(sheet.getCell("C4").value, first.text);

  const correction = await editRow(4, "更正：只保留标题");
  const updated = loadJson(p);
  updated.questions[0].answers.push(correction);
  updated.questions[0].resolution = "只保留标题";
  await applyDesign(p, updated, { baseSha256: fileHash(p) });
  await buildDelivery(root, "clarification");
  const { rows, baseline } = await readClarification(output);
  assert.equal(rows.find((r) => r[0] === question.id)[2], correction.text);
  assert.deepEqual(baseline.questions[question.id].answers, [first, correction]);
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

test("unassessed Designer points stay on the review sheet", async () => {
  const d = businessFixture();
  const zip = await readZip(await renderXmind(d, "zen"));
  const [route, review, original] = JSON.parse(
    await zip.file("content.json").async("string"),
  );
  assert.equal(route.rootTopic.children, undefined);
  assert.equal(review.rootTopic.children.attached[0].title, "待评估");
  assert.equal(original.title, "原始脑图");
});
