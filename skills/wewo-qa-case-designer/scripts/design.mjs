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
import {
  validateSourceCache,
  validateSourceSections,
} from "./sources.mjs";

const CORE_CONDITION_FAMILIES = [
  "validation",
  "failure",
  "authorization",
  "state",
  "collection",
  "cross-object",
];

const RISK_PATTERNS = {
  failure: ["cancel", "fail", "retry", "duplicate", "partial"],
  authorization: [
    "invisible",
    "visible-not-actionable",
    "interface",
    "parameter",
    "derivation",
  ],
  collection: ["cardinality", "pagination", "tie", "count", "dedup"],
  consistency: ["count-update", "batch-retry"],
  isolation: ["stale-response", "cross-object"],
  state: ["before-after", "claim", "recover", "re-entry", "sla", "assignment"],
  downstream: ["consumer"],
  copy: [
    "copy-clear",
    "attachment-reference",
    "independence",
    "time-history",
    "invalid",
    "version",
    "initial-state",
  ],
};

const ATOMICITY_TITLE =
  /(完整|要素|各项|所有|全部|正常|正确|一致|符合|可用|有效)/;
export function atomicityCandidates(leaves) {
  return leaves.filter(
    (leaf) =>
      ATOMICITY_TITLE.test(leaf.title ?? "") &&
      ((leaf.condition_refs ?? []).length > 1 ||
        /[；。]/.test(leaf.verification?.expected ?? "")),
  );
}

export function conditionAtomicityCandidates(conditions, leavesById) {
  return conditions.filter((condition) => {
    const points = (condition.point_refs ?? [])
      .map((id) => leavesById[id])
      .filter(Boolean);
    return (
      points.length > 1 &&
      new Set(
        points.map((leaf) => leaf.verification?.expected).filter(Boolean),
      ).size > 1
    );
  });
}

const FLAT_GROUP_LIMIT = 5;
const FLAT_GROUP_HARD_LIMIT = 8;
function leafConditions(leaf, conditionById) {
  return (leaf.condition_refs ?? [])
    .map((id) => conditionById[id])
    .filter(Boolean);
}
function conditionFacets(conditions) {
  const families = new Set(),
    operations = new Set();
  for (const condition of conditions) {
    if (condition.family && condition.family !== "unknown")
      families.add(condition.family);
    if (condition.operation_ref) operations.add(condition.operation_ref);
    else if (condition.operation) operations.add(condition.operation);
  }
  return { families, operations };
}
export function treeStructure(tree, conditions = []) {
  const conditionById = byId(conditions),
    flat = [];
  let maxDepth = 0;
  const visit = (node, depth) => {
    maxDepth = Math.max(maxDepth, depth);
    const direct = (node.children ?? []).filter(
      (child) => !(child.children ?? []).length,
    );
    if (direct.length) {
      const facets = conditionFacets(
        direct.flatMap((leaf) => leafConditions(leaf, conditionById)),
      );
      const spread = facets.families.size > 1 || facets.operations.size > 1;
      if (
        direct.length >= FLAT_GROUP_HARD_LIMIT ||
        (direct.length >= FLAT_GROUP_LIMIT && spread)
      )
        flat.push({
          id: node.id,
          title: node.title,
          leaves: direct.length,
          families: [...facets.families].sort(),
          operations: [...facets.operations].sort(),
        });
    }
    for (const child of node.children ?? []) visit(child, depth + 1);
  };
  if (tree) visit(tree, 1);
  return { max_depth: maxDepth, flat_groups: flat };
}
export function caseBundlingCandidates(cases, leavesById, conditions = []) {
  const conditionById = byId(conditions);
  return cases
    .map((testCase) => {
      const leaves = (testCase.test_point_refs ?? [])
        .map((id) => leavesById[id])
        .filter(Boolean);
      const facets = conditionFacets(
        leaves.flatMap((leaf) => leafConditions(leaf, conditionById)),
      );
      const reasons = [];
      if (leaves.length >= 6) reasons.push("leaves=" + leaves.length);
      if (facets.operations.size > 2)
        reasons.push("operations=" + facets.operations.size);
      if (facets.families.has("failure") && facets.families.has("authorization"))
        reasons.push("failure+authorization");
      return reasons.length
        ? {
            id: testCase.id,
            title: testCase.title,
            leaves: leaves.length,
            operations: [...facets.operations].sort(),
            families: [...facets.families].sort(),
            reasons,
          }
        : null;
    })
    .filter(Boolean);
}
export function smokeModuleGaps(tree, cases) {
  if (!tree) return [];
  const full = cases.filter((c) => (c.suite_membership ?? []).includes("full")),
    smoke = cases.filter((c) =>
      (c.suite_membership ?? []).includes("smoke"),
    ),
    gaps = [];
  for (const module of tree.children ?? []) {
    const ids = new Set(
      [...walk(module)]
        .filter((node) => !(node.children ?? []).length)
        .map((node) => node.id),
    );
    const owned = (c) =>
      (c.test_point_refs ?? []).some((id) => ids.has(id));
    const fullCases = full.filter(owned);
    if (fullCases.length && !smoke.filter(owned).length)
      gaps.push({
        id: module.id,
        title: module.title,
        full_cases: fullCases.length,
      });
  }
  return gaps;
}
function structureFindings(design, ref) {
  return (design.review?.findings ?? []).filter(
    (finding) =>
      finding.category === "structure" &&
      (finding.scope_refs ?? []).includes(ref),
  );
}

export function validateStructure(
  d,
  { final = false, requireTree = false } = {},
) {
  if (!["3.0", "3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d?.schema_version))
    throw new ValidationFailure([
      "design schema 3.0, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8 or 3.9 required; preserve earlier directories and migrate their reviewed content and edits explicitly",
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
      ids = new Set(nodes.map((n) => n.id)),
      leaves = nodes.filter((n) => !n.children.length),
      leafIds = new Set(leaves.map((n) => n.id)),
      conditions = d.conditions ?? [],
      conditionById = byId(conditions),
      inventory = d.inventory ?? [],
      inventoryById = byId(inventory),
      operations = d.operations ?? [],
      operationById = byId(operations);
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

    if (
      ["3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) ||
      conditions.length ||
      inventory.length ||
      operations.length
    ) {
      for (const id of duplicates(inventory.map((x) => x.id)))
        errors.push("duplicate inventory id: " + id);
      for (const id of duplicates(operations.map((x) => x.id)))
        errors.push("duplicate operation id: " + id);
      for (const item of inventory) {
        for (const ref of item.source_refs ?? []) trace(ref, item.id, true);
        if (
          ["image", "table"].includes(item.kind) &&
          !item.asset_ref &&
          !(item.source_refs ?? []).some((ref) => ref.includes("#"))
        )
          errors.push(
            item.id +
              ": image/table inventory requires an asset_ref or anchored source_ref",
          );
        if (item.review_status === "pending" && final)
          errors.push(item.id + ": visual inventory is not reviewed");
        if (item.disposition === "covered") {
          if (!(item.condition_refs ?? []).length)
            errors.push(item.id + ": covered inventory requires condition_refs");
          for (const ref of item.condition_refs ?? []) {
            if (!conditionById[ref])
              errors.push(item.id + ": unknown condition " + ref);
            else if (conditionById[ref].disposition === "not-applicable")
              errors.push(item.id + ": covered inventory references NA condition " + ref);
            if (
              conditionById[ref] &&
              !(conditionById[ref].inventory_refs ?? []).includes(item.id)
            )
              errors.push(
                item.id + ": condition " + ref + " does not reference inventory",
              );
          }
        }
        if (item.disposition === "pending") {
          if (!(item.question_refs ?? []).length)
            errors.push(item.id + ": pending inventory requires question_refs");
          for (const ref of item.question_refs ?? [])
            if (questions[ref]?.status !== "open")
              errors.push(
                item.id + ": pending inventory requires an open question " + ref,
              );
          if (final)
            errors.push(item.id + ": pending inventory cannot be finalized");
        }
        if (item.disposition === "not-applicable") {
          if (!item.na_reason?.trim())
            errors.push(item.id + ": not-applicable inventory requires a reason");
          if (
            item.risk === "high" &&
            !(d.review.findings ?? []).some(
              (f) =>
                f.category === "coverage" &&
                (f.scope_refs ?? []).includes(item.id) &&
                (final ? f.status === "resolved" : true),
            )
          )
            errors.push(
              item.id +
                ": high-risk not-applicable inventory requires a coverage review finding" +
                (final ? " with a resolution" : ""),
            );
        }
      }
      for (const op of operations) {
        for (const ref of op.source_refs ?? []) trace(ref, op.id, true);
        for (const ref of op.inventory_refs ?? [])
          if (!inventoryById[ref])
            errors.push(op.id + ": unknown inventory " + ref);
        if (
          ["draft", "final"].includes(d.stage) &&
          !conditions.some((c) => c.operation_ref === op.id)
        )
          errors.push(op.id + ": operation has no condition");
        if (
          ["3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version)
        ) {
          const decisions = op.risk_decisions ?? [],
            byRisk = new Map(
              decisions.map((decision) => [decision.risk, decision]),
            ),
            required = new Set(["failure", "authorization"]);
          for (const risk of op.risk_profile ?? []) required.add(risk);
          for (const risk of required)
            if (!byRisk.has(risk))
              errors.push(op.id + ": risk decision missing " + risk);
          for (const decision of decisions) {
            if (decision.disposition === "covered") {
              if (!(decision.condition_refs ?? []).length)
                errors.push(
                  op.id +
                    "/" +
                    decision.risk +
                    ": covered risk needs conditions",
                );
              for (const ref of decision.condition_refs ?? []) {
                const c = conditionById[ref];
                if (!c)
                  errors.push(
                    op.id + "/" + decision.risk + ": unknown condition " + ref,
                  );
                else if (c.operation_ref !== op.id)
                  errors.push(
                    op.id +
                      "/" +
                      decision.risk +
                      ": condition belongs to another operation " +
                      ref,
                  );
                else if (c.disposition === "not-applicable")
                  errors.push(
                    op.id +
                      "/" +
                      decision.risk +
                      ": covered risk references NA condition " +
                      ref,
                  );
              }
            } else if (decision.disposition === "pending") {
              if (!(decision.question_refs ?? []).length)
                errors.push(
                  op.id +
                    "/" +
                    decision.risk +
                    ": pending risk needs questions",
                );
              for (const ref of decision.question_refs ?? [])
                if (questions[ref]?.status !== "open")
                  errors.push(
                    op.id +
                      "/" +
                      decision.risk +
                      ": pending risk needs open question " +
                      ref,
                  );
              if (final)
                errors.push(
                  op.id + "/" + decision.risk + ": pending risk cannot be finalized",
                );
            } else if (decision.disposition === "not-applicable") {
              if (!decision.reason?.trim())
                errors.push(
                  op.id + "/" + decision.risk + ": NA risk needs a reason",
                );
              if (
                ["failure", "collection", "consistency"].includes(
                  decision.risk,
                ) &&
                ((op.failures ?? []).length ||
                  (op.collections ?? []).length ||
                  (op.consumers ?? []).length)
              )
                errors.push(
                  op.id +
                    "/" +
                    decision.risk +
                    ": operation declares relevant factors; risk cannot be NA",
                );
            }
          }
        }
        if (["3.8", "3.9"].includes(d.schema_version)) {
          const riskDecisions = byId(
              (op.risk_decisions ?? []).map((decision) => ({
                ...decision,
                id: decision.risk,
              })),
            ),
            patternDecisions = op.pattern_decisions ?? [],
            patternByKey = new Map(),
            patternDuplicates = new Set();
          for (const decision of patternDecisions) {
            const key = decision.risk + "/" + decision.pattern;
            if (patternByKey.has(key)) patternDuplicates.add(key);
            patternByKey.set(key, decision);
          }
          for (const key of patternDuplicates)
            errors.push(op.id + ": duplicate pattern decision " + key);
          if (
            /克隆|复制|副本|clone|copy/i.test(op.name ?? "") &&
            !(op.risk_profile ?? []).includes("copy")
          )
            errors.push(op.id + ": copy operation must declare copy risk");
          for (const risk of op.risk_profile ?? []) {
            const riskDecision = riskDecisions[risk];
            if (!riskDecision || riskDecision.disposition !== "covered")
              continue;
            for (const pattern of RISK_PATTERNS[risk] ?? []) {
              const key = risk + "/" + pattern,
                decision = patternByKey.get(key);
              if (!decision) {
                errors.push(
                  op.id + "/" + key + ": pattern decision missing",
                );
                continue;
              }
              if (decision.disposition === "covered") {
                if (!(decision.condition_refs ?? []).length)
                  errors.push(
                    op.id + "/" + key + ": covered pattern needs conditions",
                  );
                for (const ref of decision.condition_refs ?? []) {
                  const condition = conditionById[ref];
                  if (!condition)
                    errors.push(
                      op.id + "/" + key + ": unknown condition " + ref,
                    );
                  else if (condition.operation_ref !== op.id)
                    errors.push(
                      op.id +
                        "/" +
                        key +
                        ": condition belongs to another operation " +
                        ref,
                    );
                  else if (condition.disposition === "not-applicable")
                    errors.push(
                      op.id +
                        "/" +
                        key +
                        ": covered pattern references NA condition " +
                        ref,
                    );
                }
              } else if (decision.disposition === "pending") {
                if (!(decision.question_refs ?? []).length)
                  errors.push(
                    op.id + "/" + key + ": pending pattern needs questions",
                  );
                for (const ref of decision.question_refs ?? [])
                  if (questions[ref]?.status !== "open")
                    errors.push(
                      op.id +
                        "/" +
                        key +
                        ": pending pattern needs open question " +
                        ref,
                    );
                if (final)
                  errors.push(
                    op.id + "/" + key + ": pending pattern cannot be finalized",
                  );
              } else if (decision.disposition === "not-applicable") {
                if (!decision.reason?.trim())
                  errors.push(
                    op.id + "/" + key + ": NA pattern needs a reason",
                  );
              }
            }
          }
        }
      }
      for (const c of conditions)
        if (["3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version)) {
          if (!c.operation_ref || !operationById[c.operation_ref])
            errors.push(c.id + ": condition requires a valid operation_ref");
          if (!(c.inventory_refs ?? []).length)
            errors.push(c.id + ": condition requires inventory_refs");
          for (const ref of c.inventory_refs ?? [])
            if (!inventoryById[ref])
              errors.push(c.id + ": unknown inventory " + ref);
        }
      if (
        ["3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) &&
        ["draft", "final"].includes(d.stage) &&
        (!inventory.length || !operations.length)
      )
        errors.push("schema 3.3–3.9 draft/final requires inventory and operations");
    }
    if (
      ["3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) ||
      conditions.length
    ) {
      for (const id of duplicates(conditions.map((c) => c.id)))
        errors.push("duplicate condition id: " + id);
      for (const c of conditions) {
        for (const ref of c.source_refs ?? []) trace(ref, c.id, true);
        if (!c.operation?.trim())
          errors.push(c.id + ": condition requires an operation");
        if (!c.condition?.trim())
          errors.push(c.id + ": condition requires a business condition");
        if (!CORE_CONDITION_FAMILIES.includes(c.family) && c.family !== "unknown")
          errors.push(c.id + ": condition has an unsupported family");
        const points = c.point_refs ?? [];
        if (c.disposition === "not-applicable" && points.length)
          errors.push(
            c.id + ": not-applicable condition cannot own point_refs",
          );
        if (["covered", "pending"].includes(c.disposition)) {
          if (c.disposition === "covered" && !points.length)
            errors.push(c.id + ": covered condition requires point_refs");
          for (const id of points) {
            if (!leafIds.has(id))
              errors.push(c.id + ": condition point is not a leaf: " + id);
            const leaf = leaves.find((n) => n.id === id);
            if (leaf && !(leaf.condition_refs ?? []).includes(c.id))
              errors.push(
                c.id + ": linked leaf " + id + " does not reference condition",
              );
          }
        }
        if (c.disposition === "pending") {
          if (!(c.question_refs ?? []).length)
            errors.push(c.id + ": pending condition requires question_refs");
          for (const ref of c.question_refs ?? [])
            if (questions[ref]?.status !== "open")
              errors.push(
                c.id + ": pending condition requires an open question " + ref,
              );
          if (final)
            errors.push(c.id + ": pending condition cannot be finalized");
        }
        if (c.disposition === "not-applicable") {
          if (!c.na_reason?.trim())
            errors.push(c.id + ": not-applicable condition requires a reason");
          if (
            c.risk === "high" &&
            !(d.review.findings ?? []).some(
              (f) =>
                f.category === "coverage" &&
                (f.scope_refs ?? []).includes(c.id) &&
                (final ? f.status === "resolved" : true),
            )
          )
            errors.push(
              c.id +
                ": high-risk not-applicable condition requires a coverage review finding" +
                (final ? " with a resolution" : ""),
            );
        }
      }
      if (
        ["3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) &&
        ["draft", "final"].includes(d.stage) &&
        !conditions.length
      )
        errors.push("schema 3.2–3.9 draft/final requires a condition ledger");
      for (const leaf of leaves) {
        const refs = leaf.condition_refs ?? [];
        if (["3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) && !refs.length)
          errors.push(
            leaf.id + ": leaf requires condition_refs in schema 3.2–3.9",
          );
        for (const ref of refs)
          if (!conditionById[ref])
            errors.push(leaf.id + ": unknown condition " + ref);
        if (leaf.status === "confirmed")
          for (const ref of refs)
            if (conditionById[ref]?.disposition === "not-applicable")
              errors.push(
                leaf.id + ": leaf references a not-applicable condition " + ref,
              );
      }
      if (["draft", "final"].includes(d.stage)) {
        const represented = new Set([
          ...conditions.flatMap((c) => c.source_refs ?? []),
          ...inventory.flatMap((i) => i.source_refs ?? []),
          ...d.decisions.flatMap((x) => x.source_refs ?? []),
          ...d.exclusions.flatMap((x) => x.source_refs ?? []),
          ...leaves.flatMap((n) => n.trace_refs ?? []),
        ]);
        for (const s of d.sources)
          if (s.scope === "included")
            for (const excerpt of s.excerpts ?? [])
              if (!represented.has(s.id + "#" + excerpt.anchor))
                errors.push(
                  s.id +
                    ": included excerpt is not represented by inventory, condition, decision, exclusion or leaf: " +
                    excerpt.anchor,
                );
        if (["3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version))
          for (const s of d.sources)
            if (s.scope === "included")
              for (const excerpt of s.excerpts ?? []) {
                const kind =
                  excerpt.kind ??
                  (/^(图|page:)/.test(excerpt.anchor) ? "image" : null);
                if (
                  ["image", "table", "page"].includes(kind) &&
                  !inventory.some((i) =>
                    (i.source_refs ?? []).includes(
                      s.id + "#" + excerpt.anchor,
                    ),
                  )
                )
                  errors.push(
                    s.id +
                      ": visual/table excerpt requires a dedicated inventory item: " +
                      excerpt.anchor,
                  );
              }
      }
      if (["3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version)) {
        for (const leaf of atomicityCandidates(leaves)) {
          const findings = (d.review.findings ?? []).filter(
            (finding) =>
              finding.category === "atomicity" &&
              (finding.scope_refs ?? []).includes(leaf.id),
          );
          if (!findings.length)
            errors.push(
              leaf.id +
                ": broad leaf requires an atomicity review finding or must be split",
            );
          else if (final && !findings.some((f) => f.status === "resolved"))
            errors.push(leaf.id + ": atomicity review is unresolved");
        }
      }
      if (["3.7", "3.8", "3.9"].includes(d.schema_version)) {
        const leafById = byId(leaves);
        for (const condition of conditionAtomicityCandidates(
          conditions,
          leafById,
        )) {
          const findings = (d.review.findings ?? []).filter(
            (finding) =>
              finding.category === "atomicity" &&
              (finding.scope_refs ?? []).includes(condition.id),
          );
          if (!findings.length)
            errors.push(
              condition.id +
                ": condition has multiple distinct expected outcomes; split it or add an atomicity review finding",
            );
          else if (final && !findings.some((f) => f.status === "resolved"))
            errors.push(condition.id + ": condition atomicity review is unresolved");
        }
      }
      if (d.schema_version === "3.9") {
        const requireStructure = (ref, problem, remedy) => {
          const findings = structureFindings(d, ref);
          if (!findings.length)
            errors.push(
              ref + ": " + problem + " " + remedy,
            );
          else if (final && !findings.some((f) => f.status === "resolved"))
            errors.push(ref + ": structure review is unresolved");
        };
        const shape = treeStructure(d.tree, conditions);
        if (leaves.length >= 40 && shape.max_depth <= 4)
          requireStructure(
            d.tree.id,
            "tree holds " +
              leaves.length +
              " leaves at only depth " +
              shape.max_depth +
              "; add condition/role/state/entry branches",
            "or add a structure review finding",
          );
        for (const group of shape.flat_groups)
          requireStructure(
            group.id,
            "group directly holds " +
              group.leaves +
              " leaves across " +
              group.families.join("/") +
              "; branch by condition/aspect",
            "or add a structure review finding",
          );
        for (const bundled of caseBundlingCandidates(
          d.cases,
          byId(leaves),
          conditions,
        ))
          requireStructure(
            bundled.id,
            "case bundles " +
              bundled.reasons.join(", ") +
              "; split by preparation/path/observation",
            "or add a structure review finding",
          );
        for (const gap of smokeModuleGaps(d.tree, d.cases))
          requireStructure(
            gap.id,
            "module has " +
              gap.full_cases +
              " full cases but no smoke case for its core journey; add a module smoke case",
            "or add a structure review finding",
          );
      }
    }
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
    "conditions",
    "inventory",
    "operations",
  ])
    d[key] ??= [];
  d.review ??= { status: "pending" };
  // First authoring may place an explicit leaf beside its observing step.
  // This is a lossless notation, never business inference or an update route.
  if (["3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) && d.tree) {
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
            ["3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version) &&
            !(leaf.condition_refs ?? []).length
          )
            throw new ValidationFailure([
              "inline point requires condition_refs in schema 3.2–3.9",
            ]);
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
      if (["3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version)) {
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
  const nodes = d.tree ? [...walk(d.tree)] : [],
    leaves = nodes.filter((n) => !n.children.length),
    conditions = d.conditions ?? [],
    inventory = d.inventory ?? [],
    operations = d.operations ?? [],
    highRisk = conditions.filter((c) => c.risk === "high"),
    highRiskCovered = highRisk.filter((c) => c.disposition === "covered"),
    highRiskInventory = inventory.filter((i) => i.risk === "high"),
    highRiskInventoryCovered = highRiskInventory.filter(
      (i) => i.disposition === "covered",
    ),
    visual = inventory.filter((i) => ["image", "table"].includes(i.kind)),
    atomicity = atomicityCandidates(leaves),
    conditionAtomicity = conditionAtomicityCandidates(conditions, byId(leaves)),
    structure = treeStructure(d.tree, conditions),
    bundling = caseBundlingCandidates(d.cases, byId(leaves), conditions),
    smokeGaps = smokeModuleGaps(d.tree, d.cases),
    fullModules = (d.tree?.children ?? []).filter((module) =>
      d.cases.some(
        (c) =>
          (c.suite_membership ?? []).includes("full") &&
          [...walk(module)].some(
            (node) =>
              !(node.children ?? []).length &&
              (c.test_point_refs ?? []).includes(node.id),
          ),
      ),
    );
  return {
    cases: d.cases.length,
    assertions: d.cases.reduce((n, c) => n + c.assertions.length, 0),
    test_points: leaves.length,
    conditions: conditions.length,
    conditions_covered: conditions.filter((c) => c.disposition === "covered")
      .length,
    conditions_pending: conditions.filter((c) => c.disposition === "pending")
      .length,
    conditions_not_applicable: conditions.filter(
      (c) => c.disposition === "not-applicable",
    ).length,
    high_risk_conditions: highRisk.length,
    high_risk_covered: highRiskCovered.length,
    high_risk_ratio: highRisk.length
      ? Math.round((highRiskCovered.length / highRisk.length) * 10000) / 10000
      : null,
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
    operations_with_risk_decisions: operations.filter(
      (op) => (op.risk_decisions ?? []).length,
    ).length,
    risk_decisions_total: operations.reduce(
      (n, op) => n + (op.risk_decisions ?? []).length,
      0,
    ),
    risk_decisions_covered: operations.reduce(
      (n, op) =>
        n +
        (op.risk_decisions ?? []).filter(
          (decision) => decision.disposition === "covered",
        ).length,
      0,
    ),
    risk_decisions_pending: operations.reduce(
      (n, op) =>
        n +
        (op.risk_decisions ?? []).filter(
          (decision) => decision.disposition === "pending",
        ).length,
      0,
    ),
    risk_decisions_not_applicable: operations.reduce(
      (n, op) =>
        n +
        (op.risk_decisions ?? []).filter(
          (decision) => decision.disposition === "not-applicable",
        ).length,
      0,
    ),
    pattern_decisions_total: operations.reduce(
      (n, op) => n + (op.pattern_decisions ?? []).length,
      0,
    ),
    pattern_decisions_covered: operations.reduce(
      (n, op) =>
        n +
        (op.pattern_decisions ?? []).filter(
          (decision) => decision.disposition === "covered",
        ).length,
      0,
    ),
    pattern_decisions_pending: operations.reduce(
      (n, op) =>
        n +
        (op.pattern_decisions ?? []).filter(
          (decision) => decision.disposition === "pending",
        ).length,
      0,
    ),
    pattern_decisions_not_applicable: operations.reduce(
      (n, op) =>
        n +
        (op.pattern_decisions ?? []).filter(
          (decision) => decision.disposition === "not-applicable",
        ).length,
      0,
    ),
    visual_inventory_total: visual.length,
    visual_inventory_reviewed: visual.filter(
      (i) => i.review_status === "reviewed",
    ).length,
    visual_inventory_unreadable: visual.filter(
      (i) => i.review_status === "unreadable",
    ).length,
    high_risk_inventory_total: highRiskInventory.length,
    high_risk_inventory_covered: highRiskInventoryCovered.length,
    high_risk_inventory_ratio: highRiskInventory.length
      ? Math.round(
          (highRiskInventoryCovered.length / highRiskInventory.length) * 10000,
        ) / 10000
      : null,
    orphan_leaves:
      ["3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(d.schema_version)
        ? leaves.filter((n) => !(n.condition_refs ?? []).length).length
        : 0,
    atomicity_candidates: atomicity.length,
    atomicity_reviewed: atomicity.filter((leaf) =>
      (d.review.findings ?? []).some(
        (finding) =>
          finding.category === "atomicity" &&
          (finding.scope_refs ?? []).includes(leaf.id) &&
          finding.status === "resolved",
      ),
    ).length,
    condition_atomicity_candidates: conditionAtomicity.length,
    condition_atomicity_reviewed: conditionAtomicity.filter((condition) =>
      (d.review.findings ?? []).some(
        (finding) =>
          finding.category === "atomicity" &&
          (finding.scope_refs ?? []).includes(condition.id) &&
          finding.status === "resolved",
      ),
    ).length,
    tree_depth: structure.max_depth,
    flat_groups: structure.flat_groups.length,
    average_leaves_per_case: d.cases.length
      ? Math.round((leaves.length / d.cases.length) * 100) / 100
      : null,
    case_bundling_candidates: bundling.length,
    smoke_modules_total: fullModules.length,
    smoke_module_gaps: smokeGaps.length,
    smoke_modules_covered: fullModules.length - smokeGaps.length,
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
    fail([
      ...validateSourceCache(candidate, path.dirname(p)),
      ...validateSourceSections(candidate, path.dirname(p)),
    ]);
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
        oldConditions = byId(original.conditions ?? []),
        newConditions = byId(candidate.conditions ?? []),
        oldInventory = byId(original.inventory ?? []),
        newInventory = byId(candidate.inventory ?? []),
        oldOperations = byId(original.operations ?? []),
        newOperations = byId(candidate.operations ?? []),
        retired =
          oldPoints.some((id) => !newPoints.has(id)) ||
          Object.keys(oldConditions).some((id) => !newConditions[id]) ||
          Object.keys(oldInventory).some((id) => !newInventory[id]) ||
          Object.keys(oldOperations).some((id) => !newOperations[id]) ||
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
