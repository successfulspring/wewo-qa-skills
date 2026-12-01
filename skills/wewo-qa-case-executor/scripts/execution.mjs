import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ValidationFailure,
  fail,
  clone,
  loadJson,
  schemaErrors,
  DESIGN_SCHEMA,
  EXEC_SCHEMA,
  byId,
  duplicates,
  unique,
  difference,
  sameSet,
  equal,
  sha256,
  fileHash,
  workbookPath,
  now,
} from "../../../tooling/runtime/core.mjs";
import { extractSource } from "../../wewo-qa-case-designer/scripts/sources.mjs";
import { validateCaseWorkbooks } from "../../wewo-qa-case-designer/scripts/workbooks.mjs";
import { validateProfile } from "../../../tooling/runtime/validation.mjs";

export const INPUT_VERSION = "execution-cases/1";
export const isExternal = (m) => m?.schema_version === INPUT_VERSION;
export function inputSchema() {
  const shared = loadJson(DESIGN_SCHEMA),
    names = [
      "generated_at",
      "project",
      "sources",
      "decisions",
      "runtime_requirements",
      "cases",
      "review",
    ];
  const schema = {
    $schema: shared.$schema,
    type: "object",
    additionalProperties: false,
    required: ["schema_version", ...names, "intake"],
    properties: Object.fromEntries(
      names.map((n) => [n, clone(shared.properties[n])]),
    ),
    $defs: clone(shared.$defs),
  };
  Object.assign(schema.properties, {
    schema_version: { const: INPUT_VERSION },
    intake: { $ref: "#/$defs/case_intake" },
  });
  schema.$defs.case_intake = loadJson(
    path.join(EXEC_SCHEMA, "execution-profile.schema.json"),
  ).$defs.case_intake;
  for (const n of ["test_case", "assertion"])
    schema.$defs[n].properties.test_point_refs = { type: "array", maxItems: 0 };
  return schema;
}
export function validateInputStructure(m) {
  fail(schemaErrors(m, inputSchema()));
  const errors = [],
    cases = byId(m.cases),
    sources = byId(m.sources),
    decisions = m.decisions.map((d) => d.id),
    refs = Object.fromEntries(
      m.sources.flatMap((s) =>
        s.excerpts.map((x) => [s.id + "#" + x.anchor, x.content]),
      ),
    ),
    items = m.intake.items,
    books = m.intake.workbooks;
  for (const [label, values] of [
    ["intake", items.map((i) => i.id)],
    ["workbook", books.map((w) => w.source_id)],
  ])
    for (const id of duplicates(values))
      errors.push("duplicate " + label + " id: " + id);
  if (
    !sameSet(
      books.map((w) => w.source_id),
      Object.keys(sources),
    )
  )
    errors.push("every external source must identify its original workbook");
  for (const s of m.sources) {
    if (s.scope !== "included" || s.read_status !== "read")
      errors.push(
        s.id +
          ": intake requires complete reading; classify exclusions at item level",
      );
    for (const id of duplicates(s.excerpts.map((x) => x.anchor)))
      errors.push(s.id + ": duplicate anchor " + id);
  }
  const covered = [],
    mapped = [],
    targets = m.project.targets.filter((t) => t.in_scope).map((t) => t.id),
    excluded = items
      .filter((i) => i.disposition === "excluded")
      .flatMap((i) => i.source_refs);
  for (const i of items) {
    covered.push(...i.source_refs);
    if (difference(i.source_refs, Object.keys(refs)).length)
      errors.push(i.id + ": unknown original source anchor");
    const suites = i.suite_membership ?? [];
    if (
      suites.length &&
      (!suites.includes("full") ||
        (suites.includes("smoke") && !suites.includes("regression")))
    )
      errors.push(i.id + ": intake suites require smoke <= regression <= full");
    if (difference(i.target_ids ?? [], targets).length)
      errors.push(i.id + ": unknown intake target");
    if (i.disposition === "ready") {
      mapped.push(i.case_id);
      const c = cases[i.case_id];
      if (!c) errors.push(i.id + ": ready intake item has no executable case");
      else if (
        !sameSet(difference(c.source_refs, decisions), i.source_refs) ||
        !sameSet(c.suite_membership, suites) ||
        !sameSet(c.applicable_targets, i.target_ids ?? [])
      )
        errors.push(
          i.id +
            ": intake mapping differs from executable case sources/suites/targets",
        );
      if (i.source_refs.some((r) => excluded.includes(r)))
        errors.push(
          i.id +
            ": excluded source cannot enter an executable case; split mixed clauses with precise source evidence",
        );
    }
  }
  if (!sameSet(covered, Object.keys(refs)))
    errors.push(
      "intake must account for every original workbook segment, including headers, hidden sheets and notes",
    );
  if (!sameSet(mapped, Object.keys(cases)) || duplicates(mapped).length)
    errors.push("intake must map every executable case exactly once");
  for (const c of m.cases)
    if (c.assertions.some((a) => !sameSet(a.target_ids, c.applicable_targets)))
      errors.push(
        c.id +
          ": every target needs every planned outcome; separate genuinely different target scenarios",
      );
  for (const d of m.decisions) {
    if (d.status !== "confirmed")
      errors.push(
        d.id + ": unconfirmed business decision cannot enter execution",
      );
    if (difference(d.source_refs ?? [], Object.keys(refs)).length)
      errors.push(
        d.id + ": clarification must reference original workbook anchors",
      );
  }
  fail(errors);
}
export const sourceWorkbookPaths = (m, p) =>
  m.intake.workbooks.map((w) => path.resolve(path.dirname(p), w.path));
export async function validateInputFiles(m, p) {
  const errors = [],
    sources = byId(m.sources),
    paths = sourceWorkbookPaths(m, p);
  for (const [index, record] of m.intake.workbooks.entries()) {
    const book = paths[index];
    if (![".xlsx", ".xlsm"].includes(path.extname(book).toLowerCase())) {
      errors.push(
        book +
          ": provide a readable OOXML workbook/export; never execute macros",
      );
      continue;
    }
    if (!fs.existsSync(book) || fileHash(book) !== record.sha256) {
      errors.push(
        book +
          ": original workbook changed or unavailable; reconcile a new baseline/run",
      );
      continue;
    }
    const s = sources[record.source_id];
    if (s.sha256 !== record.sha256)
      errors.push(s.id + ": source hash differs from original workbook");
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wewo-qa-intake-"));
    try {
      const extracted = await extractSource(
        book,
        s.id,
        path.join(temp, "source.json"),
        { excelCells: true },
      );
      const actual = Object.fromEntries(
        extracted.segments.map((x) => [x.anchor, x.content]),
      );
      if (
        actual["sheet:_baseline/cell:A1"] === "format" &&
        Object.entries(actual).some(
          ([k, v]) =>
            k.startsWith("sheet:_baseline/cell:A") && v === "manifest_sha256",
        )
      )
        errors.push(
          s.id +
            ": generated Designer workbook must use its original baseline/edit review, not external intake",
        );
      if (
        !equal(
          actual,
          Object.fromEntries(s.excerpts.map((x) => [x.anchor, x.content])),
        )
      )
        errors.push(
          s.id +
            ": literal workbook content/inventory differs from intake; reread before execution",
        );
    } catch (e) {
      errors.push(book + ": cannot inspect workbook: " + e.message);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  fail(errors);
}
export async function caseInputDigest(m, p, suite) {
  if (!isExternal(m)) return fileHash(workbookPath(p, suite));
  await validateInputFiles(m, p);
  return sha256(
    JSON.stringify(
      m.intake.workbooks
        .map((w) => [w.source_id, w.sha256])
        .sort((a, b) => a[0].localeCompare(b[0])),
    ),
  );
}
export async function validateCaseInputs(m, p) {
  if (isExternal(m)) await validateInputFiles(m, p);
  else await validateCaseWorkbooks(p);
}
export const blockedInputItems = (m, suite, targets) =>
  (m.intake?.items ?? []).filter(
    (i) =>
      i.disposition === "blocked" &&
      (!i.suite_membership?.length || i.suite_membership.includes(suite)) &&
      (!i.target_ids?.length || i.target_ids.some((t) => targets.includes(t))),
  );
export function selectedPairs(m, suite, targets) {
  return m.cases
    .filter((c) => c.suite_membership.includes(suite))
    .flatMap((c) =>
      c.applicable_targets
        .filter((t) => targets.includes(t))
        .map((t) => [c, t, c.automation.find((a) => a.target_id === t)]),
    );
}
export const AREAS = [
  "interaction",
  "observation",
  "data",
  "cleanup",
  "tooling",
];
export const draftReadiness = (m, s, t) =>
  selectedPairs(m, s, t).map(([c, target, a]) => ({
    case_id: c.id,
    target_id: target,
    status: a.feasibility === "manual" ? "manual" : "pending",
    route: a.candidate_route,
    runtime_requirement_refs: [],
    checks: AREAS.map((area) => ({ area, status: "pending", detail: "" })),
    reason: a.reason ?? "",
  }));
export const runtimeIds = (c, t) =>
  unique([
    ...c.runtime_requirement_refs,
    ...c.automation.find((a) => a.target_id === t).runtime_requirement_refs,
  ]);
export const expectedRuntimeIds = (m, s, t) =>
  unique(
    selectedPairs(m, s, t)
      .filter(([, , a]) => a.feasibility !== "manual")
      .flatMap(([c, target]) => runtimeIds(c, target)),
  );
export const pairRequirements = (p, c, t) =>
  unique([
    ...runtimeIds(c, t),
    ...(p.case_readiness ?? [])
      .filter((r) => r.case_id === c.id && r.target_id === t)
      .flatMap((r) => r.runtime_requirement_refs),
  ]);
export function validateReadiness(p, m) {
  if (p.schema_version === "1.1") return [];
  const errors = [],
    envs = Object.fromEntries(p.environments.map((e) => [e.target_id, e]));
  if (
    p.environments.length !== Object.keys(envs).length ||
    !sameSet(Object.keys(envs), p.targets)
  )
    errors.push(
      "environments must identify every selected target exactly once",
    );
  for (const e of p.environments)
    if (
      e.verified &&
      ["name", "entry", "build", "evidence"].some((k) => !e[k].trim())
    )
      errors.push(
        e.target_id +
          ": verified environment requires entry, build and actual verification evidence",
      );
  const needs = [...m.runtime_requirements, ...p.discovered_requirements],
    needById = byId(needs);
  if (needs.length !== Object.keys(needById).length)
    errors.push(
      "discovered requirement IDs must be distinct from manifest and other discovered requirements",
    );
  const pairs = Object.fromEntries(
      selectedPairs(m, p.suite, p.targets).map(([c, t, a]) => [
        c.id + "/" + t,
        [c, a],
      ]),
    ),
    records = Object.fromEntries(
      p.case_readiness.map((r) => [r.case_id + "/" + r.target_id, r]),
    );
  if (
    p.case_readiness.length !== Object.keys(records).length ||
    !sameSet(Object.keys(pairs), Object.keys(records))
  )
    errors.push(
      "case_readiness must account for every selected case-target exactly once",
    );
  const resolved = p.bindings
      .filter((b) => b.status === "resolved")
      .map((b) => b.requirement_id),
    referenced = [];
  for (const [label, r] of Object.entries(records)) {
    if (!pairs[label]) continue;
    const [c, a] = pairs[label];
    if (r.route !== a.candidate_route)
      errors.push(
        label + ": readiness route differs from reviewed evidence surface",
      );
    if ((r.status === "manual") !== (a.feasibility === "manual"))
      errors.push(
        label +
          ": readiness cannot silently change the design automation assessment",
      );
    const checks = Object.fromEntries(r.checks.map((c) => [c.area, c]));
    if (
      r.checks.length !== Object.keys(checks).length ||
      !sameSet(Object.keys(checks), AREAS)
    )
      errors.push(
        label + ": readiness needs all five distinct capability checks",
      );
    for (const check of r.checks)
      if (check.status !== "pending" && !check.detail.trim())
        errors.push(label + ": checked capability requires substantive detail");
    if (["blocked", "manual"].includes(r.status) && !r.reason.trim())
      errors.push(label + ": blocked/manual readiness requires a reason");
    for (const id of r.runtime_requirement_refs) {
      referenced.push(id);
      const n = needById[id];
      if (
        !n ||
        (n.scope === "target" && !(n.target_ids ?? []).includes(r.target_id))
      )
        errors.push(
          label +
            ": unknown or inapplicable discovered runtime requirement " +
            id,
        );
    }
    if (r.status === "ready") {
      if (!envs[r.target_id]?.verified)
        errors.push(
          label + ": ready case requires a verified target environment",
        );
      if (
        r.checks.some((c) => !["verified", "not-applicable"].includes(c.status))
      )
        errors.push(
          label + ": ready case contains unfinished capability checks",
        );
      if (
        ["interaction", "observation", "tooling"].some(
          (area) => checks[area]?.status !== "verified",
        )
      )
        errors.push(
          label + ": interaction, observation and tooling must be verified",
        );
      if (difference(pairRequirements(p, c, r.target_id), resolved).length)
        errors.push(
          label + ": ready case has unresolved execution prerequisites",
        );
    }
  }
  if (
    difference(
      p.discovered_requirements.map((n) => n.id),
      referenced,
    ).length
  )
    errors.push("discovered requirements must identify their affected cases");
  return errors;
}
export function requireReady(p, caseId, targetId) {
  if (p?.schema_version !== "1.2")
    throw new ValidationFailure([
      "new execution requires fresh profile 1.2 discovery; legacy profiles are historical only",
    ]);
  const r = p.case_readiness.find(
    (r) => r.case_id === caseId && r.target_id === targetId,
  );
  if (r?.status !== "ready")
    throw new ValidationFailure([
      caseId +
        "/" +
        targetId +
        ": execution readiness is " +
        (r?.status ?? "missing") +
        "; " +
        (r?.reason ?? ""),
    ]);
  return r;
}
export async function buildProfile(
  m,
  manifestPath,
  outputPath,
  suite,
  targets,
) {
  const p = {
    schema_version: "1.2",
    manifest_path: path
      .relative(path.dirname(outputPath), manifestPath)
      .replaceAll("\\", "/"),
    manifest_sha256: fileHash(manifestPath),
    case_workbook_sha256: await caseInputDigest(m, manifestPath, suite),
    suite,
    targets,
    collected_at: now(),
    bindings: expectedRuntimeIds(m, suite, targets)
      .sort()
      .map((requirement_id) => ({ requirement_id, status: "missing" })),
    discovered_requirements: [],
    environments: targets.map((target_id) => ({
      target_id,
      name: "",
      kind: "test",
      entry: "",
      build: "",
      verified: false,
      evidence: "",
    })),
    case_readiness: draftReadiness(m, suite, targets),
  };
  await validateProfile(p, m, manifestPath);
  return p;
}
