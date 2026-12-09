import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parseTree } from "jsonc-parser";
import Decimal from "decimal.js";

export { fs, path };
export const VERSION = "0.12.1";
export const SUITES = ["smoke", "regression", "full"];
export const ROOT =
  globalThis.__WEWO_PLUGIN_ROOT__ ??
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    typeof __WEWO_BUNDLE__ !== "undefined" ? ".." : "../..",
  );
export const DESIGN_SCHEMA = path.join(
  ROOT,
  "skills/wewo-qa-case-designer/references/schemas/design.schema.json",
);
export const EXEC_SCHEMA = path.join(
  ROOT,
  "skills/wewo-qa-case-executor/references/schemas",
);
export class ValidationFailure extends Error {
  constructor(errors) {
    const items = Array.isArray(errors) ? errors : [String(errors)];
    super(items.join("\n"));
    this.name = "ValidationFailure";
    this.errors = items;
  }
}
export function fail(errors) {
  if (errors.length) throw new ValidationFailure(errors);
}
export const clone = (value) => structuredClone(value);
export const duplicates = (values) => {
  const seen = new Set(),
    d = new Set();
  for (const v of values) {
    if (seen.has(v)) d.add(v);
    seen.add(v);
  }
  return [...d];
};
export const unique = (values) => [...new Set(values)];
export const difference = (a, b) =>
  [...new Set(a)].filter((v) => !new Set(b).has(v));
export const sameSet = (a, b) =>
  !difference(a, b).length && !difference(b, a).length;
export const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
export const now = () => new Date().toISOString();
export function* walk(root) {
  if (!root) return;
  yield root;
  for (const c of root.children ?? []) yield* walk(c);
}
export function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted(value[k])]),
    );
  return value;
}
export const canonical = (value) => JSON.stringify(sorted(value));
export const equal = (a, b) => canonical(a) === canonical(b);
// Match the historical JSON text in cells and observed values, including spaces.
export function pyJson(value, { sort = false, compact = false } = {}) {
  if (Array.isArray(value))
    return (
      "[" +
      value
        .map((v) => pyJson(v, { sort, compact }))
        .join(compact ? "," : ", ") +
      "]"
    );
  if (value && typeof value === "object")
    return (
      "{" +
      (sort ? Object.keys(value).sort() : Object.keys(value))
        .map(
          (k) =>
            JSON.stringify(k) +
            (compact ? ":" : ": ") +
            pyJson(value[k], { sort, compact }),
        )
        .join(compact ? "," : ", ") +
      "}"
    );
  if (typeof value === "number" && !Number.isFinite(value))
    throw new ValidationFailure(["non-finite JSON value"]);
  return JSON.stringify(value);
}
export const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");
export const uuid = () => crypto.randomUUID().replaceAll("-", "");
const sessions = new AsyncLocalStorage();
export const current = () => sessions.getStore();
export async function operation(fn) {
  if (current()) return fn();
  const s = {
    files: new Map(),
    parsed: new Map(),
    validators: new Map(),
    metrics: { file_reads: 0, schema_compiles: 0 },
    started: performance.now(),
  };
  return sessions.run(s, async () => {
    const result = await fn();
    for (const [p, { hash }] of s.files)
      if (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== hash)
        throw new ValidationFailure([
          "input changed during operation; retry from current files: " + p,
        ]);
    return result;
  });
}
export function readBytes(p) {
  p = path.resolve(p);
  const s = current();
  if (!s) return fs.readFileSync(p);
  if (!s.files.has(p)) {
    const data = fs.readFileSync(p);
    s.files.set(p, { data, hash: sha256(data) });
    s.metrics.file_reads++;
  }
  return s.files.get(p).data;
}
export const fileHash = (p) => sha256(readBytes(p));
export function invalidate(p) {
  const s = current();
  s?.files.delete(path.resolve(p));
  s?.parsed.delete(path.resolve(p));
}
export function parseJson(text) {
  const errors = [];
  const tree = parseTree(text, errors, {
    allowTrailingComma: false,
    disallowComments: true,
    allowEmptyContent: false,
  });
  if (errors.length || !tree) throw new ValidationFailure(["invalid JSON"]);
  function check(n) {
    if (n.type === "object") {
      const keys = n.children.map((p) => p.children[0].value);
      fail(duplicates(keys).map((k) => "duplicate JSON key: " + k));
    }
    if (n.type === "number" && !Number.isFinite(n.value))
      throw new ValidationFailure(["non-finite JSON constant"]);
    if (
      n.type === "number" &&
      Number.isInteger(n.value) &&
      !Number.isSafeInteger(n.value)
    )
      throw new ValidationFailure([
        "unsafe JSON integer; use a decimal string for an exact numeric comparison",
      ]);
    for (const c of n.children ?? []) check(c);
  }
  check(tree);
  return JSON.parse(text);
}
export function loadJson(p) {
  try {
    p = path.resolve(p);
    const s = current();
    if (s?.parsed.has(p)) return clone(s.parsed.get(p));
    const data = parseJson(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        readBytes(p),
      ),
    );
    s?.parsed.set(p, data);
    return clone(data);
  } catch (e) {
    throw new ValidationFailure([
      `${p}: cannot read valid UTF-8 JSON: ${e.message}`,
    ]);
  }
}
export function schemaErrors(data, schema) {
  schema = typeof schema === "string" ? loadJson(schema) : schema;
  const key = canonical(schema),
    s = current();
  let validate = s?.validators.get(key);
  if (!validate) {
    const ajv = new Ajv2020({
      allErrors: true,
      strict: false,
      validateFormats: true,
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
    });
    addFormats(ajv);
    validate = ajv.compile(schema);
    s?.validators.set(key, validate);
    if (s) s.metrics.schema_compiles++;
  }
  return validate(data)
    ? []
    : validate.errors.map(
        (e) =>
          `${e.instancePath || "$"}: ${e.message}${e.params?.missingProperty ? " " + e.params.missingProperty : ""}`,
      );
}
export function writeBytes(p, data) {
  p = path.resolve(p);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = path.join(
    path.dirname(p),
    "." + path.basename(p) + "." + uuid() + ".tmp",
  );
  try {
    fs.writeFileSync(tmp, data, { flag: "wx" });
    fs.renameSync(tmp, p);
    invalidate(p);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw e;
  }
}
export const writeJson = (p, v) =>
  writeBytes(p, JSON.stringify(v, null, 2) + "\n");
export function resolveReal(p) {
  p = path.resolve(p);
  if (fs.existsSync(p)) return fs.realpathSync(p);
  const parent = path.dirname(p);
  return parent === p ? p : path.join(resolveReal(parent), path.basename(p));
}
export function safePath(base, relative) {
  const root = resolveReal(base),
    candidate = resolveReal(path.resolve(base, relative)),
    rel = path.relative(root, candidate);
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)
    ? null
    : candidate;
}
export const existsFile = (p) => {
  try {
    return !!p && fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
export const artifactRoot = (p) =>
  path.basename(path.dirname(path.resolve(p))) === ".qa-state"
    ? path.dirname(path.dirname(path.resolve(p)))
    : path.dirname(path.resolve(p));
export function workbookPath(p, suite) {
  if (!SUITES.includes(suite))
    throw new ValidationFailure(["unknown case suite"]);
  return path.join(artifactRoot(p), `test-cases.${suite}.xlsx`);
}
export const clarificationPath = (p) =>
  path.join(artifactRoot(p), "requirement-clarifications.xlsx");
export function decimal(value) {
  if (
    !["string", "number"].includes(typeof value) ||
    (typeof value === "string" && !value.trim())
  )
    throw new ValidationFailure(["expected finite decimal value"]);
  try {
    const result = new Decimal(value);
    if (!result.isFinite()) throw Error();
    return result;
  } catch {
    throw new ValidationFailure(["expected finite decimal value"]);
  }
}
export function decimalSum(a, b) {
  a = decimal(a);
  b = decimal(b);
  const precision = Math.max(
    28,
    Math.max(a.e, b.e) - Math.min(a.e - a.sd() + 1, b.e - b.sd() + 1) + 3,
  );
  const D = Decimal.clone({ precision });
  return new D(a.toString()).plus(b.toString());
}
export function timestamp(v) {
  const time = Date.parse(v);
  if (!Number.isFinite(time))
    throw new ValidationFailure(["invalid timestamp: " + v]);
  return time;
}
export async function publishBatch(
  files,
  journalRoot,
  expected = null,
  { retainJournal = true } = {},
) {
  files = new Map(
    [...files].map(([p, b]) => [path.resolve(p), Buffer.from(b)]),
  );
  const journal = path.resolve(journalRoot, "batch-" + uuid());
  fs.mkdirSync(journal, { recursive: true });
  const originals = new Map();
  for (const [p] of files) {
    const bytes = existsFile(p) ? fs.readFileSync(p) : null;
    if (expected && (expected[p] ?? null) !== (bytes ? sha256(bytes) : null))
      throw new ValidationFailure(["changed before replacement: " + p]);
    originals.set(p, bytes);
    if (bytes)
      fs.writeFileSync(
        path.join(journal, `${originals.size - 1}.before`),
        bytes,
      );
  }
  const record = {
      status: "prepared",
      files: [...files.keys()].map((p, i) => ({
        path: p,
        backup: originals.get(p) ? `${i}.before` : null,
      })),
    },
    metadata = path.join(journal, "transaction.json");
  writeJson(metadata, record);
  const changed = [];
  try {
    for (const [p, b] of files) {
      const actual = existsFile(p) ? fs.readFileSync(p) : null,
        old = originals.get(p);
      if (!(
        (actual === null && old === null) ||
        (actual && old && actual.equals(old))
      ))
        throw new ValidationFailure(["edited during replacement: " + p]);
      writeBytes(p, b);
      changed.push(p);
    }
  } catch (e) {
    for (const p of changed.reverse()) {
      if (!existsFile(p) || !fs.readFileSync(p).equals(files.get(p))) continue;
      const old = originals.get(p);
      if (old) writeBytes(p, old);
      else {
        fs.unlinkSync(p);
        invalidate(p);
      }
    }
    record.status = "failed; inspect originals before retry";
    writeJson(metadata, record);
    throw e;
  }
  record.status = "complete";
  writeJson(metadata, record);
  if (!retainJournal) {
    const checked = safePath(journalRoot, journal);
    if (
      !checked ||
      checked !== resolveReal(journal) ||
      !path.basename(checked).startsWith("batch-")
    )
      throw new ValidationFailure([
        "completed journal path is outside transaction workspace",
      ]);
    fs.rmSync(checked, { recursive: true, force: true });
  }
  return journal;
}
export function reviewErrors(review, { final = false } = {}) {
  const errors = [];
  if (final && !review.notes?.trim())
    errors.push(
      "review needs an authored conclusion on coverage, executability and residual limitations",
    );
  for (const id of duplicates((review.findings ?? []).map((f) => f.id)))
    errors.push("duplicate review finding " + id);
  for (const f of review.findings ?? []) {
    if (f.status === "resolved" && !f.resolution?.trim())
      errors.push(f.id + ": resolved finding requires resolution");
    if (final && f.status === "open")
      errors.push(f.id + ": unresolved review finding");
  }
  return errors;
}
export function pendingErrors(value, { final, questions } = {}) {
  const errors = [];
  if (value && typeof value === "object") {
    if (value.status === "pending" && value.question_refs) {
      if (final)
        errors.push(
          (value.id ?? "business expectation") +
            ": pending business expectation cannot be finalized",
        );
      if (questions)
        for (const id of value.question_refs)
          if (!questions.has(id)) errors.push("unknown pending question " + id);
    }
    for (const v of Object.values(value))
      errors.push(...pendingErrors(v, { final, questions }));
  }
  return errors;
}
export function questionRefs(value) {
  if (!value || typeof value !== "object") return [];
  return unique([
    ...(value.question_refs ?? []),
    ...Object.entries(value)
      .filter(([k]) => k !== "question_refs")
      .flatMap(([, v]) => questionRefs(v)),
  ]).sort();
}
export function caseScopeErrors(c) {
  const r = c.scope_review ?? {};
  if (r.policy !== "company-v1")
    return [
      c.id +
        ": missing current company scope review; reconcile legacy cases before design/execution",
    ];
  if (r.category !== "internal")
    return [
      c.id +
        ": economic, Sage and customer cases are human-owned, including manual-labeled cases",
    ];
  return r.reason?.trim()
    ? []
    : [c.id + ": company scope review needs a substantive reason"];
}
export function scopeRows(d, language) {
  const zh = language === "zh-CN",
    names = zh
      ? { economic: "金额/经济规则", sage: "Sage", customer: "商城终端客户" }
      : {
          economic: "Economic rules",
          sage: "Sage",
          customer: "Commerce end customers",
        };
  return [
    [
      zh ? "AI 测试范围" : "AI testing scope",
      zh
        ? "金额/经济规则、Sage、商城终端客户的用例编写和执行由人工负责；相关内部流程只覆盖范围内的行为。"
        : "Economic rules, Sage and commerce end-customer case design and execution are human-owned; related internal flows cover only in-scope behavior.",
    ],
    ...(d.exclusions ?? [])
      .filter((x) => names[x.category])
      .map((x) => [
        zh ? "人工接手范围" : "Human handoff scope",
        `${x.id} [${names[x.category]}] ${x.description} — ${x.reason}`,
      ]),
  ];
}
