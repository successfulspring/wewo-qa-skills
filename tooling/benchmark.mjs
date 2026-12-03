// Maintainer-only fixed-input measurements. Never substitutes for real product testing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  ROOT,
  loadJson,
  writeJson,
  writeBytes,
  fileHash,
  safePath,
  ValidationFailure,
} from "./runtime/core.mjs";
import { runtimeErrors, BIN_FILES } from "./package.mjs";
import { compare } from "../skills/wewo-qa-case-executor/scripts/observations.mjs";
const fail = (message) => {
  throw new ValidationFailure([message]);
};
function outputDirectory(output, inputs) {
  output = path.resolve(output);
  if (
    [ROOT, ...inputs].some((p) => safePath(path.resolve(p), output)) ||
    fs.existsSync(output)
  )
    fail(
      "choose a new benchmark output outside repositories and original inputs",
    );
  fs.mkdirSync(output, { recursive: true });
  return output;
}
function copy(source, destination) {
  if (fs.lstatSync(source).isSymbolicLink())
    fail("benchmark cannot follow directory/file links");
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const n of fs.readdirSync(source))
      copy(path.join(source, n), path.join(destination, n));
  } else writeBytes(destination, fs.readFileSync(source));
}
export function benchmarkDesign({
  baseline,
  candidate,
  artifacts,
  output,
  repeat = 3,
}) {
  repeat = Number(repeat);
  if (!Number.isInteger(repeat) || repeat < 1)
    fail("repeat must be a positive integer");
  const repositories = {
    baseline: path.resolve(baseline),
    candidate: path.resolve(candidate),
  };
  artifacts = path.resolve(artifacts);
  output = outputDirectory(output, [...Object.values(repositories), artifacts]);
  const identities = {};
  for (const [kind, repo] of Object.entries(repositories)) {
    const identity = loadJson(path.join(repo, "bin/runtime.json")),
      errors = runtimeErrors(repo, {
        source: true,
        expectedVersion: identity.version,
      });
    if (errors.length) fail(kind + ": " + errors.join("; "));
    const launch = spawnSync(
      process.execPath,
      [path.join(repo, "bin/wewo-qa.mjs"), "--version"],
      { encoding: "utf8", windowsHide: true, timeout: 10000 },
    );
    if (
      launch.status !== 0 ||
      launch.stdout.trim() !== "wewo-qa " + identity.version
    )
      fail(kind + ": bundled command does not match recorded version");
    const dest = path.join(output, "implementations", kind);
    for (const n of BIN_FILES)
      copy(path.join(repo, "bin", n), path.join(dest, "bin", n));
    for (const owner of ["wewo-qa-case-designer", "wewo-qa-case-executor"])
      copy(
        path.join(repo, "skills", owner, "references/schemas"),
        path.join(dest, "skills", owner, "references/schemas"),
      );
    identities[kind] = loadJson(path.join(dest, "bin/runtime.json"));
  }
  const results = [];
  for (let i = 0; i < repeat; i++)
    for (const kind of i % 2
      ? ["candidate", "baseline"]
      : ["baseline", "candidate"]) {
      const root = path.join(output, `${i + 1}-${kind}`),
        state = path.join(artifacts, ".qa-state");
      fs.mkdirSync(path.join(root, ".qa-state"), { recursive: true });
      for (const n of fs.readdirSync(state))
        if (n.endsWith(".json") || n === "history")
          copy(path.join(state, n), path.join(root, ".qa-state", n));
      for (const n of fs.readdirSync(artifacts))
        if (/\.(xlsx|xmind)$/u.test(n))
          copy(path.join(artifacts, n), path.join(root, n));
      const design = path.join(root, ".qa-state/design.json"),
        before = fileHash(design),
        tick = performance.now(),
        tool = path.join(output, "implementations", kind, "bin/wewo-qa.mjs"),
        result = spawnSync(
          process.execPath,
          [tool, "build-deliverables", root, "--stage", loadJson(design).stage],
          { encoding: "utf8", windowsHide: true, timeout: 120000 },
        );
      writeBytes(
        path.join(root, ".qa-state/benchmark.log"),
        (result.stdout ?? "") + (result.stderr ?? ""),
      );
      if (result.status !== 0) fail(kind + " replay failed; inspect " + root);
      if (fileHash(design) !== before)
        fail("benchmark changed the business/case baseline");
      results.push({
        run: i + 1,
        kind,
        seconds: (performance.now() - tick) / 1000,
        baselines_unchanged: true,
        artifact_timings: JSON.parse(result.stdout).timings ?? null,
      });
      writeJson(path.join(output, "results.json"), results);
    }
  const median = (kind) => {
      const values = results
          .filter((r) => r.kind === kind)
          .map((r) => r.seconds)
          .sort((a, b) => a - b),
        i = Math.floor(values.length / 2);
      return values.length % 2 ? values[i] : (values[i - 1] + values[i]) / 2;
    },
    medians = { baseline: median("baseline"), candidate: median("candidate") };
  const summary = {
    measurement: "fixed-input bundled Node tools",
    not_measured: "LLM reasoning, coverage, tokens or product acceptance",
    repeat,
    scope: (() => {
      const d = loadJson(path.join(artifacts, ".qa-state/design.json"));
      return {
        cases: d.cases.length,
        assertions: d.cases.reduce((n, c) => n + c.assertions.length, 0),
        suites: Object.fromEntries(
          ["full", "regression", "smoke"].map((s) => [
            s,
            d.cases.filter((c) => c.suite_membership.includes(s)).length,
          ]),
        ),
      };
    })(),
    implementations: identities,
    median_seconds: medians,
    reduction_percent: 100 * (1 - medians.candidate / medians.baseline),
  };
  writeJson(path.join(output, "summary.json"), summary);
  return summary;
}
export function benchmarkUi({ capture, output }) {
  capture = path.resolve(capture);
  output = outputDirectory(output, [path.dirname(capture)]);
  const captures = loadJson(capture);
  if (!Array.isArray(captures) || !captures.length)
    fail("capture must contain original synthetic UI observations");
  const obligations = [
      ["state", { kind: "equals", expected_value: "InTransit" }],
      ["incoming", { kind: "number-delta", expected_value: 2 }],
      ["reserved", { kind: "unchanged" }],
      ["binding", { kind: "unchanged" }],
    ],
    ids = new Set(),
    results = [];
  for (const row of captures) {
    const id = `ui-${row.mode}-${row.repeat}`;
    if (!/^[\w-]+$/u.test(id) || ids.has(id))
      fail("capture IDs must be unique safe names");
    ids.add(id);
    if (
      !row.before?.subject ||
      row.before.subject !== row.after?.subject ||
      !Number.isFinite(Date.parse(row.before_at)) ||
      Date.parse(row.after_at) < Date.parse(row.before_at) ||
      !Number.isFinite(Date.parse(row.after_at))
    )
      fail("capture requires matching subjects and ordered real timestamps");
    const checks = obligations.map(([field, check]) => {
      if (!Object.hasOwn(row.before, field) || !Object.hasOwn(row.after, field))
        fail("capture missing field: " + field);
      return {
        field,
        check,
        before: row.before[field],
        after: row.after[field],
        status: compare(check, row.after[field], row.before[field])
          ? "passed"
          : "failed",
      };
    });
    const saved = path.join(output, id + ".json");
    writeJson(saved, row);
    const status = checks.every((c) => c.status === "passed")
      ? "passed"
      : "failed";
    results.push({
      id,
      status,
      checks,
      capture_sha256: fileHash(saved),
      expected_fixture_status: row.mode === "correct" ? "passed" : "failed",
    });
  }
  const summary = {
    measurement: "synthetic captured-observation judgments only",
    not_measured:
      "browser driving, readiness, lifecycle, cleanup or product acceptance",
    source_sha256: fileHash(capture),
    results,
  };
  writeJson(path.join(output, "benchmark-summary.json"), summary);
  if (results.some((r) => r.status !== r.expected_fixture_status))
    fail(
      "synthetic fixture verdict differs; inspect preserved benchmark summary",
    );
  return summary;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const { values: o, positionals } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        [
          "baseline",
          "candidate",
          "artifacts",
          "output",
          "repeat",
          "capture",
        ].map((k) => [k, { type: "string" }]),
      ),
    });
    let result;
    if (positionals[0] === "design") result = benchmarkDesign(o);
    else if (positionals[0] === "ui") result = benchmarkUi(o);
    else fail("use design or ui benchmark mode");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (e) {
    process.stderr.write("ERROR: " + e.message + "\n");
    process.exitCode = 1;
  }
}
