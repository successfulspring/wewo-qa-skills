import path from "node:path";
import {
  ValidationFailure,
  fail,
  loadJson,
  schemaErrors,
  EXEC_SCHEMA,
  byId,
  duplicates,
  unique,
  difference,
  sameSet,
  equal,
  walk,
  reviewErrors,
  pendingErrors,
  caseScopeErrors,
  fileHash,
  existsFile,
  safePath,
  timestamp,
  operation,
} from "./core.mjs";
import { validateStructure } from "../../skills/wewo-qa-case-designer/scripts/design.mjs";
import {
  validateSourceCache,
  validateSourceSections,
} from "../../skills/wewo-qa-case-designer/scripts/sources.mjs";
import {
  isExternal,
  validateInputStructure,
  validateInputFiles,
  validateCaseInputs,
  caseInputDigest,
  expectedRuntimeIds,
  validateReadiness,
  selectedPairs,
  pairRequirements,
  requireReady,
  deferredRequirements,
  verifyFrozenInputs,
  preparationErrors,
} from "../../skills/wewo-qa-case-executor/scripts/execution.mjs";
import {
  checkErrors,
  evaluateObservations,
  directExecutionIssues,
} from "../../skills/wewo-qa-case-executor/scripts/observations.mjs";
import {
  validateLifecycleResult,
  receiptFile,
  readEvents,
} from "../../skills/wewo-qa-case-executor/scripts/native.mjs";

export function validateManifest(
  m,
  { final = true, authoring = false, importOnly = false } = {},
) {
  if (importOnly && (final || authoring))
    throw new ValidationFailure([
      "import inspection cannot authorize design or a final baseline",
    ]);
  if (authoring && final)
    throw new ValidationFailure([
      "authoring preflight cannot validate a final baseline",
    ]);
  if (isExternal(m)) validateInputStructure(m);
  else
    validateStructure(m, { final, requireTree: m.stage !== "clarification" });
  const errors = pendingErrors(m.cases, {
      final: final || m.stage !== "draft",
      questions: new Set(
        (m.questions ?? []).filter((q) => q.status === "open").map((q) => q.id),
      ),
    }),
    sources = byId(m.sources),
    decisions = byId(m.decisions),
    targets = byId(m.project.targets),
    requirements = byId(m.runtime_requirements),
    cases = byId(m.cases),
    leaves = m.tree
      ? byId([...walk(m.tree)].filter((n) => !n.children.length))
      : null;
  for (const [name, rows] of [
    ["source", m.sources],
    ["decision", m.decisions],
    ["target", m.project.targets],
    ["runtime requirement", m.runtime_requirements],
    ["case", m.cases],
  ])
    for (const id of duplicates(rows.map((x) => x.id)))
      errors.push(`duplicate ${name} id: ${id}`);
  errors.push(...reviewErrors(m.review, { final }));
  if (final && (m.review.status !== "confirmed" || !m.review.reviewed_at))
    errors.push(
      "case design review is pending; reconcile Excel edits and review before execution",
    );
  for (const r of m.runtime_requirements) {
    if (r.scope !== "target" && r.target_ids?.length)
      errors.push(
        r.id + ": only target-scoped requirements may declare target_ids",
      );
    for (const id of r.target_ids ?? [])
      if (!targets[id]?.in_scope)
        errors.push(r.id + ": unknown or out-of-scope target " + id);
    if (r.kind === "credential" && !r.sensitive)
      errors.push(r.id + ": credential requirements must be sensitive");
    if (
      r.sensitive &&
      !["secret-reference", "authenticated-session"].includes(r.collection)
    )
      errors.push(
        r.id +
          ": sensitive requirements must use secret-reference or authenticated-session collection",
      );
    if (
      !r.sensitive &&
      ["secret-reference", "authenticated-session"].includes(r.collection)
    )
      errors.push(r.id + ": secret/session collection requires sensitive=true");
  }
  for (const d of m.decisions)
    if (d.status === "assumed" && !d.rationale?.trim())
      errors.push(d.id + ": assumed decision requires rationale");
  for (const c of m.cases) {
    const label = c.id;
    if (!importOnly) errors.push(...caseScopeErrors(c));
    for (const p of c.scope_review?.human_prerequisites ?? [])
      if (
        !c.runtime_requirement_refs.includes(p.runtime_requirement_ref) ||
        requirements[p.runtime_requirement_ref]?.collection !== "user-input"
      )
        errors.push(
          label +
            ": excluded-business prerequisite must reference a human-supplied runtime requirement: " +
            p.runtime_requirement_ref,
        );
    if (!c.suite_membership.includes("full"))
      errors.push(label + ": every case must belong to full");
    if (
      c.suite_membership.includes("smoke") &&
      !c.suite_membership.includes("regression")
    )
      errors.push(label + ": smoke membership requires regression membership");
    for (const ref of c.source_refs) {
      const [root, anchor] = ref.split("#"),
        s = sources[root];
      if (!s && !decisions[root])
        errors.push(label + ": unknown source or decision reference " + ref);
      if (
        s &&
        (s.scope !== "included" ||
          s.read_status !== "read" ||
          (anchor && !s.excerpts.some((e) => e.anchor === anchor)))
      )
        errors.push(
          label + ": case source anchor is unread, excluded or unknown: " + ref,
        );
    }
    for (const id of c.runtime_requirement_refs) {
      if (!requirements[id])
        errors.push(label + ": unknown runtime requirement " + id);
      else if (requirements[id].scope === "target")
        errors.push(
          label +
            ": target-scoped runtime requirement " +
            id +
            " must be referenced by an automation target",
        );
    }
    for (const a of c.assertions)
      for (const id of a.runtime_requirement_refs ?? []) {
        const n = requirements[id];
        if (
          !n ||
          (n.scope === "target" &&
            a.target_ids.some((t) => !n.target_ids.includes(t)))
        )
          errors.push(
            label +
              ": unknown or inapplicable assertion runtime requirement " +
              id,
          );
      }
    if (leaves)
      for (const id of c.test_point_refs)
        if (!leaves[id])
          errors.push(
            label + ": unknown or non-leaf test point reference " + id,
          );
    for (const id of c.applicable_targets)
      if (!targets[id]?.in_scope)
        errors.push(
          label + ": unknown or out-of-scope applicable target " + id,
        );
    if (duplicates(c.automation.map((a) => a.target_id)).length)
      errors.push(label + ": duplicate automation assessment");
    if (
      (!["3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(m.schema_version) &&
        !sameSet(
          c.applicable_targets,
          c.automation.map((a) => a.target_id),
        )) ||
      c.automation.some((a) => !c.applicable_targets.includes(a.target_id))
    )
      errors.push(
        label + ": automation assessment must exactly match applicable targets",
      );
    if (duplicates(c.assertions.map((a) => a.id)).length)
      errors.push(label + ": duplicate planned assertion");
    if (
      !sameSet(
        c.steps.flatMap((s) => s.assertion_refs),
        c.assertions.map((a) => a.id),
      )
    )
      errors.push(label + ": steps must exactly cover planned assertions");
    if (
      !sameSet(
        c.assertions.flatMap((a) => a.test_point_refs),
        c.test_point_refs,
      )
    )
      errors.push(
        label +
          ": planned assertions must exactly cover case test-point references",
      );
    for (const a of c.assertions) {
      if (leaves)
        for (const id of a.test_point_refs) {
          const leaf = leaves[id] ?? {};
          if (
            (a.status === "pending") !== (leaf.status === "pending") ||
            !sameSet(a.question_refs ?? [], leaf.question_refs ?? [])
          )
            errors.push(
              a.id +
                ": pending assertion and leaf question references disagree",
            );
          if (
            !importOnly &&
            leaf.verification &&
            a.expected !== leaf.verification.expected
          )
            errors.push(
              label +
                "/" +
                a.id +
                ": assertion expectation differs from confirmed leaf " +
                id +
                "; reconcile the business baseline before final export",
            );
        }
      if (
        a.status !== "pending" &&
        (!["3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9"].includes(m.schema_version) || a.check)
      )
        errors.push(
          ...checkErrors(a.check).map((e) => label + "/" + a.id + ": " + e),
        );
      if (difference(a.target_ids, c.applicable_targets).length)
        errors.push(
          label + "/" + a.id + ": assertion has non-applicable target",
        );
    }
    for (const target of c.applicable_targets)
      if (
        !sameSet(
          c.assertions
            .filter((a) => a.target_ids.includes(target))
            .flatMap((a) => a.test_point_refs),
          c.test_point_refs,
        )
      )
        errors.push(
          label +
            "/" +
            target +
            ": each target requires planned assertions for every case test point",
        );
    for (const a of c.automation) {
      for (const id of a.runtime_requirement_refs) {
        const r = requirements[id];
        if (!r)
          errors.push(
            label + "/" + a.target_id + ": unknown runtime requirement " + id,
          );
        else if (r.scope === "target" && !r.target_ids?.includes(a.target_id))
          errors.push(
            label +
              "/" +
              a.target_id +
              ": runtime requirement " +
              id +
              " does not apply to this target",
          );
      }
      if (a.feasibility === "manual" && a.candidate_route !== "none")
        errors.push(label + ": manual assessment must use route none");
      if (a.feasibility !== "manual" && a.candidate_route === "none")
        errors.push(
          label + ": execution assessment requires an execution route",
        );
      if (
        a.feasibility === "conditional" &&
        !c.runtime_requirement_refs.length &&
        !a.runtime_requirement_refs.length &&
        !c.assertions.some(
          (check) =>
            check.target_ids.includes(a.target_id) &&
            check.runtime_requirement_refs?.length,
        )
      )
        errors.push(
          label +
            ": conditional automation requires a structured runtime requirement",
        );
    }
    if (
      ["irreversible", "external"].includes(c.safety.impact) &&
      !c.safety.requires_confirmation
    )
      errors.push(
        label + ": " + c.safety.impact + " impact requires confirmation",
      );
    if (c.variant_of && (c.variant_of === c.id || !cases[c.variant_of]))
      errors.push(label + ": variant_of references unknown case or itself");
  }
  if (leaves)
    for (const id of difference(
      Object.keys(leaves),
      m.cases.flatMap((c) => c.test_point_refs),
    ))
      errors.push(id + ": leaf test point is not covered by any case");
  const casePoints = new Set(
    (m.cases ?? []).flatMap((c) => c.test_point_refs ?? []),
  );
  const conditionById = byId(m.conditions ?? []),
    inventoryById = byId(m.inventory ?? []),
    operationById = byId(m.operations ?? []);
  for (const condition of m.conditions ?? []) {
    if (condition.disposition !== "covered") continue;
    if (
      !(condition.point_refs ?? []).some(
        (id) => leaves?.[id] && casePoints.has(id),
      )
    )
      errors.push(
        condition.id + ": covered condition has no case-backed leaf",
      );
    if (m.schema_version === "3.3") {
      if (!operationById[condition.operation_ref])
        errors.push(
          condition.id + ": covered condition has an unknown operation_ref",
        );
      for (const ref of condition.inventory_refs ?? [])
        if (!inventoryById[ref])
          errors.push(
            condition.id + ": covered condition has unknown inventory " + ref,
          );
    }
  }
  for (const item of m.inventory ?? []) {
    if (item.disposition !== "covered") continue;
    for (const ref of item.condition_refs ?? []) {
      const condition = conditionById[ref];
      if (!condition || condition.disposition !== "covered")
        errors.push(
          item.id + ": covered inventory references a non-covered condition " + ref,
        );
      else if (
        !(condition.point_refs ?? []).some(
          (id) => leaves?.[id] && casePoints.has(id),
        )
      )
        errors.push(
          item.id + ": covered inventory condition is not case-backed " + ref,
        );
    }
  }
  for (const op of m.operations ?? [])
    if (!(m.conditions ?? []).some((c) => c.operation_ref === op.id))
      errors.push(op.id + ": operation has no linked condition");
  const knownReviewRefs = new Set([
    ...(m.tree ? [...walk(m.tree)].map((n) => n.id) : []),
    ...(m.cases ?? []).map((c) => c.id),
    ...(m.conditions ?? []).map((c) => c.id),
    ...(m.inventory ?? []).map((i) => i.id),
    ...(m.operations ?? []).map((o) => o.id),
    ...(m.questions ?? []).map((q) => q.id),
    ...(m.decisions ?? []).map((d) => d.id),
    ...(m.sources ?? []).flatMap((s) => [
      s.id,
      ...(s.excerpts ?? []).map((e) => s.id + "#" + e.anchor),
    ]),
  ]);
  for (const finding of m.review?.findings ?? [])
    for (const ref of finding.scope_refs ?? [])
      if (!knownReviewRefs.has(ref))
        errors.push(finding.id + ": unknown review scope " + ref);
  for (const id of difference(
    Object.keys(requirements),
    m.cases.flatMap((c) => [
      ...c.runtime_requirement_refs,
      ...c.automation.flatMap((a) => a.runtime_requirement_refs),
      ...c.assertions.flatMap((a) => a.runtime_requirement_refs ?? []),
    ]),
  ))
    errors.push(
      id +
        ": runtime requirement is not referenced by any case or target assessment",
    );
  fail(errors);
}
export async function validateManifestFile(p, options = {}) {
  return operation(async () => {
    const m = loadJson(p);
    validateManifest(m, options);
    if (isExternal(m)) await validateInputFiles(m, p);
    else
      fail([
        ...validateSourceCache(m, path.dirname(p)),
        ...validateSourceSections(m, path.dirname(p)),
      ]);
    return m;
  });
}
export async function validateProfile(p, m, manifestPath) {
  const errors = schemaErrors(
    p,
    path.join(EXEC_SCHEMA, "execution-profile.schema.json"),
  );
  fail(errors);
  if (p.manifest_sha256 !== fileHash(manifestPath))
    errors.push("manifest_sha256 does not match the supplied manifest");
  try {
    if (
      p.case_workbook_sha256 !==
      (await caseInputDigest(m, manifestPath, p.suite))
    )
      errors.push("case_workbook_sha256 does not match selected case input");
  } catch (e) {
    if (e.code === "ENOENT")
      errors.push(
        "case_workbook_sha256 does not match selected suite workbook",
      );
    else throw e;
  }
  const targets = byId(m.project.targets);
  for (const id of p.targets)
    if (!targets[id]?.in_scope)
      errors.push(
        "execution profile references unknown or out-of-scope target " + id,
      );
  errors.push(...validateReadiness(p, m));
  const expected = unique([
      ...expectedRuntimeIds(m, p.suite, p.targets),
      ...(p.case_readiness ?? [])
        .filter((i) => i.status !== "manual")
        .flatMap((i) => i.runtime_requirement_refs),
    ]),
    actual = p.bindings.map((b) => b.requirement_id);
  for (const id of duplicates(actual))
    errors.push("duplicate runtime binding: " + id);
  for (const id of difference(expected, actual))
    errors.push("missing runtime binding for " + id);
  for (const id of difference(actual, expected))
    errors.push("unexpected runtime binding for " + id);
  const needs = byId([
      ...m.runtime_requirements,
      ...(p.discovered_requirements ?? []),
    ]),
    human = m.cases
      .filter(
        (c) =>
          c.suite_membership.includes(p.suite) &&
          c.applicable_targets.some((t) => p.targets.includes(t)),
      )
      .flatMap((c) =>
        (c.scope_review?.human_prerequisites ?? []).map(
          (h) => h.runtime_requirement_ref,
        ),
      );
  for (const b of p.bindings) {
    const r = needs[b.requirement_id],
      id = b.requirement_id;
    if (!r) continue;
    if (b.status === "resolved") {
      if (human.includes(id) && b.source !== "user-input")
        errors.push(
          id +
            ": excluded-business prerequisite requires human-supplied preparation",
        );
      if (!b.source) errors.push(id + ": resolved binding requires source");
      if (r.sensitive) {
        if (b.value)
          errors.push(
            id +
              ": sensitive value must not be stored in execution-profile.json",
          );
        if (!b.secret_ref && !b.session_ref)
          errors.push(
            id +
              ": resolved sensitive binding requires secret_ref or session_ref",
          );
        if (!["secret-reference", "authenticated-session"].includes(b.source))
          errors.push(
            id +
              ": sensitive binding source must be secret-reference or authenticated-session",
          );
      } else {
        if (!b.value)
          errors.push(id + ": resolved non-sensitive binding requires value");
        if (b.secret_ref || b.session_ref)
          errors.push(
            id +
              ": non-sensitive binding must not use secret_ref or session_ref",
          );
      }
    } else {
      if (b.value || b.secret_ref || b.session_ref)
        errors.push(
          id + ": unresolved binding must not contain a value or reference",
        );
      if (b.status === "unavailable" && !b.notes)
        errors.push(id + ": unavailable binding requires notes");
    }
  }
  fail(errors);
}
export async function validateProfileFile(p, manifestPath) {
  const m = await validateManifestFile(manifestPath);
  await validateCaseInputs(m, manifestPath);
  const profile = loadJson(p);
  await validateProfile(profile, m, manifestPath);
  if (
    path.resolve(path.dirname(p), profile.manifest_path) !==
    path.resolve(manifestPath)
  )
    throw new ValidationFailure([
      "manifest_path in execution profile does not resolve to the supplied manifest",
    ]);
  return { profile, manifest: m };
}

export async function validateResults(
  data,
  m,
  manifestPath,
  base = null,
  profile = null,
) {
  const errors = schemaErrors(
    data,
    path.join(EXEC_SCHEMA, "execution-results.schema.json"),
  );
  fail(errors);
  const run = data.run;
  if (run.input_files) {
    try {
      verifyFrozenInputs(run, m, manifestPath);
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (run.manifest_sha256 !== fileHash(manifestPath))
    errors.push("run.manifest_sha256 does not match the supplied manifest");
  try {
    if (
      run.case_workbook_sha256 !==
      (await caseInputDigest(m, manifestPath, run.suite))
    )
      errors.push(
        "run.case_workbook_sha256 does not match selected case input",
      );
  } catch (e) {
    if (e.code === "ENOENT")
      errors.push(
        "run.case_workbook_sha256 does not match selected suite workbook",
      );
    else throw e;
  }
  if (timestamp(run.finished_at) < timestamp(run.started_at))
    errors.push("run.finished_at precedes run.started_at");
  const targets = byId(m.project.targets);
  for (const t of run.targets)
    if (!targets[t]?.in_scope)
      errors.push("run references unknown or out-of-scope target " + t);
  if (profile) {
    if (data.schema_version === "1.4") {
      if (
        profile.schema_version !== "1.2" ||
        !equal(run.environments, profile.environments)
      )
        errors.push(
          "result environments differ from the frozen execution profile",
        );
      else if (
        !equal(
          run.environment,
          Object.fromEntries(
            ["name", "kind", "build"].map((k) => [
              k,
              profile.environments[0][k],
            ]),
          ),
        )
      )
        errors.push("summary environment differs from its target identity");
    }
    if (profile.suite !== run.suite)
      errors.push("execution profile suite does not match result run");
    if (!sameSet(profile.targets, run.targets))
      errors.push("execution profile targets do not match result run");
    if (profile.case_workbook_sha256 !== run.case_workbook_sha256)
      errors.push("execution profile workbook does not match result run");
  }
  const statuses = Object.fromEntries(
      (profile?.bindings ?? []).map((b) => [b.requirement_id, b.status]),
    ),
    expected = selectedPairs(m, run.suite, run.targets).map(
      ([c, t]) => c.id + "/" + t,
    ),
    actual = data.results.map((r) => r.case_id + "/" + r.target_id);
  for (const id of duplicates(actual))
    errors.push("duplicate result for " + id);
  for (const id of difference(expected, actual))
    errors.push("missing result for " + id);
  for (const id of difference(actual, expected))
    errors.push("unexpected result for " + id);
  const cases = byId(m.cases);
  for (const r of data.results) {
    const c = cases[r.case_id],
      auto = c?.automation.find((a) => a.target_id === r.target_id),
      label = r.case_id + "/" + r.target_id,
      status = r.status;
    if (!c) continue;
    const add = (s) => errors.push(label + ": " + s);
    if (!auto) {
      if (
        r.attempts ||
        !["blocked", "not-run"].includes(status) ||
        r.assertions.length ||
        r.evidence.length ||
        r.native_test ||
        r.direct_execution
      )
        add(
          "unprepared case cannot contain execution results or a passing status",
        );
      continue;
    }
    if (r.attempts || ["passed", "failed", "flaky"].includes(status)) {
      const unprepared = preparationErrors(c, r.target_id);
      if (unprepared.length) {
        errors.push(...unprepared);
        continue;
      }
    }
    if (profile && ["passed", "failed", "flaky"].includes(status)) {
      const allowed =
        r.direct_execution && status !== "passed"
          ? deferredRequirements(profile, c, r.target_id)
          : [];
      const unresolved = pairRequirements(profile, c, r.target_id).filter(
        (id) => statuses[id] !== "resolved" && !allowed.includes(id),
      );
      if (unresolved.length)
        add(
          "executed result has unresolved runtime requirement(s) " +
            unresolved.join(", "),
        );
    }
    if (
      profile?.approval &&
      (r.attempts || ["passed", "failed", "flaky"].includes(status)) &&
      !profile.approval.pairs.some(
        (x) => x.case_id === c.id && x.target_id === r.target_id,
      )
    )
      add("attempt outside confirmed scope");
    if (auto.feasibility === "manual") {
      if (status !== "not-run" || r.attempts !== 0)
        add("manual case must be not-run with zero attempts");
      if (!r.blocker?.toLowerCase().includes("manual"))
        add("manual not-run result must identify manual-only blocker");
    }
    const planned = byId(
        c.assertions.filter((a) => a.target_ids.includes(r.target_id)),
      ),
      submitted = r.assertions.map((a) => a.assertion_id),
      evidence = byId(r.evidence);
    for (const id of duplicates(submitted))
      add("duplicate result assertion " + id);
    if (["passed", "failed", "flaky"].includes(status) || r.attempts > 0)
      for (const id of difference(Object.keys(planned), submitted))
        add("missing required assertion " + id);
    for (const id of difference(submitted, Object.keys(planned)))
      add("unknown or inapplicable assertion " + id);
    if (r.direct_execution || (run.execution_mode === "direct" && r.attempts)) {
      try {
        if (run.execution_mode !== "direct" || data.schema_version !== "1.4")
          throw Error("direct execution requires a current direct invocation");
        const ready = requireReady(profile, r.case_id, r.target_id, {
          allowPartial: true,
        });
        for (const a of ready.deferred_assertions ?? []) {
          if (
            r.assertions.find((x) => x.assertion_id === a.assertion_id)
              ?.status !== "not-evaluated"
          )
            throw Error(
              "deferred check cannot be evaluated without verified prerequisites",
            );
        }
        const issues = directExecutionIssues(r, c, run, base);
        if (status === "passed" && issues.length)
          throw Error(issues.join("; "));
      } catch (e) {
        add("invalid direct execution: " + e.message);
      }
    } else if (data.schema_version === "1.4" && r.attempts && !r.native_test)
      add("executed result lacks direct or native execution evidence");
    if (r.native_test && base) {
      const link = r.native_test,
        receiptPath = safePath(base, link.receipt_path);
      if (
        !existsFile(receiptPath) ||
        fileHash(receiptPath) !== link.receipt_sha256
      )
        add("native receipt missing or changed");
      else {
        const receipt = loadJson(receiptPath);
        if (receipt.format === "wewo-qa-native-run/2") {
          try {
            if (
              data.schema_version !== "1.4" ||
              !equal(receipt.environments, run.environments)
            )
              throw Error("native environment baseline mismatch");
            if (
              receipt.profile_sha256 !== run.execution_profile_sha256 ||
              receipt.manifest_sha256 !== run.manifest_sha256
            )
              throw Error("native receipt baseline mismatch");
            requireReady(profile, r.case_id, r.target_id);
            const binding = receipt.bindings.find(
              (b) => b.case_id === r.case_id && b.target_id === r.target_id,
            );
            validateLifecycleResult(
              receipt,
              readEvents(receiptFile(base, receipt, "observations")),
              binding,
              r,
            );
          } catch (e) {
            if (
              ["passed", "failed", "flaky"].includes(status) ||
              r.lifecycle?.length
            )
              add(e.message);
          }
        }
        const bindings = receipt.bindings.filter(
          (b) => b.case_id === r.case_id && b.target_id === r.target_id,
        );
        if (
          bindings.length !== 1 ||
          ["asset", "test_id", "route"].some(
            (k) => link[k] !== bindings[0]?.[k],
          ) ||
          receipt.run_id !== run.run_id
        )
          add("native mapping differs from the execution receipt");
        if (status === "passed")
          for (const a of r.assertions)
            for (const o of a.observations) {
              const item = evidence[o.evidence_id],
                p = item ? safePath(base, item.path) : null;
              if (
                !existsFile(p) ||
                loadJson(p).format !== "wewo-qa-native-observation/1"
              )
                add("native passed case requires runner-produced observations");
            }
      }
    }
    const verdicts = [];
    for (const id of duplicates(r.evidence.map((e) => e.id)))
      add("duplicate evidence id " + id);
    for (const a of r.assertions) {
      const oracle = planned[a.assertion_id];
      if (!oracle) continue;
      const aa = (s) => add(a.assertion_id + ": " + s);
      if (a.expected !== oracle.expected)
        aa("expected value differs from planned oracle");
      for (const id of a.evidence_refs)
        if (!evidence[id]) aa("unknown evidence " + id);
      if (a.status === "not-evaluated") {
        if (!a.reason) aa("unevaluated assertion requires reason");
      } else {
        // Empty/whitespace UI values are real observations too. The linked
        // original value and comparison below establish presence and equality.
        const types = a.evidence_refs
          .filter((id) => evidence[id])
          .map((id) => evidence[id].type);
        if (
          !a.evidence_refs.length ||
          difference(oracle.required_evidence, types).length
        )
          aa("assertion is missing linked required evidence");
        try {
          const vs = evaluateObservations(a, oracle, evidence, run, r, base);
          if (
            a.status !== (vs.length && vs.every(Boolean) ? "passed" : "failed")
          )
            aa(
              "declared status disagrees with preserved UI observation comparison",
            );
          verdicts.push(vs);
        } catch (e) {
          aa(e.message);
        }
      }
    }
    if (
      ["passed", "failed", "flaky"].includes(status) &&
      verdicts.length === Object.keys(planned).length
    ) {
      const passed = Array.from({ length: r.attempts }, (_, i) =>
        verdicts.every((v) => v[i]),
      );
      if (
        passed.length &&
        passed.some(Boolean) &&
        !passed.every(Boolean) &&
        status !== "flaky"
      )
        add("mixed outcomes across attempts require flaky status");
      if (
        status === "flaky" &&
        (!passed.some(Boolean) || passed.every(Boolean))
      )
        add("flaky requires preserved passing and failing attempt outcomes");
    }
    if (status === "blocked" && r.assertions.some((a) => a.status === "failed"))
      add("observed product mismatch cannot be hidden as blocked");
    if (status === "passed") {
      if (r.attempts < 1) add("passed result requires at least one attempt");
      if (
        !r.assertions.length ||
        !r.assertions.every((a) => a.status === "passed")
      )
        add("passed result requires only passing assertions");
      if (!r.evidence.length) add("passed result requires evidence");
      const missing = difference(
        auto.required_evidence,
        r.evidence.map((e) => e.type),
      );
      if (missing.length)
        add("missing required evidence type(s) " + missing.join(", "));
    } else if (status === "failed") {
      if (r.attempts < 1 || !r.failure_reason)
        add("failed result requires an attempt and failure_reason");
      if (!r.assertions.some((a) => a.status === "failed"))
        add("failed result requires a failing assertion");
      if (!r.evidence.length) add("failed result requires evidence");
    } else if (status === "blocked" && !r.blocker)
      add("blocked result requires blocker");
    else if (
      status === "flaky" &&
      (r.attempts < 2 || !r.failure_reason || !r.evidence.length)
    )
      add("flaky result requires two attempts, failure_reason, and evidence");
    else if (status === "not-run" && (r.attempts !== 0 || !r.blocker))
      add("not-run result requires zero attempts and blocker");
    if (base)
      for (const e of r.evidence) {
        const p = safePath(base, e.path);
        if (!p) add("evidence path escapes run directory: " + e.path);
        else if (!existsFile(p)) add("evidence file does not exist: " + e.path);
        else if (fileHash(p) !== e.sha256)
          add("evidence hash mismatch: " + e.path);
      }
  }
  fail(errors);
}
export async function validateResultsFile(p, manifestPath) {
  const manifest = await validateManifestFile(manifestPath),
    results = loadJson(p);
  fail(
    schemaErrors(
      results,
      path.join(EXEC_SCHEMA, "execution-results.schema.json"),
    ),
  );
  if (
    path.resolve(path.dirname(p), results.run.manifest_path) !==
    path.resolve(manifestPath)
  )
    throw new ValidationFailure([
      "run.manifest_path does not resolve to the supplied manifest",
    ]);
  const profilePath = safePath(
    path.dirname(p),
    results.run.execution_profile_path ?? "",
  );
  if (!existsFile(profilePath))
    throw new ValidationFailure([
      "execution profile does not exist or escapes the run directory",
    ]);
  if (results.run.execution_profile_sha256 !== fileHash(profilePath))
    throw new ValidationFailure([
      "run.execution_profile_sha256 does not match execution-profile.json",
    ]);
  const { profile } = await validateProfileFile(profilePath, manifestPath);
  await validateResults(
    results,
    manifest,
    manifestPath,
    path.dirname(p),
    profile,
  );
  return { results, manifest };
}
