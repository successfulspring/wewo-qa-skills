#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  VERSION,
  ValidationFailure,
  loadJson,
  writeJson,
  writeBytes,
  fileHash,
  artifactRoot,
  SUITES,
  workbookPath,
  uuid,
  operation,
  invalidate,
  DESIGN_SCHEMA,
  EXEC_SCHEMA,
  fail,
  schemaErrors,
  equal,
} from "./core.mjs";
import {
  validateManifestFile,
  validateProfileFile,
  validateResultsFile,
} from "./validation.mjs";
import {
  applyDesign,
  applyDesignChanges,
  designCounts,
  validateStructure,
} from "../../skills/wewo-qa-case-designer/scripts/design.mjs";
import {
  renderCaseWorkbooks,
  validateCaseWorkbooks,
  importCaseWorkbooks,
  readCaseWorkbook,
  renderClarification,
  validateClarification,
  importAnswers,
} from "../../skills/wewo-qa-case-designer/scripts/workbooks.mjs";
import {
  renderXmind,
  buildDelivery,
  validateDelivery,
} from "../../skills/wewo-qa-case-designer/scripts/xmind.mjs";
import { extractSource } from "../../skills/wewo-qa-case-designer/scripts/sources.mjs";
import {
  inputSchema,
  buildProfile,
  validateCaseInputs,
  isExternal,
  sourceWorkbookPaths,
  startDirect,
  recordDirect,
  finishDirect,
} from "../../skills/wewo-qa-case-executor/scripts/execution.mjs";
import {
  buildAssignment,
  readAssignment,
  approveProfile,
} from "../../skills/wewo-qa-case-executor/scripts/assignment.mjs";
import { execute } from "../../skills/wewo-qa-case-executor/scripts/native.mjs";
import {
  judge,
  aggregate,
  loadSummary,
  renderReport,
  aggregateTask,
  loadTaskSummary,
} from "../../skills/wewo-qa-case-executor/scripts/reports.mjs";

const commands = {
  "apply-design": [
    "design",
    "input=",
    "changes=",
    "base-sha256=",
    "review-notes=",
    "change-note=",
    "execution-only",
  ],
  "inspect-design": ["design?", "schema=", "case=", "point="],
  "build-deliverables": ["directory", "stage="],
  "extract-source": ["source", "source-id=", "output=", "excel-cells"],
  "render-clarification-workbook": ["design", "draft"],
  "import-clarification-workbook": ["design", "draft"],
  "validate-clarification-workbook": ["design", "draft"],
  "render-test-points-xmind": ["design", "output=", "format=", "draft"],
  "validate-design": ["design", "draft"],
  "render-case-workbook": ["manifest", "workbook=", "output=", "draft"],
  "import-case-workbook": ["manifest", "workbook=", "output=", "draft"],
  "validate-case-workbook": ["manifest", "workbook=", "output=", "draft"],
  "build-execution-plan": [
    "manifest",
    "suite=",
    "target+=",
    "output=",
    "questions-only",
  ],
  "read-execution-plan": [
    "manifest workbook",
    "suite=",
    "target+=",
    "questions-only",
  ],
  "confirm-execution": [
    "manifest profile",
    "plan=",
    "plan-sha256=",
    "authorization-ref=",
    "case+=",
  ],
  "prepare-execution-profile": ["manifest", "suite=", "target+=", "output="],
  "inspect-execution-input": ["", "schema="],
  "validate-execution-profile": ["profile manifest"],
  "validate-execution-results": ["results manifest"],
  "judge-execution-results": ["results manifest", "output="],
  "render-execution-report": ["results manifest", "output=", "plan="],
  "run-native-tests": ["manifest profile plan", "environment=", "timeout="],
  "summarize-execution": ["manifest profile", "output="],
  "start-direct-execution": ["manifest profile"],
  "record-direct-event": ["results manifest", "input=", "base-sha256="],
  "finish-direct-execution": ["results manifest", "interrupted", "reason="],
  "summarize-task": ["manifest profile", "output="],
  "validate-deliverables": ["directory", "draft"],
};
const output = (value) =>
  process.stdout.write(
    typeof value === "string"
      ? value + "\n"
      : JSON.stringify(value, null, 2) + "\n",
  );
const required = (o, k) => {
  if (!o[k]) throw new ValidationFailure(["--" + k + " is required"]);
  return o[k];
};
const resolved = (v) => path.resolve(v);
const wrote = (p) => output("WROTE: " + p);
const usage = () =>
  `Wewo QA artifact runtime\n\nUsage: node wewo-qa.mjs <command> [arguments]\n\nCommands:\n${Object.keys(
    commands,
  )
    .map((n) => "  " + n)
    .join("\n")}\n`;
export async function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && argv[0] === "--version") {
    output("wewo-qa " + VERSION);
    return 0;
  }
  if (!argv.length || ["-h", "--help", "help"].includes(argv[0])) {
    output(usage());
    return argv.length ? 0 : 2;
  }
  const command = argv.shift(),
    spec = commands[command];
  if (!spec) {
    process.stderr.write("ERROR: unknown command " + command + "\n" + usage());
    return 2;
  }
  try {
    if (argv.includes("--help") || argv.includes("-h")) {
      output(
        "Usage: node wewo-qa.mjs " +
          command +
          " " +
          spec[0] +
          " " +
          spec
            .slice(1)
            .map(
              (s) =>
                "[--" +
                s
                  .replace("+=", " <value> (repeatable)")
                  .replace("=", " <value>") +
                "]",
            )
            .join(" "),
      );
      return 0;
    }
    if (
      command === "inspect-design" &&
      argv.includes("--schema") &&
      (argv.at(-1) === "--schema" ||
        argv[argv.indexOf("--schema") + 1]?.startsWith("--"))
    )
      argv.splice(argv.indexOf("--schema") + 1, 0, "design");
    const options = Object.fromEntries(
        spec.slice(1).map((s) => [
          s.replace(/[+=]/gu, ""),
          {
            type: s.endsWith("=") ? "string" : "boolean",
            ...(s.includes("+=") ? { multiple: true } : {}),
          },
        ]),
      ),
      { values: o, positionals: args } = parseArgs({
        args: argv,
        options,
        allowPositionals: true,
        strict: true,
      }),
      pos = spec[0] ? spec[0].split(" ") : [],
      min = pos.filter((s) => !s.endsWith("?")).length;
    if (args.length < min || args.length > pos.length)
      throw new ValidationFailure(["expected " + spec[0]]);
    const draft = !!o.draft,
      p = args[0] ? resolved(args[0]) : null,
      q = args[1] ? resolved(args[1]) : null;
    const handler = async () => {
      switch (command) {
        case "apply-design": {
          if (Boolean(o.input) === Boolean(o.changes))
            throw new ValidationFailure([
              "choose exactly one of --input or --changes",
            ]);
          const options = {
            baseSha256: o["base-sha256"] ?? null,
            reviewNotes: o["review-notes"] ?? null,
            changeNote: o["change-note"] ?? null,
            executionOnly: !!o["execution-only"],
          };
          if (o.changes)
            output(
              await applyDesignChanges(
                p,
                loadJson(resolved(o.changes)),
                options,
              ),
            );
          else {
            await applyDesign(p, loadJson(resolved(o.input)), options);
            output("WROTE: " + p + "; sha256=" + fileHash(p));
          }
          break;
        }
        case "inspect-design":
          if ([o.schema, o.case, o.point].filter(Boolean).length > 1)
            throw new ValidationFailure([
              "choose one schema, case or point inspection",
            ]);
          if (o.schema) {
            const s = loadJson(DESIGN_SCHEMA);
            if (o.schema === "list")
              output(["design", ...Object.keys(s.$defs)]);
            else if (o.schema === "design")
              output(
                Object.fromEntries(
                  Object.entries(s).filter(([k]) => k !== "$defs"),
                ),
              );
            else if (s.$defs[o.schema]) output(s.$defs[o.schema]);
            else
              throw new ValidationFailure([
                "unknown schema definition; use --schema list",
              ]);
          } else {
            if (!p)
              throw new ValidationFailure(["supply design.json or --schema"]);
            const d = loadJson(p);
            validateStructure(d);
            if (o.case || o.point) {
              const nodes = [];
              const visit = (n) => {
                nodes.push(n);
                (n.children ?? []).forEach(visit);
              };
              if (d.tree) visit(d.tree);
              const item = o.case
                ? d.cases.find((c) => c.id === o.case)
                : nodes.find((n) => n.id === o.point);
              if (!item)
                throw new ValidationFailure(["unknown case or point ID"]);
              const ids = new Set();
              const collect = (n) => {
                ids.add(n.id);
                (n.children ?? []).forEach(collect);
              };
              if (o.point) collect(item);
              output({
                sha256: fileHash(p),
                item,
                ...(o.case
                  ? {
                      points: nodes.filter((n) =>
                        item.test_point_refs.includes(n.id),
                      ),
                    }
                  : {
                      case_ids: d.cases
                        .filter((c) =>
                          c.test_point_refs.some((id) => ids.has(id)),
                        )
                        .map((c) => c.id),
                    }),
              });
              break;
            }
            output({
              stage: d.stage,
              project: d.project,
              cases: d.cases.length,
              counts: designCounts(d),
              modules: (d.tree?.children ?? []).map((n) => ({
                id: n.id,
                title: n.title,
              })),
              review: d.review,
              questions: d.questions,
              sha256: fileHash(p),
            });
          }
          break;
        case "build-deliverables": {
          const result = await buildDelivery(p, required(o, "stage"));
          output({
            ...result,
            layout_review: undefined,
            layout_review_count: result.layout_review.length,
            layout_review_sample: result.layout_review.slice(0, 5),
          });
          break;
        }
        case "extract-source": {
          const out = resolved(required(o, "output")),
            r = await extractSource(p, required(o, "source-id"), out, {
              excelCells: !!o["excel-cells"],
            });
          writeJson(out, r);
          output(
            "WROTE: " +
              out +
              "; inventory=" +
              r.inventory_status +
              "; segments=" +
              r.segments.length,
          );
          break;
        }
        case "render-clarification-workbook":
          wrote(await renderClarification(p));
          break;
        case "import-clarification-workbook":
          output(await importAnswers(p));
          break;
        case "validate-clarification-workbook":
          await validateClarification(p);
          output(
            "OK: independent clarification workbook matches questions, replies and current cases",
          );
          break;
        case "render-test-points-xmind": {
          const d = loadJson(p);
          validateStructure(d, { final: !draft, requireTree: true });
          const out = o.output
            ? resolved(o.output)
            : path.join(artifactRoot(p), "test-points.xmind");
          if (out === p)
            throw new ValidationFailure([
              "XMind output must not overwrite a design baseline",
            ]);
          writeBytes(
            out,
            await renderXmind(d, o.format ?? "legacy", { draft }),
          );
          wrote(out);
          break;
        }
        case "validate-design": {
          const d = await validateManifestFile(p, { final: !draft });
          output("OK: " + p + " (" + d.cases.length + " cases)");
          break;
        }
        case "render-case-workbook":
          if (o.output || o.workbook)
            throw new ValidationFailure([
              "render exports the three canonical suite files; no single-workbook output",
            ]);
          for (const out of await renderCaseWorkbooks(p, { draft })) wrote(out);
          break;
        case "validate-case-workbook":
          await validateCaseWorkbooks(p, { draft });
          output("OK: all three Excel suite views match the reviewed manifest");
          break;
        case "import-case-workbook": {
          let candidate;
          if (o.workbook) {
            const manifest = await validateManifestFile(p, { final: false }),
              r = await readCaseWorkbook(resolved(o.workbook));
            if (r.digest !== fileHash(p) || !equal(r.original, manifest))
              throw new ValidationFailure(["stale workbook baseline"]);
            candidate = r.edited;
          } else candidate = await importCaseWorkbooks(p);
          const out = o.output
            ? resolved(o.output)
            : path.join(path.dirname(p), "design.pending.json");
          if (out === p || path.extname(out) !== ".json")
            throw new ValidationFailure([
              "import must write separate pending JSON state",
            ]);
          writeJson(out, candidate);
          output("WROTE: " + out + "; review=" + candidate.review.status);
          break;
        }
        case "build-execution-plan":
        case "read-execution-plan": {
          const m = await validateManifestFile(p);
          await validateCaseInputs(m, p);
          const fn = q ? readAssignment : buildAssignment;
          output(
            await fn(
              m,
              p,
              required(o, "suite"),
              required(o, "target"),
              q ?? resolved(required(o, "output")),
              { questionsOnly: !!o["questions-only"] },
            ),
          );
          break;
        }
        case "confirm-execution": {
          const { profile, manifest } = await validateProfileFile(q, p);
          const result = await approveProfile(
            manifest,
            p,
            profile,
            q,
            resolved(required(o, "plan")),
            required(o, "plan-sha256"),
            required(o, "authorization-ref"),
            o.case,
          );
          writeJson(q, result);
          output(result.approval);
          break;
        }
        case "prepare-execution-profile": {
          const out = resolved(required(o, "output"));
          if (fs.existsSync(out))
            throw new ValidationFailure([
              "execution profile already exists; reconcile discovery in place or use a new run directory",
            ]);
          const suite = required(o, "suite");
          if (!SUITES.includes(suite))
            throw new ValidationFailure(["invalid suite"]);
          const m = await validateManifestFile(p);
          await validateCaseInputs(m, p);
          const r = await buildProfile(m, p, out, suite, required(o, "target"));
          writeJson(out, r);
          wrote(out);
          output("MISSING: " + r.bindings.length + " runtime requirement(s)");
          break;
        }
        case "inspect-execution-input": {
          const s = inputSchema(),
            name = o.schema ?? "input";
          const value =
            name === "input"
              ? s
              : name === "project"
                ? s.properties.project
                : s.$defs[name];
          if (!value)
            throw new ValidationFailure([
              "unknown execution input schema definition",
            ]);
          output(value);
          break;
        }
        case "validate-execution-profile":
          await validateProfileFile(p, q);
          output("OK: execution profile");
          break;
        case "validate-execution-results":
          await validateResultsFile(p, q);
          output("OK: execution results");
          break;
        case "judge-execution-results": {
          const out = o.output
            ? resolved(o.output)
            : p.replace(/\.json$/u, ".judged.json");
          if (
            path.dirname(out) !== path.dirname(p) ||
            path.extname(out) !== ".json" ||
            out === p ||
            path.basename(out) === "execution-profile.json"
          )
            throw new ValidationFailure([
              "judged output must be a separate JSON file in the same run directory",
            ]);
          if (fs.existsSync(out))
            throw new ValidationFailure([
              "judged output already exists; choose another name to preserve evidence",
            ]);
          const d = loadJson(p);
          fail(
            schemaErrors(
              d,
              path.join(EXEC_SCHEMA, "execution-results.schema.json"),
            ),
          );
          const m = await validateManifestFile(q),
            candidate = judge(d, m, path.dirname(p)),
            temporary = path.join(
              path.dirname(p),
              ".judge-" + uuid() + ".json",
            );
          try {
            writeJson(temporary, candidate);
            await validateResultsFile(temporary, q);
            writeJson(out, candidate);
          } finally {
            fs.rmSync(temporary, { force: true });
            invalidate(temporary);
          }
          wrote(out);
          break;
        }
        case "run-native-tests":
          wrote(
            await execute(
              loadJson(resolved(args[2])),
              p,
              q,
              o.environment ? loadJson(resolved(o.environment)) : null,
              { timeout: o.timeout ? Number(o.timeout) : 600 },
            ),
          );
          break;
        case "start-direct-execution":
          wrote(await startDirect(p, q));
          break;
        case "record-direct-event":
          output(
            await recordDirect(p, q, loadJson(resolved(required(o, "input"))), {
              baseSha256: o["base-sha256"],
            }),
          );
          break;
        case "finish-direct-execution":
          wrote(
            await finishDirect(p, q, {
              interrupted: !!o.interrupted,
              reason: o.reason ?? "",
            }),
          );
          break;
        case "summarize-task": {
          const out = resolved(required(o, "output"));
          if (path.basename(out) !== "task-summary.json")
            throw new ValidationFailure([
              "task summary must be named task-summary.json",
            ]);
          const result = await aggregateTask(p, q);
          writeJson(out, {
            ...result.summary,
            profile_path: path
              .relative(path.dirname(out), q)
              .replaceAll("\\", "/"),
          });
          output({
            output: out,
            progress: result.summary.progress,
            remaining_pairs: result.summary.next.length,
            next_sample: result.summary.next.slice(0, 5),
          });
          break;
        }
        case "summarize-execution": {
          const out = o.output
            ? resolved(o.output)
            : path.join(path.dirname(q), "execution-summary.json");
          if (
            path.dirname(out) !== path.dirname(q) ||
            path.basename(out) !== "execution-summary.json"
          )
            throw new ValidationFailure([
              "summary belongs at execution-summary.json in the same run directory",
            ]);
          const { summary } = await aggregate(p, q);
          writeJson(out, summary);
          wrote(out);
          break;
        }
        case "render-execution-report": {
          const out = o.output
              ? resolved(o.output)
              : path.join(path.dirname(p), "test-execution-report.xlsx"),
            m = loadJson(q),
            inputs = isExternal(m)
              ? sourceWorkbookPaths(m, q)
              : SUITES.map((s) => workbookPath(q, s));
          if ([p, q, ...inputs].includes(out))
            throw new ValidationFailure([
              "report must not overwrite an execution or case baseline",
            ]);
          const incoming = loadJson(p);
          let data;
          if (incoming.format === "wewo-qa-task-summary/1")
            data = await loadTaskSummary(p, q);
          else if (incoming.format === "wewo-qa-run-summary/1")
            data = await loadSummary(p, q);
          else {
            data = await validateResultsFile(p, q);
            if (data.results.schema_version === "1.4")
              throw new ValidationFailure([
                "new runs require summarize-execution before final reporting; do not select only a favorable invocation",
              ]);
          }
          const plan = o.plan ? resolved(o.plan) : null;
          if (plan === out)
            throw new ValidationFailure([
              "report must not overwrite execution plan",
            ]);
          const assignment = plan
            ? await readAssignment(
                data.manifest,
                q,
                data.results.run.suite,
                data.results.run.targets,
                plan,
              )
            : null;
          writeBytes(
            out,
            await renderReport(data.results, data.manifest, {
              assignment,
              resultsDir: data.resultsDir ?? path.dirname(p),
              reportDir: path.dirname(out),
            }),
          );
          wrote(out);
          break;
        }
        case "validate-deliverables":
          await validateDelivery(p, { draft });
          output(
            "OK: clarification workbook, XMind and three Excel suite files; internal state is private",
          );
          break;
      }
    };
    if (command === "run-native-tests") await handler();
    else await operation(handler);
    return 0;
  } catch (e) {
    process.stderr.write("ERROR: " + e.message + "\n");
    return e.code?.startsWith?.("ERR_PARSE_ARGS") ? 2 : 1;
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exitCode = await main();
