import fs from "node:fs";
import path from "node:path";
import {
  ValidationFailure,
  fail,
  clone,
  schemaErrors,
  DESIGN_SCHEMA,
  byId,
  duplicates,
  walk,
  unique,
  equal,
  sameSet,
  now,
  loadJson,
  fileHash,
  publishBatch,
  operation,
  SUITES,
  workbookPath,
  reviewErrors,
} from "../../../tooling/runtime/core.mjs";
import { validateManifest } from "../../../tooling/runtime/validation.mjs";
import {
  readCaseWorkbook,
  editsPreserved,
  protectAnswers,
} from "./workbooks.mjs";

export function validateStructure(
  d,
  { final = false, requireTree = false } = {},
) {
  if (!["3.0", "3.1"].includes(d?.schema_version))
    throw new ValidationFailure([
      "design schema 3.0 or 3.1 required; preserve earlier directories and migrate their reviewed content and edits explicitly",
    ]);
  fail(schemaErrors(d, DESIGN_SCHEMA));
  const errors = [],
    sources = byId(d.sources),
    decisions = byId(d.decisions),
    questions = byId(d.questions);
  for (const field of ["sources", "decisions", "questions", "exclusions"])
    for (const id of duplicates(d[field].map((x) => x.id)))
      errors.push(`duplicate ${field} id: ${id}`);
  function trace(ref, label, included = false) {
    const [id, anchor] = ref.split("#"),
      s = sources[id];
    if (s) {
      if (anchor !== undefined && !s.excerpts.some((x) => x.anchor === anchor))
        errors.push(label + ": unknown source anchor " + ref);
      if (included && (s.scope !== "included" || s.read_status !== "read"))
        errors.push(
          label +
            ": excluded/unread source cannot establish a test expectation",
        );
      if (
        included &&
        d.exclusions.some(
          (x) => x.source_refs.includes(ref) || x.source_refs.includes(id),
        )
      )
        errors.push(label + ": excluded business source is human-owned");
    } else if (decisions[id] && anchor === undefined) {
      if (included && decisions[id].status !== "confirmed")
        errors.push(label + ": test expectation requires a confirmed decision");
    } else errors.push(label + ": unknown source or decision " + ref);
  }
  for (const s of d.sources) {
    for (const id of duplicates(s.excerpts.map((x) => x.anchor)))
      errors.push(s.id + ": duplicate source anchor " + id);
    if (s.scope === "included" && s.read_status !== "read")
      errors.push(s.id + ": included material must be read");
    if (s.scope === "excluded" && !s.exclusion_reason?.trim())
      errors.push(s.id + ": excluded material needs a reason");
  }
  for (const item of [...d.questions, ...d.exclusions, ...d.decisions])
    for (const ref of item.source_refs ?? []) trace(ref, item.id);
  for (const decision of d.decisions) {
    if (decision.question_id && !questions[decision.question_id])
      errors.push(decision.id + ": unknown question");
    if (decision.status === "superseded") {
      const seen = new Set([decision.id]);
      let node = decision;
      while (node.status === "superseded") {
        const ref = node.superseded_by;
        if (!decisions[ref] || seen.has(ref)) {
          errors.push(decision.id + ": missing or cyclic replacement decision");
          break;
        }
        seen.add(ref);
        node = decisions[ref];
      }
    } else if (final && decision.status !== "confirmed")
      errors.push(decision.id + ": unconfirmed business decision");
  }
  for (const q of d.questions) {
    if (q.status !== "open" && (!q.answers.length || !q.resolution?.trim()))
      errors.push(q.id + ": resolution needs an actual reply and a conclusion");
    if (
      q.status === "open" &&
      (final || (q.blocking && d.stage !== "clarification"))
    )
      errors.push(q.id + ": unresolved business question");
  }
  if (d.stage !== "clarification" && !d.confirmation)
    errors.push("record actual overall scope confirmation before case design");
  if (final) {
    if (d.stage !== "final") errors.push("draft design cannot enter execution");
    if (d.review.status !== "confirmed" || !d.review.reviewed_at)
      errors.push("design review is pending");
    errors.push(...reviewErrors(d.review, { final: true }));
  }
  if (requireTree && !d.tree) errors.push("authored business tree is required");
  if (d.tree) {
    const nodes = [...walk(d.tree)],
      ids = new Set(nodes.map((n) => n.id));
    for (const id of duplicates(nodes.map((n) => n.id)))
      errors.push("duplicate test point id: " + id);
    if (
      d.tree.id !== "TP-ROOT" ||
      d.tree.kind !== "root" ||
      !d.tree.children.length
    )
      errors.push(
        "business tree requires TP-ROOT and meaningful child branches",
      );
    for (const n of nodes) {
      if (n !== d.tree && (n.id === "TP-ROOT" || n.kind === "root"))
        errors.push(n.id + ": invalid nested root");
      if (!n.children.length && (!n.trace_refs.length || !n.verification))
        errors.push(n.id + ": leaf needs source-backed verification");
      for (const ref of n.trace_refs) trace(ref, n.id, true);
      if (n.status === "pending") {
        if (final)
          errors.push(n.id + ": pending expectation cannot be finalized");
        for (const ref of n.question_refs ?? [])
          if (questions[ref]?.status !== "open")
            errors.push(
              n.id + ": pending expectation requires an open question",
            );
      } else if (final && n.status !== "confirmed")
        errors.push(n.id + ": unconfirmed test point");
    }
    for (const q of d.questions)
      if ((q.point_refs ?? []).some((id) => !ids.has(id)))
        errors.push(q.id + ": unknown linked test point");
  } else if (d.cases.length)
    errors.push("cases require an authored business tree");
  fail(errors);
}
export function normalize(design) {
  const d = clone(design);
  d.schema_version ??= "3.1";
  for (const key of [
    "decisions",
    "questions",
    "exclusions",
    "cases",
    "runtime_requirements",
  ])
    d[key] ??= [];
  d.review ??= { status: "pending" };
  // First authoring may place an explicit leaf beside its observing step.
  // This is a lossless notation, never business inference or an update route.
  if (d.schema_version === "3.1" && d.tree) {
    const nodes = byId([...walk(d.tree)]);
    for (const c of d.cases)
      for (const step of c.steps ?? [])
        for (const check of step.checks ?? []) {
          if (!Object.hasOwn(check, "define")) continue;
          const definition = check.define;
          if (
            !definition ||
            typeof definition !== "object" ||
            Array.isArray(definition)
          )
            throw new ValidationFailure(["inline point requires a definition"]);
          const { parent_id, ...leaf } = definition;
          if (
            nodes[check.point] ||
            !nodes[parent_id] ||
            Object.hasOwn(leaf, "id") ||
            Object.hasOwn(leaf, "children") ||
            nodes[parent_id].verification ||
            nodes[parent_id].kind === "oracle" ||
            nodes[parent_id].status === "pending"
          )
            throw new ValidationFailure([
              "inline point requires a new ID and an existing business group",
            ]);
          const node = { ...leaf, id: check.point, children: [] };
          (nodes[parent_id].children ??= []).push(node);
          nodes[check.point] = node;
          delete check.define;
        }
  }
  function tree(n, root = false) {
    n.children ??= [];
    n.kind ??= root ? "root" : n.children.length ? "feature" : "oracle";
    n.status ??= "confirmed";
    n.children.forEach((c) => tree(c));
    if (n.children.length)
      n.trace_refs = unique(n.children.flatMap((c) => c.trace_refs)).sort();
  }
  if (d.tree) {
    tree(d.tree, true);
    const leaves = byId([...walk(d.tree)].filter((n) => !n.children.length));
    for (const c of d.cases) {
      if (d.schema_version === "3.1") {
        c.automation ??= [];
        c.runtime_requirement_refs ??= [];
        c.assertions ??= [];
        for (const [i, step] of c.steps.entries()) {
          if (!Object.hasOwn(step, "checks")) continue;
          if (
            step.assertion_refs?.length ||
            !Array.isArray(step.checks) ||
            !step.checks.length
          )
            throw new ValidationFailure([
              c.id +
                ": step checks require a nonempty list without assertion_refs",
            ]);
          step.assertion_refs = [];
          const expectations = [];
          for (const [j, check] of step.checks.entries()) {
            if (
              Object.keys(check).some(
                (k) => !["point", "observation", "targets"].includes(k),
              )
            )
              throw new ValidationFailure([
                c.id + ": unsupported business check field",
              ]);
            const leaf = leaves[check.point];
            if (!leaf)
              throw new ValidationFailure([
                c.id + ": unknown leaf " + check.point,
              ]);
            const targets =
              check.targets ??
              (c.applicable_targets.length === 1 ? c.applicable_targets : null);
            if (!targets)
              throw new ValidationFailure([
                c.id + ": multi-target checks require explicit targets",
              ]);
            const a = {
              id:
                "AS-" +
                c.id.replace(/^QA-/, "") +
                "-S" +
                (i + 1) +
                "-" +
                (j + 1),
              description: leaf.title,
              observation: check.observation,
              test_point_refs: [check.point],
              target_ids: clone(targets),
              required_evidence: [],
              ...(leaf.status === "pending"
                ? {
                    status: "pending",
                    question_refs: clone(leaf.question_refs),
                  }
                : { expected: leaf.verification.expected }),
            };
            c.assertions.push(a);
            step.assertion_refs.push(a.id);
            expectations.push(
              a.expected ??
                (d.project.output_language === "en"
                  ? "Pending: "
                  : "待确认：") + a.question_refs.join(", "),
            );
          }
          step.expected ??= expectations.join("\n");
          delete step.checks;
        }
        for (const a of c.assertions) a.required_evidence ??= [];
      }
      for (const a of c.assertions) {
        const points = a.test_point_refs.map((id) => leaves[id]);
        // This text already has to equal the authored leaf. Do not infer a
        // comparator, timing, evidence surface or any business expectation.
        if (
          a.expected === undefined &&
          a.status !== "pending" &&
          points.length &&
          points.every(
            (n) =>
              n?.verification?.expected !== undefined &&
              n.verification.expected === points[0].verification.expected,
          )
        )
          a.expected = points[0].verification.expected;
      }
      const refs = unique(c.assertions.flatMap((a) => a.test_point_refs));
      if (!sameSet(c.test_point_refs ?? [], refs)) c.test_point_refs = refs;
      const sources = unique(
        refs.flatMap((id) => leaves[id]?.trace_refs ?? []),
      );
      if (!sameSet(c.source_refs ?? [], sources)) c.source_refs = sources;
    }
  }
  return d;
}

export function designCounts(d) {
  const nodes = d.tree ? [...walk(d.tree)] : [];
  return {
    cases: d.cases.length,
    assertions: d.cases.reduce((n, c) => n + c.assertions.length, 0),
    test_points: nodes.filter((n) => !n.children.length).length,
    suites: Object.fromEntries(
      SUITES.map((s) => [
        s,
        d.cases.filter((c) => c.suite_membership.includes(s)).length,
      ]),
    ),
    open_review_findings: (d.review.findings ?? []).filter(
      (f) => f.status === "open",
    ).length,
  };
}

// ID-based edits preserve omitted objects. The merged design goes through the
// same full validation, edit protection, revision check and atomic publication.
const changeList = (changes) =>
  changes && typeof changes === "object" && !Array.isArray(changes)
    ? [changes]
    : changes;
export function mergeDesignChanges(original, changes) {
  changes = changeList(changes);
  const reject = (s) => {
    throw new ValidationFailure([s]);
  };
  if (!Array.isArray(changes) || !changes.length)
    reject(
      "changes must be an operation or non-empty array; inspect-design --schema design_change",
    );
  const schema = loadJson(DESIGN_SCHEMA).$defs.design_change,
    d = clone(original),
    reasons = [];
  const edits = [];
  for (const edit of changes) {
    fail(schemaErrors(edit, schema));
    if (edit.values) {
      if (
        edit.op !== "add" ||
        edit.collection !== "cases" ||
        edit.value ||
        Object.keys(edit).some(
          (k) => !["op", "collection", "values", "defaults"].includes(k),
        )
      )
        reject("batch values/defaults are only supported for adding cases");
      const shared = edit.defaults ?? {};
      if (
        Object.keys(shared).some(
          (k) =>
            ![
              "priority",
              "risk",
              "suite_membership",
              "suite_rationale",
              "applicable_targets",
              "runtime_requirement_refs",
              "preconditions",
              "test_data",
              "automation",
              "safety",
              "scope_review",
            ].includes(k),
        )
      )
        reject(
          "case defaults cannot supply identity, actions, assertions or source/point references",
        );
      for (const value of edit.values)
        edits.push({
          op: "add",
          collection: "cases",
          value: { ...clone(shared), ...clone(value) },
        });
    } else edits.push(edit);
  }
  for (const edit of edits) {
    const {
      op,
      collection,
      id,
      value,
      parent_id: parentId,
      case_id: caseId,
    } = edit;
    const allowed = [
      "op",
      "collection",
      ...(op === "add" ? ["value"] : ["id"]),
      ...(op === "update" ? ["value"] : []),
      ...(op === "remove" ? ["reason"] : []),
      ...(collection === "tree" && ["add", "move"].includes(op)
        ? ["parent_id"]
        : []),
      ...(collection === "assertions" ? ["case_id"] : []),
    ];
    if (collection === "design") {
      if (
        op !== "update" ||
        Object.keys(edit).some(
          (k) => !["op", "collection", "value"].includes(k),
        )
      )
        reject("design accepts update with value only");
      if (
        !value ||
        Object.keys(value).some(
          (k) => !["stage", "project", "confirmation", "review"].includes(k),
        )
      )
        reject("design update accepts stage/project/confirmation/review only");
      for (const key of ["project", "confirmation", "review"])
        if (
          Object.hasOwn(value, key) &&
          (value[key] === null ||
            typeof value[key] !== "object" ||
            Array.isArray(value[key]))
        )
          reject("design " + key + " update must be an object");
      for (const [key, v] of Object.entries(value))
        d[key] = key === "stage" ? v : { ...d[key], ...v };
      continue;
    }
    if (Object.keys(edit).some((k) => !allowed.includes(k)))
      reject("unexpected change field for " + collection + "/" + op);
    if (op === "move" && collection !== "tree")
      reject("move is only supported for tree nodes");
    let list, item, parent;
    if (collection === "tree") {
      const nodes = d.tree ? [...walk(d.tree)] : [];
      item = nodes.find((n) => n.id === id);
      parent = nodes.find((n) => n.children?.some((c) => c.id === id));
      list = parent?.children;
      if (op === "add" || op === "move") {
        const destination = nodes.find((n) => n.id === parentId);
        if (!d.tree && op === "add" && !parentId && value?.id === "TP-ROOT") {
          d.tree = clone(value);
          continue;
        }
        if (!destination) reject("unknown tree parent: " + parentId);
        if (op === "move") {
          if (
            !item ||
            !parent ||
            [...walk(item)].some((n) => n.id === parentId)
          )
            reject(
              "tree move requires an existing non-root node and non-descendant parent",
            );
          parent.children.splice(parent.children.indexOf(item), 1);
          (destination.children ??= []).push(item);
          continue;
        }
        list = destination.children ??= [];
        if (
          [...walk(value ?? {})].some((n) =>
            nodes.some((old) => old.id === n.id),
          )
        )
          reject("tree add contains an existing ID");
      }
      if (op === "update" && Object.hasOwn(value ?? {}, "children"))
        reject("update tree nodes by ID; children cannot be replaced");
      if (op === "remove" && (!parent || item?.children?.length))
        reject(
          "remove tree descendants explicitly before removing a non-root group",
        );
    } else {
      list =
        collection === "assertions"
          ? d.cases.find((c) => c.id === caseId)?.assertions
          : d[collection];
      if (!Array.isArray(list))
        reject("unknown change collection/case: " + collection + "/" + caseId);
      item = list.find((x) => x.id === id);
      if (
        collection === "cases" &&
        op === "update" &&
        Object.hasOwn(value ?? {}, "assertions")
      )
        reject(
          "update assertions by case_id and assertion ID; do not replace their array",
        );
    }
    if (op === "add") {
      if (!value?.id || list.some((x) => x.id === value.id))
        reject("add requires a new stable ID");
      list.push(clone(value));
    } else {
      if (!item) reject("unknown " + collection + " ID: " + id);
      if (op === "remove") {
        if (!edit.reason?.trim()) reject("removal requires a business reason");
        list.splice(list.indexOf(item), 1);
        reasons.push(
          collection +
            "/" +
            (caseId ? caseId + "/" : "") +
            id +
            ": " +
            edit.reason,
        );
      } else if (op === "update") {
        if (!value || Object.hasOwn(value, "id"))
          reject("update value must omit the stable ID");
        for (const [key, v] of Object.entries(value))
          Object.defineProperty(item, key, {
            value: clone(v),
            enumerable: true,
            writable: true,
            configurable: true,
          });
      }
    }
  }
  return { candidate: normalize(d), changeNote: reasons.join("\n") };
}

export async function applyDesignChanges(p, changes, options = {}) {
  return operation(async () => {
    changes = changeList(changes);
    const before = loadJson(p),
      digest = fileHash(p);
    if (digest !== options.baseSha256)
      throw new ValidationFailure([
        "stale design revision; reread before applying",
      ]);
    validateManifest(before, { final: false });
    const { candidate, changeNote } = mergeDesignChanges(before, changes);
    // A changed final baseline is a draft until an actual review is provided.
    if (
      !options.reviewNotes &&
      !options.executionOnly &&
      candidate.stage === "final" &&
      !equal(candidate, before) &&
      !changes.some(
        (e) => e.collection === "design" && e.value?.stage === "final",
      )
    )
      candidate.stage = "draft";
    const start = performance.now();
    const design = await applyDesign(p, candidate, {
      ...options,
      changeNote:
        [changeNote, options.changeNote].filter(Boolean).join("\n") || null,
    });
    return {
      path: p,
      sha256: fileHash(p),
      before: designCounts(before),
      after: designCounts(design),
      stage: design.stage,
      elapsed_ms: Math.round(performance.now() - start),
    };
  });
}
export async function protectEdits(p, candidate) {
  for (const suite of SUITES) {
    const book = workbookPath(p, suite);
    if (!fs.existsSync(book)) continue;
    const { edited, original } = await readCaseWorkbook(book);
    for (const key of ["cases", "runtime_requirements"])
      if (
        !editsPreserved(
          byId(original[key]),
          byId(edited[key]),
          byId(candidate[key]),
        )
      )
        throw new ValidationFailure([
          path.basename(book) +
            ": unreviewed edits; import and reconcile before applying",
        ]);
  }
  await protectAnswers(p, candidate);
}
const omit = (d, keys) =>
  Object.fromEntries(Object.entries(d).filter(([k]) => !keys.includes(k)));
// Executor can prepare technical observations without changing reviewed business.
const businessContent = (d) => ({
  ...omit(d, ["generated_at", "runtime_requirements"]),
  cases: d.cases.map((c) => ({
    ...omit(c, ["automation", "runtime_requirement_refs"]),
    assertions: c.assertions.map((a) =>
      omit(a, ["check", "required_evidence", "runtime_requirement_refs"]),
    ),
  })),
});
export async function applyDesign(
  p,
  candidate,
  {
    baseSha256 = null,
    reviewNotes = null,
    changeNote = null,
    executionOnly = false,
  } = {},
) {
  return operation(async () => {
    p = path.resolve(p);
    if (path.basename(p) !== "design.json")
      throw new ValidationFailure([
        "the canonical file must be named design.json",
      ]);
    if (
      ["design-context.json", "test-points.json", "test-manifest.json"].some(
        (n) => fs.existsSync(path.join(path.dirname(p), n)),
      )
    )
      throw new ValidationFailure([
        "preserve the old delivery directory; migrate to a separate directory",
      ]);
    const digest = fs.existsSync(p) ? fileHash(p) : null;
    if (digest !== baseSha256)
      throw new ValidationFailure([
        "stale design revision; reread before applying",
      ]);
    const original = digest ? loadJson(p) : null;
    try {
      candidate = normalize(candidate);
    } catch (e) {
      throw new ValidationFailure([
        "invalid authored design structure: " + e.message,
      ]);
    }
    if (executionOnly) {
      if (original) validateManifest(original, { final: true });
      if (
        !original ||
        original.stage !== "final" ||
        !changeNote?.trim() ||
        reviewNotes !== null ||
        !equal(businessContent(normalize(original)), businessContent(candidate))
      )
        throw new ValidationFailure([
          "execution-only preparation requires an existing final design, an actual change note, no review-notes and unchanged business content/review",
        ]);
    }
    if (
      !executionOnly &&
      (!original ||
        !equal(
          omit(original, ["review", "stage", "generated_at"]),
          omit(candidate, ["review", "stage", "generated_at"]),
        ))
    ) {
      const findings = candidate.review.findings;
      candidate.review = {
        status: "pending",
        ...(findings?.length ? { findings } : {}),
      };
    }
    if (reviewNotes !== null) {
      if (!reviewNotes.trim())
        throw new ValidationFailure(["review requires an authored conclusion"]);
      candidate.review = {
        ...candidate.review,
        status: "confirmed",
        notes: reviewNotes,
        reviewed_at: now(),
      };
    }
    if (
      original &&
      equal(omit(original, ["generated_at"]), omit(candidate, ["generated_at"]))
    ) {
      validateManifest(original, { final: original.stage === "final" });
      await protectEdits(p, original);
      return original;
    }
    candidate.generated_at = now();
    if (
      candidate.stage !== "clarification" &&
      !candidate.confirmation?.business_summary?.trim()
    )
      throw new ValidationFailure([
        "present and confirm the plain-language business understanding before authoring cases; preserve it in confirmation.business_summary",
      ]);
    validateManifest(candidate, { final: candidate.stage === "final" });
    if (original) {
      for (const finding of original.review.findings ?? [])
        if (!(candidate.review.findings ?? []).some((f) => f.id === finding.id))
          throw new ValidationFailure([
            finding.id +
              ": retain review findings; resolve completed work explicitly",
          ]);
      const qs = byId(candidate.questions);
      for (const old of original.questions)
        if (
          !qs[old.id] ||
          !equal(qs[old.id].answers.slice(0, old.answers.length), old.answers)
        )
          throw new ValidationFailure([
            old.id + ": retain question and actual reply history",
          ]);
      const oldPoints = original.tree
          ? [...walk(original.tree)].map((n) => n.id)
          : [],
        newPoints = new Set(
          candidate.tree ? [...walk(candidate.tree)].map((n) => n.id) : [],
        ),
        retired =
          oldPoints.some((id) => !newPoints.has(id)) ||
          original.cases.some((c) => {
            const next = candidate.cases.find((n) => n.id === c.id);
            return (
              !next ||
              c.assertions.some(
                (a) => !next.assertions.some((b) => b.id === a.id),
              ) ||
              c.suite_membership.some(
                (s) => !next.suite_membership.includes(s),
              ) ||
              c.applicable_targets.some(
                (t) => !next.applicable_targets.includes(t),
              )
            );
          });
      if (retired && !changeNote?.trim())
        throw new ValidationFailure([
          "retiring cases, assertions, tree nodes, targets or suite membership requires a change note; the prior design is retained automatically",
        ]);
      await protectEdits(p, candidate);
    }
    const files = new Map([[p, JSON.stringify(candidate, null, 2) + "\n"]]);
    if (original) {
      const archive = path.join(path.dirname(p), "history", digest + ".json");
      if (!fs.existsSync(archive))
        files.set(
          archive,
          JSON.stringify(
            { design: original, change_note: changeNote ?? "" },
            null,
            2,
          ) + "\n",
        );
    }
    await publishBatch(
      files,
      path.join(path.dirname(p), "work", "transactions"),
      { [p]: digest },
    );
    return candidate;
  });
}
