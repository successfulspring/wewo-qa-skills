#!/usr/bin/env node
// Maintainer-only quality benchmark. Benchmark requirements and human
// references stay outside this repository.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { designCounts } from "../skills/wewo-qa-case-designer/scripts/design.mjs";
import { ROOT } from "./runtime/core.mjs";

function usage() {
  console.error(
    "Usage: node tooling/quality-benchmark.mjs --root <benchmark-root> [--output <dir>]",
  );
  process.exit(2);
}
function arg(name) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : null;
}
function ratio(n, d) {
  return d ? Math.round((n / d) * 10000) / 10000 : null;
}
function findDesign(dir) {
  for (const candidate of [
    path.join(dir, ".qa-state/design.json"),
    path.join(dir, "design.json"),
  ])
    if (fs.existsSync(candidate)) return candidate;
  return null;
}
function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}
function metrics(designPath) {
  const d = readJson(designPath),
    counts = designCounts(d),
    eligibleInventory =
      counts.inventory_total - counts.inventory_not_applicable,
    assertions = (d.cases ?? []).flatMap((c) => c.assertions ?? []);
  return {
    design: designPath,
    schema_version: d.schema_version,
    stage: d.stage,
    counts,
    inventory_coverage: ratio(
      counts.inventory_covered,
      eligibleInventory,
    ),
    high_risk_inventory_coverage: counts.high_risk_inventory_ratio,
    visual_review_coverage: ratio(
      counts.visual_inventory_reviewed,
      counts.visual_inventory_total,
    ),
    operation_coverage: ratio(
      counts.operations_with_conditions,
      counts.operations_total,
    ),
    cases_without_steps: (d.cases ?? []).filter(
      (c) => !(c.steps ?? []).length,
    ).length,
    cases_without_data: (d.cases ?? []).filter(
      (c) => !(c.test_data ?? []).length,
    ).length,
    cases_without_assertions: (d.cases ?? []).filter(
      (c) => !(c.assertions ?? []).length,
    ).length,
    unprepared_assertions: assertions.filter(
      (a) => a.status !== "pending" && !a.check,
    ).length,
    unsupported_expectations: (d.conditions ?? []).filter(
      (c) => c.disposition === "covered" && !(c.source_refs ?? []).length,
    ).length,
  };
}
function humanAudit(caseDir, name, output) {
  const human = ["human.xmind", "human.json"]
      .map((f) => path.join(caseDir, f))
      .find((p) => fs.existsSync(p)),
    mapping = path.join(caseDir, "mapping.csv"),
    design = findDesign(caseDir);
  if (!human || !fs.existsSync(mapping)) return null;
  const auditOut = path.join(output, "audit-" + name),
    result = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "tooling/coverage-audit.mjs"),
        "--design",
        design,
        "--human",
        human,
        "--mapping",
        mapping,
        "--output",
        auditOut,
      ],
      { cwd: ROOT, encoding: "utf8" },
    ),
    resultPath = path.join(auditOut, "coverage-audit.json");
  return {
    exit_code: result.status,
    audit: fs.existsSync(resultPath) ? readJson(resultPath) : null,
    stderr: result.stderr,
  };
}
function cases(root) {
  if (findDesign(root))
    return [{ dir: root, name: path.basename(path.resolve(root)) }];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ dir: path.join(root, e.name), name: e.name }))
    .filter((c) => findDesign(c.dir));
}
function markdown(rows) {
  const lines = [
    "# Quality benchmark",
    "",
    "| Requirement | Schema | Inventory | High-risk inv. | Visual | Operations | Risk decisions | Risk covered | Pattern decisions | Pattern covered | Leaf atomicity | Leaf reviewed | Condition atomicity | Condition reviewed | Cases | Leaves | Avg leaves/case | Tree depth | Flat groups | Bundled cases | Smoke modules | Pending cond. | Open Q | Unprepared assertions | Human alignment |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    const m = row.metrics,
      counts = m.counts,
      audit = row.human?.audit?.raw,
      smoke =
        counts.smoke_modules_total === null ||
        counts.smoke_modules_total === undefined
          ? "n/a"
          : `${counts.smoke_modules_covered}/${counts.smoke_modules_total}`;
    lines.push(
      `| ${row.name} | ${m.schema_version} | ${pct(m.inventory_coverage)} | ${pct(m.high_risk_inventory_coverage)} | ${pct(m.visual_review_coverage)} | ${pct(m.operation_coverage)} | ${counts.risk_decisions_total ?? 0} | ${counts.risk_decisions_covered ?? 0} | ${counts.pattern_decisions_total ?? 0} | ${counts.pattern_decisions_covered ?? 0} | ${counts.atomicity_candidates ?? 0} | ${counts.atomicity_reviewed ?? 0} | ${counts.condition_atomicity_candidates ?? 0} | ${counts.condition_atomicity_reviewed ?? 0} | ${counts.cases} | ${counts.test_points} | ${counts.average_leaves_per_case ?? "n/a"} | ${counts.tree_depth ?? "n/a"} | ${counts.flat_groups ?? 0} | ${counts.case_bundling_candidates ?? 0} | ${smoke} | ${counts.conditions_pending} | ${(counts.open_review_findings ?? 0) + (counts.conditions_pending ?? 0)} | ${m.unprepared_assertions} | ${audit ? pct(audit.inclusive_alignment) : "n/a"} |`,
    );
  }
  return lines.join("\n") + "\n";
}
function pct(value) {
  return value === null || value === undefined
    ? "n/a"
    : (value * 100).toFixed(1) + "%";
}

const root = arg("root"),
  output = path.resolve(arg("output") ?? path.join(process.cwd(), ".quality-benchmark"));
if (!root) usage();
fs.mkdirSync(output, { recursive: true });
const rows = cases(path.resolve(root)).map((c) => ({
  name: c.name,
  metrics: metrics(findDesign(c.dir)),
  human: humanAudit(c.dir, c.name, output),
}));
const result = { root: path.resolve(root), rows };
fs.writeFileSync(
  path.join(output, "quality-benchmark.json"),
  JSON.stringify(result, null, 2) + "\n",
);
fs.writeFileSync(path.join(output, "quality-benchmark.md"), markdown(rows));
process.stdout.write(markdown(rows));
