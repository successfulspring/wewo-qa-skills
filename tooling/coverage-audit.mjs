#!/usr/bin/env node
// Maintainer-only coverage audit. Company requirements, human cases and
// mapping files must stay outside this repository.
import { ROUTE_PREFIX } from "./runtime/xmind.mjs";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

function usage() {
  console.error(
    [
      "Usage: node tooling/coverage-audit.mjs --design <design.json> --human <leaves.json|.xmind> --mapping <mapping.csv> [--output <dir>]",
      "",
      "mapping.csv columns: human_id,status,design_refs,note",
      "status: matched | partial | missing | excluded | conflicting",
      "design_refs: semicolon-separated TP-*, COND-* or QA-* IDs",
    ].join("\n"),
  );
  process.exit(2);
}

function arg(name) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : null;
}

function parseCsv(text) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [header, ...data] = rows.filter((r) => r.some((v) => v.trim()));
  if (!header) return [];
  return data.map((r) =>
    Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])),
  );
}

async function readHuman(file) {
  if (path.extname(file).toLowerCase() === ".xmind") {
    const zip = await JSZip.loadAsync(fs.readFileSync(file));
    const content = zip.file("content.json");
    if (!content)
      throw new Error(
        "XMind content.json not found; export the mind map as JSON first",
      );
    const sheets = JSON.parse(await content.async("string"));
    const maps = Array.isArray(sheets) ? sheets : [sheets];
    const originals = maps.filter((s) => !String(s.id).startsWith(ROUTE_PREFIX));
    const leaves = [];
    const walk = (topic) => {
      const children =
        [...(topic.children?.attached ?? []), ...(topic.children?.detached ?? [])];
      if (!children.length && topic.title) leaves.push({ text: topic.title });
      children.forEach(walk);
    };
    for (const sheet of originals) walk(sheet.rootTopic);
    return leaves.map((leaf, i) => ({
      id: leaf.id ?? "H-" + String(i + 1).padStart(3, "0"),
      text: leaf.text,
    }));
  }
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const rows = Array.isArray(raw) ? raw : raw.leaves ?? raw.topics ?? [];
  return rows.map((leaf, i) => ({
    id: leaf.id ?? "H-" + String(i + 1).padStart(3, "0"),
    text: leaf.text ?? leaf.title ?? "",
  }));
}

function walkTree(node, out = []) {
  out.push(node);
  for (const child of node.children ?? []) walkTree(child, out);
  return out;
}

function conditionSummary(design) {
  const conditions = design.conditions ?? [],
    high = conditions.filter((c) => c.risk === "high"),
    highCovered = high.filter((c) => c.disposition === "covered");
  return {
    total: conditions.length,
    covered: conditions.filter((c) => c.disposition === "covered").length,
    pending: conditions.filter((c) => c.disposition === "pending").length,
    not_applicable: conditions.filter(
      (c) => c.disposition === "not-applicable",
    ).length,
    high_risk: high.length,
    high_risk_covered: highCovered.length,
    high_risk_ratio: high.length
      ? Math.round((highCovered.length / high.length) * 10000) / 10000
      : null,
  };
}

function pct(value) {
  return value === null ? "n/a" : (value * 100).toFixed(1) + "%";
}

async function main() {
  const designPath = arg("design"),
    humanPath = arg("human"),
    mappingPath = arg("mapping"),
    output = arg("output");
  if (!designPath || !humanPath || !mappingPath) usage();

  const design = JSON.parse(fs.readFileSync(designPath, "utf8")),
    human = await readHuman(humanPath),
    mapping = parseCsv(fs.readFileSync(mappingPath, "utf8")),
    map = new Map(mapping.map((row) => [row.human_id, row]));

  const nodes = design.tree ? walkTree(design.tree) : [],
    leaves = new Set(nodes.filter((n) => !(n.children ?? []).length).map((n) => n.id)),
    conditions = new Set((design.conditions ?? []).map((c) => c.id)),
    cases = new Set((design.cases ?? []).map((c) => c.id)),
    known = new Set([...leaves, ...conditions, ...cases]);

  const counts = {
      matched: 0,
      partial: 0,
      missing: 0,
      excluded: 0,
      conflicting: 0,
      unmapped: 0,
      invalid: 0,
    },
    unknownRefs = [],
    rows = [];
  for (const leaf of human) {
    const row = map.get(leaf.id),
      declared = row?.status || "unmapped",
      refs = (row?.design_refs ?? "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean),
      badRefs = refs.filter((ref) => !known.has(ref));
    if (!Object.hasOwn(counts, declared))
      throw new Error(leaf.id + ": unsupported mapping status " + declared);
    let status = declared;
    if (["matched", "partial"].includes(declared) && (!refs.length || badRefs.length))
      status = "invalid";
    counts[status]++;
    for (const ref of badRefs) unknownRefs.push({ human_id: leaf.id, ref });
    rows.push({
      human_id: leaf.id,
      text: leaf.text,
      status,
      design_refs: refs,
      note: row?.note ?? "",
    });
  }

  const eligible =
      human.length - counts.excluded - counts.conflicting,
    complete = counts.unmapped === 0 && counts.invalid === 0,
    raw = {
      human_total: human.length,
      eligible,
      matched: counts.matched,
      partial: counts.partial,
      missing: counts.missing,
      excluded: counts.excluded,
      conflicting: counts.conflicting,
      unmapped: counts.unmapped,
      invalid: counts.invalid,
      complete,
      coverage_state: complete ? "complete" : "incomplete",
      direct_alignment: complete ? shared(counts.matched, eligible) : null,
      inclusive_alignment: complete
        ? shared(counts.matched + counts.partial, eligible)
        : null,
    },
    condition = conditionSummary(design),
    result = { design: designPath, human: humanPath, raw, condition, unknownRefs, rows };

  const markdown = [
    "# Coverage audit",
    "",
    "## Human-leaf alignment",
    "",
    "| Metric | Value |",
    "| --- | ---: |",
    "| Human leaves | " + raw.human_total + " |",
    "| Eligible | " + raw.eligible + " |",
    "| Matched | " + raw.matched + " |",
    "| Partial | " + raw.partial + " |",
    "| Missing | " + raw.missing + " |",
    "| Excluded / conflicting | " + (raw.excluded + raw.conflicting) + " |",
    "| Unmapped | " + raw.unmapped + " |",
    "| Invalid mapping | " + raw.invalid + " |",
    "| Mapping complete | " + (raw.complete ? "yes" : "no") + " |",
    "| Direct alignment | " + pct(raw.direct_alignment) + " |",
    "| Inclusive alignment | " + pct(raw.inclusive_alignment) + " |",
    ...(raw.complete
      ? []
      : [
          "",
          "Mapping is incomplete (" +
            raw.unmapped +
            " unmapped, " +
            raw.invalid +
            " invalid). Alignment percentages are intentionally not reported until every human leaf is evaluated.",
        ]),
    "",
    "## Condition ledger",
    "",
    "| Metric | Value |",
    "| --- | ---: |",
    "| Conditions | " + condition.total + " |",
    "| Covered | " + condition.covered + " |",
    "| Pending | " + condition.pending + " |",
    "| Not applicable | " + condition.not_applicable + " |",
    "| High-risk | " + condition.high_risk + " |",
    "| High-risk covered | " + condition.high_risk_covered + " |",
    "| High-risk ratio | " + pct(condition.high_risk_ratio) + " |",
    "",
  ].join("\n");

  if (output) {
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(
      path.join(output, "coverage-audit.json"),
      JSON.stringify(result, null, 2) + "\n",
    );
    fs.writeFileSync(path.join(output, "coverage-audit.md"), markdown);
  }
  process.stdout.write(markdown);
  if (unknownRefs.length) {
    console.error(
      "Unknown design references: " +
        unknownRefs.map((x) => x.human_id + "->" + x.ref).join(", "),
    );
    process.exitCode = 1;
  } else if (!raw.complete) {
    console.error(
      "Coverage mapping incomplete: " +
        raw.unmapped +
        " unmapped and " +
        raw.invalid +
        " invalid leaves; alignment was not computed.",
    );
    process.exitCode = 2;
  }
}

function shared(part, whole) {
  return Math.round((part / whole) * 10000) / 10000;
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
