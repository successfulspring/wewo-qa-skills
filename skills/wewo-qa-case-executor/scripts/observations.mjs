import path from "node:path";
import {
  ValidationFailure,
  canonical,
  decimal,
  decimalSum,
  sameSet,
  equal,
  safePath,
  existsFile,
  fileHash,
  loadJson,
  schemaErrors,
  EXEC_SCHEMA,
  timestamp,
  pyJson,
} from "../../../tooling/runtime/core.mjs";
import { validateNativeObservation } from "./native.mjs";

const error = (message) => {
  throw new ValidationFailure([message]);
};
export function checkErrors(check) {
  const kind = check.kind,
    errors = [];
  if (
    !["unchanged", "evidence-review"].includes(kind) &&
    !Object.hasOwn(check, "expected_value")
  )
    errors.push("comparison requires expected_value");
  if (
    ["unchanged", "evidence-review"].includes(kind) &&
    Object.hasOwn(check, "expected_value")
  )
    errors.push("comparison does not use expected_value");
  if (kind === "evidence-review" && !check.criteria?.trim())
    errors.push("evidence review requires objective criteria");
  if (Object.hasOwn(check, "expected_value")) {
    try {
      const e = check.expected_value;
      if (["number-equals", "number-delta"].includes(kind)) decimal(e);
      else if (kind === "contains" && (typeof e !== "string" || !e))
        errors.push("contains requires nonempty text expected_value");
      else if (kind === "unordered-equals" && !Array.isArray(e))
        errors.push("unordered comparison requires a list expected_value");
      pyJson(e);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return errors;
}
export function compare(check, after, before = null) {
  const expected = check.expected_value;
  switch (check.kind) {
    case "equals":
      return equal(after, expected);
    case "contains":
      if (typeof after !== "string") error("contains observation must be text");
      return after.includes(expected);
    case "number-equals":
      return decimal(after).eq(decimal(expected));
    case "number-delta":
      return decimalSum(after, decimal(before).negated().toString()).eq(
        decimal(expected),
      );
    case "unordered-equals":
      if (!Array.isArray(after)) error("unordered observation must be a list");
      return equal(after.map(canonical).sort(), expected.map(canonical).sort());
    case "unchanged":
      return equal(before, after);
    case "evidence-review":
      return null;
    default:
      error("unknown comparison");
  }
}
export function readToolObservation(item, run, result, base, attempt = 1) {
  if (!base || !item || item.type !== "tool-output")
    error("observation requires linked tool-output evidence");
  const p = safePath(base, item.path);
  if (!existsFile(p))
    error("observation file missing or outside run directory");
  if (fileHash(p) !== item.sha256) error("observation evidence hash mismatch");
  const record = loadJson(p),
    errors = schemaErrors(
      record,
      path.join(EXEC_SCHEMA, "ui-observation.schema.json"),
    );
  if (errors.length) error("invalid UI observation: " + errors.join("; "));
  const tools = result.direct_execution?.tools ?? [result.tool];
  if (
    !tools.includes(record.tool) ||
    Object.entries({
      run_id: run.run_id,
      case_id: result.case_id,
      target_id: result.target_id,
      attempt,
    }).some(([k, v]) => record[k] !== v)
  )
    error("UI observation belongs to a different run/case/target/attempt/tool");
  if (
    timestamp(record.captured_at) < timestamp(run.started_at) ||
    timestamp(record.captured_at) > timestamp(run.finished_at)
  )
    error("UI observation timestamp is outside this run");
  return record;
}
export function directExecutionIssues(result, c, run, base) {
  const direct = result.direct_execution;
  if (!direct) error("direct execution evidence missing");
  if (result.native_test || result.attempts !== 1)
    error(
      "direct execution needs one preserved attempt and no native test mapping",
    );
  const a = c.automation.find((a) => a.target_id === result.target_id);
  if (direct.route !== a.candidate_route)
    error("direct route differs from the reviewed evidence surface");
  if (c.safety.requires_confirmation && !direct.authorization_ref?.trim())
    error(
      "consequential test needs the existing explicit authorization reference",
    );
  const evidence = Object.fromEntries(result.evidence.map((e) => [e.id, e])),
    issues = [],
    life = result.lifecycle ?? [],
    phases = life.map((e) => e.phase);
  if (!equal(phases, ["environment", "preparation", "cleanup"]))
    issues.push(
      "missing, duplicate or unordered direct lifecycle observations",
    );
  let previous = timestamp(run.started_at);
  for (const event of life) {
    const time = timestamp(event.captured_at);
    if (time < previous || time > timestamp(run.finished_at))
      error("direct lifecycle is outside execution order/time");
    previous = time;
    if (!event.evidence_refs?.length)
      issues.push(
        "direct lifecycle lacks original tool evidence: " + event.phase,
      );
    for (const id of event.evidence_refs ?? []) {
      const record = readToolObservation(evidence[id], run, result, base);
      if (timestamp(record.captured_at) !== time)
        error("direct lifecycle timestamp differs from original evidence");
    }
  }
  const byPhase = Object.fromEntries(life.map((e) => [e.phase, e])),
    env = byPhase.environment ?? {},
    prep = byPhase.preparation ?? {},
    cleanup = byPhase.cleanup ?? {},
    target = run.environments?.find((e) => e.target_id === result.target_id);
  const prepared =
    equal(phases.slice(0, 2), ["environment", "preparation"]) &&
    [env, prep].every(
      (e) => e.status === "passed" && e.evidence_refs?.length,
    ) &&
    target &&
    ["entry", "build"].every((k) => env[k] === target[k]);
  if (!prepared) {
    issues.push(
      "direct business checks lack verified environment and preparation",
    );
    if (result.assertions.some((a) => a.status !== "not-evaluated"))
      error(issues.at(-1));
  }
  if (!["passed", "not-required"].includes(cleanup.status))
    issues.push("direct cleanup failed or was not verified");
  const indices = direct.steps.map((s) => s.step);
  if (
    !equal(
      indices,
      [...new Set(indices)].sort((a, b) => a - b),
    ) ||
    indices.some((i) => i < 1 || i > c.steps.length)
  )
    error("direct steps must identify distinct ordered reviewed case steps");
  if (
    !equal(
      indices,
      c.steps.map((_, i) => i + 1),
    )
  )
    issues.push("direct execution has incomplete action evidence");
  const start = timestamp(prep.captured_at ?? run.started_at),
    end = timestamp(cleanup.captured_at ?? run.finished_at);
  previous = start;
  for (const step of direct.steps)
    for (const id of step.evidence_refs) {
      const r = readToolObservation(evidence[id], run, result, base),
        time = timestamp(r.captured_at);
      if (time < previous || time > end)
        error(
          "direct action evidence is outside preparation/cleanup or step order",
        );
      previous = time;
    }
  for (const a of result.assertions)
    for (const o of a.observations) {
      const r = readToolObservation(evidence[o.evidence_id], run, result, base);
      if (r.format !== "wewo-qa-ui-observation/1")
        error("direct execution cannot impersonate native runner observations");
      if (timestamp(r.captured_at) < start || timestamp(r.captured_at) > end)
        error("direct assertion observation is outside preparation/cleanup");
    }
  if (
    run.execution_status !== "completed" &&
    !(
      run.execution_status === "interrupted" &&
      result.finished_at &&
      timestamp(result.finished_at) <= timestamp(run.finished_at) &&
      timestamp(result.finished_at) >=
        timestamp(cleanup.captured_at ?? run.finished_at)
    )
  )
    issues.push("direct invocation was interrupted or is unfinished");
  return issues;
}
function pointer(record, p) {
  if (p === "") return record;
  if (!p.startsWith("/"))
    error("observation pointer does not resolve in original tool output");
  let value = record;
  for (const part of p.slice(1).split("/")) {
    if (/~(?![01])/u.test(part)) error("invalid JSON pointer escape");
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      value === null ||
      typeof value !== "object" ||
      !Object.hasOwn(value, key) ||
      (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))
    )
      error("observation pointer does not resolve in original tool output");
    value = value[key];
  }
  return value;
}
export function evaluateObservations(
  assertion,
  planned,
  evidence,
  run,
  result,
  base,
  { fillActual = false } = {},
) {
  if (!base)
    error(
      "evaluated assertions require a run directory with original tool output",
    );
  const grouped = {};
  for (const o of assertion.observations) {
    const { attempt, phase } = o;
    grouped[attempt] ??= {};
    if (attempt < 1 || attempt > result.attempts || grouped[attempt][phase])
      error("invalid or duplicate observation attempt/phase");
    const item = evidence[o.evidence_id];
    if (
      !item ||
      item.type !== "tool-output" ||
      !assertion.evidence_refs.includes(item.id)
    )
      error("observation requires linked tool-output evidence");
    const record = readToolObservation(item, run, result, base, attempt);
    if (record.format === "wewo-qa-native-observation/1")
      validateNativeObservation(
        record,
        base,
        run,
        result,
        assertion.assertion_id,
      );
    grouped[attempt][phase] = [pointer(record, o.pointer), record, o.pointer];
  }
  const required = ["unchanged", "number-delta"].includes(planned.check.kind)
    ? ["before", "after"]
    : ["after"];
  if (
    !sameSet(
      Object.keys(grouped),
      Array.from({ length: result.attempts }, (_, i) => String(i + 1)),
    )
  )
    error("evaluated assertion requires observations for every attempt");
  let verdicts = [];
  for (let i = 1; i <= result.attempts; i++) {
    const phases = grouped[i];
    if (!sameSet(Object.keys(phases), required))
      error("observation phases do not match comparison requirements");
    const before = phases.before,
      after = phases.after;
    if (before) {
      if (before[2] !== after[2])
        error("before/after must extract the same field pointer");
      if (
        ["subject", "location"].some((k) => !equal(before[1][k], after[1][k]))
      )
        error(
          "before/after observations refer to different subjects or locations",
        );
      if (timestamp(before[1].captured_at) > timestamp(after[1].captured_at))
        error("before observation occurs after after observation");
    }
    verdicts.push(compare(planned.check, after[0], before?.[0]));
  }
  if (!result.attempts)
    error("evaluated assertion requires at least one attempt");
  const last = grouped[result.attempts],
    value = last.after[0],
    actual = last.before
      ? pyJson({ before: last.before[0], after: value }, { sort: true })
      : typeof value === "string"
        ? value
        : pyJson(value, { sort: true });
  if (fillActual) assertion.actual = actual;
  else if (assertion.actual !== actual)
    error("actual text differs from preserved UI observation");
  if (planned.check.kind === "evidence-review") {
    const judgments = assertion.judgments ?? [];
    if (
      !equal(
        judgments.map((j) => j.attempt),
        Array.from({ length: result.attempts }, (_, i) => i + 1),
      )
    )
      error("evidence review requires a reasoned judgment for every attempt");
    verdicts = judgments.map((j) => j.status === "passed");
  } else if (assertion.judgments?.length)
    error("deterministic comparison cannot be replaced with agent judgments");
  return verdicts;
}
