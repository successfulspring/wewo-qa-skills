# Single design and tester delivery

`qa-artifacts/<feature>/.qa-state/design.json` is the only authoritative design file, schema `3.0`. Sources, project, decisions, actual scope confirmation and review are stored once. The tree and cases share stable references. Extraction caches and automatic history are supporting evidence, not additional models to keep synchronized.

The public files are `requirement-clarifications.xlsx`, `test-points.xmind`, and `test-cases.full.xlsx`, `test-cases.regression.xlsx`, `test-cases.smoke.xlsx`. Executor adds its execution report. Keep requests, reading caches, pending imports, transactions and history under `.qa-state/`; keep original inputs at their authorized locations. Never commit company data, credentials or sessions to the plugin repository.

## Author the minimum meaningful data

Inspect only the needed definitions with `<qa-tool> inspect-design --schema list`, then `--schema design`, `source`, `question`, `test_point`, `test_case`, `assertion` or `runtime_requirement`. The maintained [schema](schemas/design.schema.json) is the exact field contract, not a testing-method prescription.

- `project` identifies the feature/version and actual targets; no universal platform is assumed. Choose output_language from the explicit preference, sustained conversation, then source language, defaulting to Chinese.
- `sources` preserve title, locator, authority/version, scope/read status and exact relevant `excerpts=[{anchor,content}]`. Read all included material; do not turn excerpt count into a coverage score. Source references use `SRC-001#anchor`. Supporting or historical material cannot silently establish a changed acceptance rule.
- `confirmation` contains the actual agreed scope, reply text, evidence_ref and recorded_at. Reuse applicable real agreement. No synthesized answer, summary-event graph or semantic snapshot hash is required.
- `questions` have stable IDs, description, impact, source_refs, optional supported options, status, actual `answers=[{text,evidence_ref,recorded_at}]`, and a resolution when closed. Partial answers do not close a question. Retain earlier answers; add a new question for materially different wording. `point_refs` retain links after resolution. Optional `blocking=true` means the unanswered question prevents overall case design; a local unknown that permits known-scope draft design uses false or omits it. Any included unknown expectation still prevents final delivery and execution.
- `decisions` retain consequential confirmed interpretations with actual evidence_ref/response_text; link a question when applicable. Do not duplicate every rule as a decision. `exclusions` hold source-backed category/description/reason for the human handoff, without detailed excluded cases.
- `tree` is model-authored. Each node has id/title/children; structural kind/status and parent trace_refs may be filled mechanically. Leaves supply trace_refs and `verification={condition,action,expected}`; pending leaves supply question_refs and omit unknown expected. Root ID is TP-ROOT. No rule/unit ledger is required.
- `cases` provide stable IDs, title, priority/risk, suite_membership and suite_rationale, targets, preparation/data, steps, assertions, automation assessment and cleanup. A step names its assertion_refs. An assertion names one leaf in test_point_refs, its observation, targets, evidence and comparison; a pending assertion omits its check. Case source_refs/test_point_refs are derived from the authored assertions/tree by apply-design. Numeric values, comparison units and criteria must agree with the business outcome.
- `runtime_requirements` describe needed access, data and tools without passwords/tokens. Sensitive requirements use secret-reference/authenticated-session; the Executor discovers actual bindings. In-scope manual cases remain in the inventory.

Author a complete candidate in a private working JSON file, then apply it atomically:

```text
<qa-tool> apply-design <state>/design.json --input <candidate.json>
<qa-tool> apply-design <state>/design.json --input <candidate.json> --base-sha256 <current-file-hash>
```

The first command is for a new design; subsequent updates require the current hash printed by apply/inspect. Stable IDs are explicit; preserve unchanged IDs, including when moving tree branches. Missing cases are not interpreted as updates to keep automatically: a full candidate replaces the design. Retiring a case requires `--change-note` and actual business justification; prior content is archived. Schema 3.0 rejects the old multi-file protocol.

Changes invalidate the review. After actually reviewing the current candidate, add `--review-notes <authored-conclusion>` to apply-design. This records a conclusion, not proof of semantic completeness. A final candidate requires this review and no pending included expectations. Review notes can be supplied as a normal structured tool argument; quote shell text correctly.

## Clarify, design, then publish

Stage `clarification` needs sources, questions/exclusions and project information but no tree/cases/confirmation; cases and runtime requirements are empty. Stage `draft` needs actual overall scope confirmation and the authored tree/cases; local pending expectations remain linked. Stage `final` is the reviewed executable design. Do not change stage labels to bypass unanswered business questions.

```text
<qa-tool> build-deliverables <root> --stage clarification
<qa-tool> build-deliverables <root> --stage draft
<qa-tool> build-deliverables <root> --stage final
```

The operation snapshots one design, validates, renders and reads back the applicable files, then publishes them together. Failed publication retains earlier outputs. Inspect the layout report and representative normal/negative/pending/long-text content, including meaningful XMind branches. Hashes bind exported files and execution to one design revision; there is no context→points→manifest hash chain. Tool checks cannot establish exhaustive coverage or replace a real visual review.

## Human edits and later evidence

The clarification sheet shows five columns: ID, question (with useful optional choices), your reply, status and confirmed rule. The yellow reply column is editable and sits beside the question. Open questions appear first; earlier decisions can be expanded below. A short scope sheet retains the human-owned exclusions. Sources, impact, complete reply history and point/case links stay in the existing design and hidden workbook metadata, not extra tester-facing columns. Do not repeat internal source codes or boilerplate in authored questions. A confirmed rule states the adopted behavior, while the reply retains the person's original words.

Preserve question IDs and generated columns. Read literal edits with `import-clarification-workbook <state>/design.json`, interpret them against the original question, append the real reply/evidence and update affected design. An imported answer alone does not close a question or authorize an expected result. Retain answered and excluded questions with their history. The current runtime can read the previous 12-column clarification format 2.0 for a schema-3.0 design: import and reconcile its replies before regenerating format 3.0. This presentation migration does not migrate an older multi-file design. Never reword a question underneath an unprocessed reply.

All three case workbooks are editable views of the same case pool. Preserve IDs and template columns. Edit business fields, assertions, suite selection/rationale, automation assessments and runtime needs; generated module paths, summaries and source/review sheets are read-only. Row sorting does not change the design. Business formulas are rejected. Use `import-case-workbook <state>/design.json` to create `design.pending.json`; conflicting edits to the same shared field require reconciliation. Unchanged overlapping views never undo an edit.

Review imported edits and update affected tree expectations before applying the candidate. Existing exports are checked before application/re-export to prevent loss of unreviewed changes. Added materials go into the same sources list; preserve source versions and reply evidence. The model chooses affected cases; the tool does not infer business impact or approve development reports. Rebuild all views after the reviewed update.

## Migration and execution handoff

Preserve earlier 1.x/2.x directories intact. Use the matching earlier runtime to read their existing human edits; then author schema 3.0 in a separate directory, carrying forward applicable source/version evidence, actual confirmations/replies, stable IDs, authored hierarchy and case content. Reconcile any conflicting edits before migration. Do not retain a second live context/points/manifest alongside design.json or merely change a version label. Historical execution records remain with their original design.

Executor reads reviewed final design.json and the current editable views, resolves actual environment prerequisites and executes through suitable direct tools or existing scripts. Stable repeated scenarios may become reusable tests in an independent workspace; writing scripts is not a prerequisite. Handoff includes the whole artifact directory, including `.qa-state/`; no product source is required. Report observed results separately from generated design or reviewed expectations.
