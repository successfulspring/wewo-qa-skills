import { ROUTE_PREFIX } from "../../../tooling/runtime/xmind.mjs";
import fs from "node:fs";
import {
  assessment,
  selectedPairs,
  runtimeIds,
} from "../../../tooling/runtime/assessment.mjs";
import { approved, verifyApproval } from "./assignment.mjs";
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
  uuid,
  writeJson,
  publishBatch,
  timestamp,
  SUITES,
} from "../../../tooling/runtime/core.mjs";
import { extractSource } from "../../wewo-qa-case-designer/scripts/sources.mjs";
import { validateCaseWorkbooks } from "../../wewo-qa-case-designer/scripts/workbooks.mjs";
import {
  validateProfile,
  validateProfileFile,
  validateResults,
} from "../../../tooling/runtime/validation.mjs";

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
    schema.$defs[n].properties.test_point_refs = {
      type: "array",
      maxItems: 0,
    };
  // External input retains its reviewed execution contract.
  schema.$defs.test_case.properties.automation.minItems = 1;
  schema.$defs.assertion.properties.required_evidence.minItems = 1;
  schema.$defs.assertion.allOf[0].else.required = ["expected", "check"];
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
  const referenceIds = new Set(
    books.filter((b) => b.role === "reference").map((b) => b.source_id),
  );
  const primary = (ref) => !referenceIds.has(ref.split("#")[0]);
  const isMind = (ref) =>
    primary(ref) && sources[ref.split("#")[0]]?.type === "xmind";
  if (!books.some((b) => !referenceIds.has(b.source_id)))
    errors.push("reference documents cannot define test scope");
  const covered = [],
    mapped = [],
    targets = m.project.targets.filter((t) => t.in_scope).map((t) => t.id),
    excluded = items
      .filter((i) => i.disposition === "excluded")
      .flatMap((i) => i.source_refs);
  for (const i of items) {
    covered.push(...i.source_refs.filter(primary));
    if (i.disposition !== "context" && !i.source_refs.some(primary))
      errors.push(i.id + ": a PRD cannot add test scope");
    if (i.points && i.disposition !== "ready")
      errors.push(i.id + ": only ready mappings have assertion links");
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
      if (i.source_refs.some(isMind) && !i.points)
        errors.push(i.id + ": map XMind points to their assertions");
      if (c && i.points) {
        if (
          !sameSet(
            i.points.flatMap((p) => p.assertion_ids),
            c.assertions.map((a) => a.id),
          )
        )
          errors.push(
            i.id + ": point links must cover exactly the planned assertions",
          );
        for (const p of i.points)
          if (!i.source_refs.includes(p.source_ref) || !primary(p.source_ref))
            errors.push(
              i.id + ": point must reference its original case source",
            );
      }
      if (i.source_refs.some((r) => primary(r) && excluded.includes(r)))
        errors.push(
          i.id +
            ": excluded source cannot enter an executable case; split mixed clauses with precise source evidence",
        );
    }
  }
  const points = items.flatMap((i) => i.points ?? []);
  if (duplicates(points.map((p) => p.id)).length)
    errors.push("duplicate original point ID");
  const blockedRefs = items
    .filter((i) => i.disposition === "blocked")
    .flatMap((i) => i.source_refs.filter(primary));
  if (points.some((p) => blockedRefs.includes(p.source_ref)))
    errors.push("unresolved source point cannot be executable");
  if (!sameSet(covered, Object.keys(refs).filter(primary)))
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
    const reference = record.role === "reference",
      ext = path.extname(book).toLowerCase();
    if (!reference && ![".xlsx", ".xlsm", ".xmind"].includes(ext)) {
      errors.push(
        book +
          ": provide an XMind or readable OOXML workbook/export; never execute macros",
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
    if (!reference && (ext === ".xmind") !== (s.type === "xmind"))
      errors.push(s.id + ": original XMind type mismatch");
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
      if (reference) {
        if (
          !s.excerpts.length ||
          s.excerpts.some((x) => actual[x.anchor] !== x.content)
        )
          errors.push(s.id + ": PRD excerpts differ from original source");
        continue;
      }
      if (
        (ext === ".xmind") !==
        extracted.segments.some((x) => x.kind === "topic")
      )
        errors.push(s.id + ": file content and XMind extension do not match");
      if (ext === ".xmind") {
        const topics = extracted.segments
          .filter((x) => x.kind === "topic")
          .map((x) => s.id + "#" + x.anchor);
        if (topics.some((ref) => ref.includes("/topic:" + ROUTE_PREFIX)))
          errors.push(
            s.id +
              ": generated routing map must use its original baseline or human source",
          );
        if (!topics.length) errors.push(s.id + ": missing XMind topics");
        const links = new Set(
          m.intake.items.flatMap((i) =>
            (i.points ?? []).map((p) => p.source_ref),
          ),
        );
        const accounted = new Set(
          m.intake.items
            .filter((i) => i.disposition !== "ready")
            .flatMap((i) => i.source_refs),
        );
        const branches = new Set();
        for (const ref of topics) {
          const up = ref.slice(0, ref.lastIndexOf("/topic:"));
          const match = up.match(/^(.+\/topic:[^/]+)/u);
          if (match) branches.add(match[1]);
        }
        for (const ref of topics)
          if (!branches.has(ref) && !links.has(ref) && !accounted.has(ref))
            errors.push(
              ref +
                ": leaf needs a point mapping or an explicit intake disposition",
            );
        for (const i of m.intake.items)
          for (const p of i.points ?? [])
            if (
              p.source_ref.startsWith(s.id + "#") &&
              !topics.includes(p.source_ref)
            )
              errors.push(
                p.id + ": XMind point must use an original topic anchor",
              );
      }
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
export {
  blockedInputItems,
  selectedPairs,
  runtimeIds,
} from "../../../tooling/runtime/assessment.mjs";
export function preparationErrors(c, target) {
  const label = c.id + "/" + target,
    errors = [];
  if (assessment(c, target).feasibility === "unprepared")
    errors.push(
      label +
        ": execution preparation requires an authored automation assessment",
    );
  for (const a of c.assertions.filter((x) => x.target_ids.includes(target)))
    if (!a.check || !a.required_evidence.length)
      errors.push(
        label +
          "/" +
          a.id +
          ": execution preparation requires a comparator and evidence; deferred assertions must retain their acceptance contract",
      );
  return errors;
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
export function deferredRequirements(p, c, t) {
  const ids = new Set(
    (
      p.case_readiness.find((r) => r.case_id === c.id && r.target_id === t)
        ?.deferred_assertions ?? []
    ).map((a) => a.assertion_id),
  );
  const common = [
    ...c.runtime_requirement_refs,
    ...assessment(c, t).runtime_requirement_refs,
    ...c.assertions
      .filter((a) => a.target_ids.includes(t) && !ids.has(a.id))
      .flatMap((a) => a.runtime_requirement_refs ?? []),
  ];
  return difference(
    c.assertions
      .filter((a) => ids.has(a.id))
      .flatMap((a) => a.runtime_requirement_refs ?? []),
    common,
  );
}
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
  if (p.schema_version === "1.1")
    return ["3.1", "3.2"].includes(m.schema_version)
      ? [
          "design " +
            m.schema_version +
            " requires execution profile 1.2 preparation",
        ]
      : [];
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
    if (["ready", "partial"].includes(r.status)) {
      errors.push(...preparationErrors(c, r.target_id));
    }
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
    const deferred = r.deferred_assertions ?? [];
    if (r.status !== "partial" && deferred.length)
      errors.push(label + ": deferred assertions require partial readiness");
    if (r.status === "partial") {
      const planned = c.assertions.filter((a) =>
        a.target_ids.includes(r.target_id),
      );
      if (
        !r.reason.trim() ||
        !deferred.length ||
        deferred.length >= planned.length ||
        new Set(deferred.map((a) => a.assertion_id)).size !== deferred.length ||
        deferred.some((a) => !planned.some((p) => p.id === a.assertion_id))
      )
        errors.push(
          label +
            ": partial readiness needs distinct deferred checks and at least one independently executable check",
        );
    }
    if (["ready", "partial"].includes(r.status)) {
      if (!envs[r.target_id]?.verified)
        errors.push(
          label + ": ready case requires a verified target environment",
        );
      if (
        r.checks.some(
          (c) =>
            !["verified", "not-applicable"].includes(c.status) &&
            !(
              r.status === "partial" &&
              c.area === "observation" &&
              c.status === "blocked"
            ),
        )
      )
        errors.push(
          label + ": ready case contains unfinished capability checks",
        );
      if (
        (r.status === "partial"
          ? ["interaction", "tooling"]
          : ["interaction", "observation", "tooling"]
        ).some((area) => checks[area]?.status !== "verified")
      )
        errors.push(
          label + ": interaction, observation and tooling must be verified",
        );
      if (
        difference(pairRequirements(p, c, r.target_id), [
          ...resolved,
          ...(r.status === "partial"
            ? deferredRequirements(p, c, r.target_id)
            : []),
        ]).length
      )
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
export function requireReady(
  p,
  caseId,
  targetId,
  { allowPartial = false } = {},
) {
  if (p?.schema_version !== "1.2")
    throw new ValidationFailure([
      "new execution requires fresh profile 1.2 discovery; legacy profiles are historical only",
    ]);
  const r = p.case_readiness.find(
    (r) => r.case_id === caseId && r.target_id === targetId,
  );
  if (r?.status !== "ready" && !(allowPartial && r?.status === "partial"))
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

// Direct control stays with the host. These helpers own the repetitive record mechanics.
export function verifyFrozenInputs(run, m, manifestPath) {
  if (run.manifest_sha256 !== fileHash(manifestPath))
    throw new ValidationFailure(["case baseline changed during execution"]);
  const inputs = isExternal(m)
    ? sourceWorkbookPaths(m, manifestPath)
    : SUITES.map((s) => workbookPath(manifestPath, s));
  const entries = run.input_files ?? [];
  if (
    !sameSet(
      entries.map((e) => path.resolve(e.path)),
      inputs.map((p) => path.resolve(p)),
    ) ||
    entries.length !== inputs.length
  )
    throw new ValidationFailure([
      "record needs the complete frozen input fingerprint from start-direct-execution",
    ]);
  for (const e of entries)
    if (fileHash(e.path) !== e.sha256)
      throw new ValidationFailure([
        "case workbook changed during execution: " + e.path,
      ]);
}
export async function startDirect(manifestPath, profilePath) {
  const { profile: p, manifest: m } = await validateProfileFile(
    profilePath,
    manifestPath,
  );
  await verifyApproval(m, manifestPath, p, profilePath);
  const base = path.dirname(profilePath),
    id = "direct-" + uuid(),
    time = now();
  const { directInvocations } = await import("./reports.mjs");
  directInvocations(base);
  const data = {
    schema_version: "1.4",
    run: {
      run_id: path.basename(base),
      invocation_id: id,
      execution_mode: "direct",
      execution_status: "running",
      manifest_path: p.manifest_path,
      manifest_sha256: fileHash(manifestPath),
      execution_profile_path: path.basename(profilePath),
      execution_profile_sha256: fileHash(profilePath),
      case_workbook_sha256: p.case_workbook_sha256,
      suite: p.suite,
      targets: p.targets,
      environments: clone(p.environments),
      environment: Object.fromEntries(
        ["name", "kind", "build"].map((k) => [k, p.environments[0][k]]),
      ),
      started_at: time,
      finished_at: time,
      input_files: (isExternal(m)
        ? sourceWorkbookPaths(m, manifestPath)
        : SUITES.map((s) => workbookPath(manifestPath, s))
      ).map((p) => ({ path: path.resolve(p), sha256: fileHash(p) })),
    },
    results: selectedPairs(m, p.suite, p.targets).map(([c, t, a]) => ({
      case_id: c.id,
      target_id: t,
      status: !approved(p, c.id, t)
        ? "not-run"
        : p.case_readiness.find((r) => r.case_id === c.id && r.target_id === t)
              ?.status === "blocked"
          ? "blocked"
          : "not-run",
      attempts: 0,
      tool: "",
      observed: "",
      assertions: [],
      evidence: [],
      blocker:
        a.feasibility === "manual"
          ? "manual-only: " + a.reason
          : !approved(p, c.id, t)
            ? m.project.output_language === "en"
              ? "Outside confirmed Skills scope"
              : "未纳入本次确认的 Skills 执行范围"
            : p.case_readiness.find(
                (r) => r.case_id === c.id && r.target_id === t,
              )?.reason ||
              "本批尚未开始；已核验条件可继续复用，变化时重新核实。",
    })),
  };
  const out = path.join(base, "execution-results." + id + ".json");
  await validateResults(data, m, manifestPath, base, p);
  writeJson(out, data);
  return out;
}
export async function recordDirect(
  resultPath,
  manifestPath,
  events,
  { baseSha256 } = {},
) {
  const original = loadJson(resultPath),
    digest = fileHash(resultPath),
    base = path.dirname(resultPath);
  if (baseSha256 && digest !== baseSha256)
    throw new ValidationFailure(["stale direct record; reread progress"]);
  if (original.run.execution_status !== "running")
    throw new ValidationFailure([
      "finalized invocation is immutable; start a linked attempt",
    ]);
  const p = loadJson(path.join(base, "execution-profile.json")),
    m = loadJson(manifestPath);
  verifyFrozenInputs(original.run, m, manifestPath);
  if (
    original.run.execution_profile_sha256 !==
    fileHash(path.join(base, "execution-profile.json"))
  )
    throw new ValidationFailure(["execution profile changed during execution"]);
  const d = clone(original),
    files = new Map();
  for (const e of Array.isArray(events) ? events : [events]) {
    const r = d.results.find(
        (r) => r.case_id === e.case_id && r.target_id === e.target_id,
      ),
      c = m.cases.find((c) => c.id === e.case_id);
    if (!r || !c)
      throw new ValidationFailure(["event is outside selected case/target"]);
    if (e.kind === "begin") {
      if (!approved(p, c.id, r.target_id))
        throw new ValidationFailure([
          "case/target outside tester confirmation",
        ]);
      if (
        fileHash(path.resolve(base, p.approval.plan_path)) !==
        p.approval.plan_sha256
      )
        throw new ValidationFailure(["confirmed plan changed"]);
      if (r.attempts)
        throw new ValidationFailure([
          "case already started; append observations or start a separate retry",
        ]);
      requireReady(p, c.id, r.target_id, { allowPartial: true });
      if (c.safety.requires_confirmation && !e.authorization_ref?.trim())
        throw new ValidationFailure([
          "begin needs the existing explicit authorization reference",
        ]);
      if (!e.tool?.trim())
        throw new ValidationFailure(["begin needs the actual host tool"]);
      Object.assign(r, {
        status: "blocked",
        blocker: "执行中；检查尚未完成。",
        attempts: 1,
        started_at: now(),
        tool: e.tool,
        lifecycle: [],
        direct_execution: {
          route: c.automation.find((a) => a.target_id === r.target_id)
            .candidate_route,
          tools: [e.tool],
          steps: [],
          ...(e.authorization_ref
            ? { authorization_ref: e.authorization_ref }
            : {}),
          ...(e.rerun ? { rerun: e.rerun } : {}),
        },
        assertions: c.assertions
          .filter((a) => a.target_ids.includes(r.target_id))
          .map((a) => ({
            assertion_id: a.id,
            description: a.description,
            expected: a.expected,
            actual: "",
            status: "not-evaluated",
            reason: "尚未检查",
            evidence_refs: [],
            observations: [],
          })),
      });
      continue;
    }
    if (!r.attempts)
      throw new ValidationFailure(["record begin before business actions"]);
    if (e.kind === "note") {
      r.observed = e.observed ?? r.observed;
      if (e.blocker) r.blocker = e.blocker;
      continue;
    }
    const id = "EV-" + uuid();
    if (e.kind === "attachment") {
      const types = [
        "screenshot",
        "accessibility-snapshot",
        "video",
        "console",
        "network",
        "log",
        "system-state",
        "other",
      ];
      if (!types.includes(e.type))
        throw new ValidationFailure([
          "attachment needs an evidence type; use observe for tool-output",
        ]);
      const bytes = fs.readFileSync(path.resolve(e.path)),
        relative = "evidence/" + id + path.extname(e.path).toLowerCase();
      files.set(path.join(base, relative), bytes);
      r.evidence.push({
        id,
        type: e.type,
        path: relative,
        description: e.description || e.type,
        sha256: sha256(bytes),
      });
      for (const aid of e.assertion_ids ?? []) {
        const a = r.assertions.find((a) => a.assertion_id === aid);
        if (!a) throw new ValidationFailure(["unknown attachment assertion"]);
        a.evidence_refs.push(id);
      }
      continue;
    }
    if (e.kind !== "observe")
      throw new ValidationFailure(["unknown direct event kind"]);
    if (e.lifecycle) {
      const next = ["environment", "preparation", "cleanup"][
        r.lifecycle.length
      ];
      if (e.lifecycle.phase !== next)
        throw new ValidationFailure([
          "lifecycle must record environment, preparation, then cleanup exactly once",
        ]);
    }
    if (e.step || e.steps?.length || e.assertions?.length) {
      const [environment, preparation] = r.lifecycle;
      const target = p.environments.find((x) => x.target_id === r.target_id);
      if (
        !environment ||
        !preparation ||
        r.lifecycle.length !== 2 ||
        environment.status !== "passed" ||
        preparation.status !== "passed" ||
        ["entry", "build"].some((k) => environment[k] !== target[k])
      )
        throw new ValidationFailure([
          "record verified environment and preparation before business observations; cleanup must follow them",
        ]);
    }
    if (
      !e.tool?.trim() ||
      !e.subject?.trim() ||
      !e.location?.trim() ||
      !e.captured_at ||
      e.raw === undefined
    )
      throw new ValidationFailure([
        "observe needs tool, subject, location, captured_at and original raw output",
      ]);
    if (
      timestamp(e.captured_at) < timestamp(r.started_at) ||
      timestamp(e.captured_at) > Date.now()
    )
      throw new ValidationFailure(["observation outside actual attempt time"]);
    if (!r.direct_execution.tools.includes(e.tool))
      r.direct_execution.tools.push(e.tool);
    const record = {
      format: "wewo-qa-ui-observation/1",
      run_id: d.run.run_id,
      case_id: r.case_id,
      target_id: r.target_id,
      attempt: 1,
      tool: e.tool,
      subject: e.subject,
      location: e.location,
      captured_at: e.captured_at,
      raw: e.raw,
    };
    const bytes = JSON.stringify(record, null, 2) + "\n",
      relative = "evidence/" + id + ".json";
    files.set(path.join(base, relative), bytes);
    r.evidence.push({
      id,
      type: "tool-output",
      path: relative,
      description: e.description || e.subject,
      sha256: sha256(bytes),
    });
    for (const step of e.steps ?? (e.step ? [e.step] : [])) {
      if (!Number.isInteger(step) || step < 1 || step > c.steps.length)
        throw new ValidationFailure(["unknown reviewed action step"]);
      let s = r.direct_execution.steps.find((s) => s.step === step);
      if (!s) {
        s = { step, evidence_refs: [] };
        r.direct_execution.steps.push(s);
      }
      s.evidence_refs.push(id);
    }
    if (e.lifecycle)
      r.lifecycle.push({
        ...e.lifecycle,
        captured_at: e.captured_at,
        evidence_refs: [id],
      });
    for (const check of e.assertions ?? []) {
      const a = r.assertions.find((a) => a.assertion_id === check.id);
      if (!a) throw new ValidationFailure(["unknown observation assertion"]);
      const phase = check.phase ?? "after";
      if (a.observations.some((o) => o.phase === phase))
        throw new ValidationFailure([
          "observation already recorded; do not overwrite; use another attempt",
        ]);
      a.observations.push({
        attempt: 1,
        phase,
        evidence_id: id,
        pointer: check.pointer,
      });
      a.evidence_refs.push(id);
      if (check.judgment) a.judgments = [{ attempt: 1, ...check.judgment }];
    }
  }
  d.run.finished_at = now();
  // Validate structure before atomically publishing the record and immutable observations.
  fail(
    schemaErrors(d, path.join(EXEC_SCHEMA, "execution-results.schema.json")),
  );
  files.set(resultPath, JSON.stringify(d, null, 2) + "\n");
  await publishBatch(
    files,
    path.join(base, ".transactions"),
    {
      [resultPath]: digest,
    },
    { retainJournal: false },
  );
  return {
    path: resultPath,
    sha256: fileHash(resultPath),
    recorded_events: (Array.isArray(events) ? events : [events]).length,
  };
}
export async function finishDirect(
  resultPath,
  manifestPath,
  { interrupted = false, reason = "" } = {},
) {
  const d = loadJson(resultPath),
    base = path.dirname(resultPath),
    digest = fileHash(resultPath);
  if (d.run.execution_status !== "running")
    throw new ValidationFailure(["finalized invocation is immutable"]);
  const { profile: p, manifest: m } = await validateProfileFile(
    path.join(base, "execution-profile.json"),
    manifestPath,
  );
  if (
    d.run.execution_profile_sha256 !==
    fileHash(path.join(base, "execution-profile.json"))
  )
    throw new ValidationFailure(["execution profile changed during execution"]);
  d.run.execution_status = interrupted ? "interrupted" : "completed";
  d.run.finished_at = now();
  for (const r of d.results)
    if (r.attempts) {
      if (
        !interrupted ||
        r.lifecycle?.some(
          (e) =>
            e.phase === "cleanup" &&
            ["passed", "not-required"].includes(e.status),
        )
      ) {
        r.finished_at = d.run.finished_at;
        r.duration_ms = timestamp(r.finished_at) - timestamp(r.started_at);
      }
      const c = m.cases.find((c) => c.id === r.case_id);
      for (const a of r.assertions) {
        const planned = c.assertions.find((x) => x.id === a.assertion_id);
        const ready =
          a.observations.some((o) => o.phase === "after") &&
          (!["unchanged", "number-delta"].includes(planned.check.kind) ||
            a.observations.some((o) => o.phase === "before")) &&
          (planned.check.kind !== "evidence-review" || a.judgments?.length);
        if (ready) {
          a.status = "passed";
          delete a.reason;
        } else a.reason = reason || "尚缺本项的完整观察或评判，未计通过。";
      }
      if (reason) r.blocker = reason;
    }
  const { judge } = await import("./reports.mjs");
  const judged = judge(d, m, base);
  // Persist original verdicts without changing observations. Existing validators remain authoritative.
  await validateResults(judged, m, manifestPath, base, p);
  await publishBatch(
    new Map([[resultPath, JSON.stringify(judged, null, 2) + "\n"]]),
    path.join(base, ".transactions"),
    { [resultPath]: digest },
    { retainJournal: false },
  );
  return resultPath;
}
