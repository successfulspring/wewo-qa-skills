# Single design and tester delivery

`qa-artifacts/<feature>/.qa-state/design.json` is the only authoritative design file, schema `3.0`. Sources, project, decisions, actual scope confirmation and review are stored once. The tree and cases share stable references. Extraction caches and automatic history are supporting evidence, not additional models to keep synchronized.

The public files are `requirement-clarifications.xlsx`, `test-points.xmind`, and `test-cases.full.xlsx`, `test-cases.regression.xlsx`, `test-cases.smoke.xlsx`. Executor adds its execution report. Keep requests, reading caches, pending imports, transactions and history under `.qa-state/`; keep original inputs at their authorized locations. Never commit company data, credentials or sessions to the plugin repository.

## Author the minimum meaningful data

Inspect only the needed definitions with `<qa-tool> inspect-design --schema list`, then `--schema design`, `source`, `question`, `test_point`, `test_case`, `assertion` or `runtime_requirement`. The maintained [schema](schemas/design.schema.json) is the exact field contract, not a testing-method prescription.

- `project` identifies the feature/version and actual targets; no universal platform is assumed. Choose output_language from the explicit preference, sustained conversation, then source language, defaulting to Chinese.
- `sources` preserve title, locator, authority/version, scope/read status and exact relevant `excerpts=[{anchor,content}]`. Read all included material; do not turn excerpt count into a coverage score. Source references use `SRC-001#anchor`. Supporting or historical material cannot silently establish a changed acceptance rule.
- `confirmation` contains the actual agreed scope, reply text, evidence_ref and recorded_at, plus business_summary: the plain-language understanding actually presented. New authoring requires that summary; a scope-only agreement does not establish business understanding. Historical baselines remain readable without invented confirmation. Reuse applicable real agreement. No synthesized answer, summary-event graph or semantic snapshot hash is required.
- `questions` have stable IDs, description, impact, source_refs, optional supported options, status, actual `answers=[{text,evidence_ref,recorded_at}]`, and a resolution when closed. Partial answers do not close a question. Retain earlier answers; add a new question for materially different wording. `point_refs` retain links after resolution. Optional `blocking=true` means the unanswered question prevents overall case design; a local unknown that permits known-scope draft design uses false or omits it. Any included unknown expectation still prevents final delivery and execution.
- `decisions` retain consequential confirmed interpretations with actual evidence_ref/response_text; link a question when applicable. Do not duplicate every rule as a decision. `exclusions` hold source-backed category/description/reason for the human handoff, without detailed excluded cases.
- `tree` is model-authored. Each node has id/title/children; structural kind/status and parent trace_refs may be filled mechanically. Leaves supply trace_refs and `verification={condition,action,expected}`; pending leaves supply question_refs and omit unknown expected. Root ID is TP-ROOT. No rule/unit ledger is required.
- `cases` provide stable IDs, title, priority/risk, suite_membership and suite_rationale, targets, preparation/data, steps, assertions, automation assessment and cleanup. A step names its assertion_refs. An assertion names one leaf in test_point_refs, its observation, targets, evidence and comparison; a pending assertion omits its check. Case source_refs/test_point_refs are derived from the authored assertions/tree by apply-design. A new non-pending assertion may omit the duplicate expected text when its referenced leaves share one authored expectation; the tool copies only that text. Explicit mismatches still fail; check/comparison, timing, target and evidence choices are never inferred. Existing assertion expectations do not change automatically when a shared rule changes.
- `runtime_requirements` describe needed access, data and tools without passwords/tokens. Sensitive requirements use secret-reference/authenticated-session; the Executor discovers actual bindings. In-scope manual cases remain in the inventory.

Create the first baseline from an authored private candidate (clarification stage can start without tree/cases), then apply coherent module updates by ID:

```text
<qa-tool> apply-design <state>/design.json --input <candidate.json>
<qa-tool> inspect-design <state>/design.json --case QA-LOGIN-001
<qa-tool> inspect-design <state>/design.json --point TP-LOGIN
<qa-tool> inspect-design --schema design_change
<qa-tool> apply-design <state>/design.json --changes <changes.json> --base-sha256 <current-file-hash>
```

changes.json is a non-empty array of operations; it is a transient request, not another baseline. For example:

```json
[
  {"op":"update","collection":"cases","id":"QA-LOGIN-001","value":{"title":"Valid account enters the member home"}}
]
```

Collections are sources, decisions, questions, exclusions, runtime_requirements, cases, assertions and tree. add supplies value with a new ID; update supplies id and only changed top-level fields in value (not id); remove supplies id and a concrete business reason. assertions also requires case_id. For tree additions supply parent_id (omit only when creating TP-ROOT); move uses id/parent_id and retains the subtree. Update children and case assertions through their own ID operations, never array replacement; remove a tree group only after its descendants are explicitly moved/removed. Update design accepts value with stage/project/confirmation/review; the three objects merge their top-level fields, while nested arrays/objects replace their named field. An empty array is an intentional replacement, not omission.

For first authoring of several cases with genuinely shared conditions, one cases/add may use values:[{id,title,steps,assertions,...},...] instead of value and an optional defaults object. The model may share authored priority/risk, suites/rationale, targets, requirements, preparation/data, automation, safety and scope review only where each case actually satisfies them; never use a blanket profile for unrelated UI/API checks. Each member overrides entire named fields. IDs, actions, assertions and source/point references cannot be defaults. The tool expands these values losslessly into ordinary cases before full validation; it does not generate scenarios, comparisons or decisions. This avoids a custom generator or repeating the same setup on every added case.

The merged candidate passes the same complete checks, human-edit protection, current-hash check and atomic publication as full input. All omitted cases, questions, assertions and branches stay. A changed final design becomes draft unless a real review is supplied; explicit finalization still requires all review findings and questions resolved. Store known unfinished modules and cross-module review work in existing review.findings, then resolve with actual conclusions instead of removing them. Batch related tree/step/assertion edits together so the resulting design is consistent. Shared-rule changes need every affected case reconciled; the tool does not infer business impact.

Full --input remains available for initial authoring/import reconciliation; subsequent full replacement also requires the current hash. Unlike --changes, omitted records in a full candidate are replacements, so use ID changes for ordinary updates. Retiring cases, assertions, tree nodes, targets or suite membership requires an actual business justification (remove reasons or --change-note); prior content is archived. Stable IDs and reply history remain protected. Schema 3.0 and the single design.json baseline are unchanged.

Changes invalidate the review. After actually reviewing the current candidate, add `--review-notes <authored-conclusion>` to apply-design. This records a conclusion, not proof of semantic completeness. A final candidate requires this review and no pending included expectations. Review notes can be supplied as a normal structured tool argument; quote shell text correctly.

## Clarify, design, then publish

Stage `clarification` needs sources, questions/exclusions and project information but no tree/cases/confirmation; cases and runtime requirements are empty. Stage `draft` needs actual overall scope confirmation and the authored tree/cases; local pending expectations remain linked. Stage `final` is the reviewed executable design. Do not change stage labels to bypass unanswered business questions.

```text
<qa-tool> build-deliverables <root> --stage clarification
<qa-tool> build-deliverables <root> --stage draft
<qa-tool> build-deliverables <root> --stage final
```

The operation snapshots one design, validates, renders and reads back the applicable files, then publishes them together. Publish at useful draft/final checkpoints, not after each authoring edit. Failed publication retains earlier outputs. The existing private performance record includes validation, XMind, case/clarification workbook, readback, layout and publication timings; these exclude model authoring and user wait. Inspect the layout report and representative normal/negative/pending/long-text content, including meaningful XMind branches. Hashes bind exported files and execution to one design revision; there is no context→points→manifest hash chain. Tool checks cannot establish exhaustive coverage or replace a real visual review.

## Human edits and later evidence

The clarification sheet shows five columns: ID, question (with useful optional choices), your reply, status and confirmed rule. The yellow reply column is editable and sits beside the question. Open questions appear first; earlier decisions can be expanded below. A short scope sheet retains the human-owned exclusions. Sources, impact, complete reply history and point/case links stay in the existing design and hidden workbook metadata, not extra tester-facing columns. Do not repeat internal source codes or boilerplate in authored questions. A confirmed rule states the adopted behavior, while the reply retains the person's original words.

Preserve question IDs and generated columns. Read literal edits with `import-clarification-workbook <state>/design.json`, interpret them against the original question, append the real reply/evidence and update affected design. An imported answer alone does not close a question or authorize an expected result. Retain answered and excluded questions with their history. The current runtime can read the previous 12-column clarification format 2.0 for a schema-3.0 design: import and reconcile its replies before regenerating format 3.0. This presentation migration does not migrate an older multi-file design. Never reword a question underneath an unprocessed reply.

All three case workbooks are editable views of the same case pool. By default show the business case columns and usage notes; internal assertion/automation/source sheets and technical columns remain hidden but preserved for lossless import and validation. Preserve IDs and template columns. Edit business fields, assertions, suite selection/rationale, automation assessments and runtime needs; generated module paths, summaries and source/review sheets are read-only. Row sorting does not change the design. Business formulas are rejected. Use `import-case-workbook <state>/design.json` to create `design.pending.json`; conflicting edits to the same shared field require reconciliation. Unchanged overlapping views never undo an edit.

Review imported edits and update affected tree expectations before applying the candidate. Existing exports are checked before application/re-export to prevent loss of unreviewed changes. Added materials go into the same sources list; preserve source versions and reply evidence. The model chooses affected cases; the tool does not infer business impact or approve development reports. Rebuild all views after the reviewed update.

## Migration and execution handoff

Preserve earlier 1.x/2.x directories intact. Use the matching earlier runtime to read their existing human edits; then author schema 3.0 in a separate directory, carrying forward applicable source/version evidence, actual confirmations/replies, stable IDs, authored hierarchy and case content. Reconcile any conflicting edits before migration. Do not retain a second live context/points/manifest alongside design.json or merely change a version label. Historical execution records remain with their original design.

Executor reads reviewed final design.json and the current editable views, resolves actual environment prerequisites and executes through suitable direct tools or existing scripts. Stable repeated scenarios may become reusable tests in an independent workspace; writing scripts is not a prerequisite. Handoff includes the whole artifact directory, including `.qa-state/`; no product source is required. Report observed results separately from generated design or reviewed expectations.
