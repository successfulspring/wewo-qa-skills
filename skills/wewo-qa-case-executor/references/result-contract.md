# Execution results and complete run reporting

## Outputs and versions

```text
qa-artifacts/<artifact-slug>/
|-- test-execution-report.xlsx
`-- .qa-state/runs/<run-id>/
    |-- execution-profile.json
    |-- native-plan.json                 # scripted mode only
    |-- execution-results.<invocation-id>.json
    |-- execution-results.<invocation-id>.judged.json
    |-- execution-summary.json
    `-- native/<invocation-id>/          # scripted mode only
        |-- receipt.json
        |-- assets/
        |-- report.xml or report.json
        |-- observations.jsonl
        `-- logs and attachments
```

New runs use profile 1.2 and results 1.4. Direct execution records actions/lifecycle and original tool evidence in the existing result file, with execution_mode=direct and execution_status=running/completed/interrupted. Scripted execution additionally uses native plan 2, receipt `wewo-qa-native-run/2` and archived code. Freeze the profile before execution; both modes bind to the exact case baseline, original inputs, profile and environment. Designer input keeps its design/suite-workbook hashes. For external Excel, XMind and reference inputs, manifest_sha256 binds execution-cases.json and case_workbook_sha256 is the SHA256 of compact JSON for the sorted [source_id, original-workbook-sha256] pairs; all source revisions are rechecked. No generated suite workbooks are required. Every executed target has a verified environment entry and build; the legacy single `run.environment` field mirrors the first target only. Environment details are read from `run.environments`.

The direct recorder fingerprints all original case inputs at start and rejects any changed bytes during incremental updates; start/finalization still perform full semantic input validation. Keep each finalized invocation immutable, including failed startup, interrupted checks and original results. Direct invocations use the existing `execution-results.<invocation-id>.json` record without a native receipt; see [direct execution](native-automation.md#direct-execution-without-a-test-script). Scripted receipts follow [the interruption and recovery rules](native-automation.md#repeats-and-repair). A judged result is a separate file; summaries and reports are derived views that may be regenerated. Historical profile 1.1/results 1.3 remain readable, but cannot initiate new execution. A changed deployment, scope or profile starts another run; preserve earlier runs and link their context in profile notes.

## Assertions and lifecycle

The required assertion set equals manifest `case.assertions` filtered by target. After execution starts, include every planned assertion even when a failure interrupts later steps. Each entry retains assertion ID, description, original expected value, actual observation, status, observations and evidence references.

- Evaluated assertions need original observed values and existing, hashed evidence of all required types. Follow [observation evidence](native-automation.md).
- `not-evaluated` requires a reason. A zero-attempt blocked/manual pair may omit assertions; the report still lists its planned checks as unchecked.
- Both direct tool observations and runner lifecycle events preserve actual environment identity, preparation and cleanup. Unverified environment or preparation leaves business checks unevaluated; failed cleanup prevents an overall pass while preserving any valid business findings.
- Direct cases link reviewed steps and lifecycle checks to original tool evidence; scripted cases map to their native test, route, code asset and receipt. Neither a tool operation nor a runner exit code alone proves success; skipped steps/tests and incomplete observations remain incomplete.
- Unmapped native report tests and nonzero exits without an attributable mapped failure block passing case results, including after judging. Preserve valid assertion observations and demonstrated business failures; unexpected tests are execution-scope problems, not additional confirmed business cases.

`passed` requires every planned assertion, required action evidence and lifecycle check, plus the native outcome when using scripts to pass. `failed` requires a demonstrated mismatch with the frozen expectation and failure evidence. `blocked` identifies missing prerequisites, tool/test errors, incomplete evidence or unresolved expectations. `not-run` requires zero attempts and a concrete reason. Classify the cause from evidence; a tool error is not proof of a product defect.

## Review and aggregate

Native collection derives deterministic verdicts immediately; direct results use the same observation comparisons and validation. For checks requiring objective evidence review, inspect the original attachments, create the canonical `execution-results.<invocation-id>.judged.json` copy, and fill only supported judgments/actuals/statuses as described in [observation evidence](native-automation.md). Preserve IDs, checks, observations and original results. Deterministic judging can also write this separate copy; it refuses to overwrite an existing file.

```text
<qa-tool> judge-execution-results <run>/execution-results.<invocation-id>.json <manifest>
<qa-tool> validate-execution-results <run>/execution-results.<invocation-id>.judged.json <manifest>
<qa-tool> summarize-execution <manifest> <run>/execution-profile.json
<qa-tool> render-execution-report <run>/execution-summary.json <manifest> --plan <reviewed-plan> --output <public-root>/test-execution-report.xlsx
```

The summary gathers **every** preserved invocation, validates original and canonical judged results, checks retry links and includes all selected case-targets. Later unmapped rows do not erase earlier execution. Earlier failure followed by pass in equivalent direct attempts or with equivalent test assets is `flaky`; changed assets without a documented test repair stay blocked. A legitimate test repair records the defect, preserved oracle and reset evidence; the final report retains earlier failure and code revisions. Do not relabel retries to bypass the stopping condition.

The renderer recomputes the summary and rejects stale or modified summaries. New per-invocation results cannot be rendered as the final report; use the complete run summary. A zero-execution run can still be summarized and reported, with the specific inputs needed next. Individual invocation evidence is never rewritten to contain synthetic merged attempts.

## Task progress, report and delivery

Use summarize-task for one user testing task that spans compatible batches:

```text
<qa-tool> summarize-task <manifest> <current-run>/execution-profile.json --output <state>/task-summary.json
<qa-tool> render-execution-report <state>/task-summary.json <manifest> --plan <reviewed-plan> --output <public-root>/test-execution-report.xlsx
```

The task summary discovers sibling runs and validates every compatible invocation. It joins only equal case/input fingerprints, suite/target scope and deployed entry/build identity. Other runs are explicitly listed separately, never counted as current passes. Re-run the command after new evidence; stale or edited summaries are rejected. It retains earlier failure/pass history, includes cases never attempted and returns remaining case-targets and their last recorded step. This is a derived view of the preserved runs, not another editable source of truth. A last step is a resume hint, not authorization to skip preparation or replay a consequential mutation.

Pass `--plan <reviewed-workbook>` to render distinct tester outcomes. Preserve original point IDs and per-point check results. No human entry can promote automated results. Deliver one updated workbook with exactly two visible sheets: Execution Results and Issues. Count business cases once, combining their selected target outcomes; partial completion never counts as passed. Include all selected cases and unresolved external items with original IDs. Put attempted/problem cases first; fold never-started rows for readability while retaining their counts and an expandable complete inventory. Show project/suite, environment/build, execution times, attempted/passed/failed/partial/blocked/not-run counts at the top. Explain actual business behavior and the missing action/access/data in ordinary language. Link useful original evidence; keep hashes, detailed comparisons, readiness, receipts and attempts in the internal records. Group issues by an established common cause when evidence supports it; never merge distinct failures merely because they share a generic message.

Valid demonstrated failures remain failures even when later checks or cleanup are incomplete. Cleanup problems and unstable outcomes remain visible. The report cannot claim that unchecked or excluded scope passed. Human Excel coverage is limited to supplied cases. Preserve original records across report regeneration; do not create a separate public workbook/HTML/ZIP for each batch unless requested. Keep test scripts in their independent workspace.

Record available elapsed time and actual host usage in existing task notes. Clearly distinguish wall time, active execution, tool observations and billable model usage; a count of saved images is not a token measurement. Compare equivalent business checks and evidence requirements before claiming an efficiency gain.
