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

New runs use profile 1.2 and results 1.4. Direct execution records actions/lifecycle and original tool evidence in the existing result file, with execution_mode=direct and execution_status=running/completed/interrupted. Scripted execution additionally uses native plan 2, receipt `wewo-qa-native-run/2` and archived code. Freeze the profile before execution; both modes bind to the exact case baseline, original inputs, profile and environment. Designer input keeps its design/suite-workbook hashes. For external Excel, manifest_sha256 binds execution-cases.json and case_workbook_sha256 is the SHA256 of compact JSON for the sorted [source_id, original-workbook-sha256] pairs; all source revisions are rechecked. No generated suite workbooks are required. Every target has a verified environment entry and build; the legacy single `run.environment` field mirrors the first target only. Environment details are read from `run.environments`.

Keep each finalized invocation immutable, including failed startup, interrupted checks and original results. Direct invocations use the existing `execution-results.<invocation-id>.json` record without a native receipt; see [direct execution](native-automation.md#direct-execution-without-a-test-script). Scripted receipts follow [the interruption and recovery rules](native-automation.md#repeats-and-repair). A judged result is a separate file; summaries and reports are derived views that may be regenerated. Historical profile 1.1/results 1.3 remain readable, but cannot initiate new execution. A changed deployment, scope or profile starts another run; preserve earlier runs and link their context in profile notes.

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
<qa-tool> render-execution-report <run>/execution-summary.json <manifest> --output <public-root>/test-execution-report.xlsx
```

The summary gathers **every** preserved invocation, validates original and canonical judged results, checks retry links and includes all selected case-targets. Later unmapped rows do not erase earlier execution. Earlier failure followed by pass in equivalent direct attempts or with equivalent test assets is `flaky`; changed assets without a documented test repair stay blocked. A legitimate test repair records the defect, preserved oracle and reset evidence; the final report retains earlier failure and code revisions. Do not relabel retries to bypass the stopping condition.

The renderer recomputes the summary and rejects stale or modified summaries. New per-invocation results cannot be rendered as the final report; use the complete run summary. A zero-execution run can still be summarized and reported, with the specific inputs needed next. Individual invocation evidence is never rewritten to contain synthetic merged attempts.

## Report and delivery

Report labels follow the case baseline output language. Human Excel reports include original/execution IDs, cell anchors and ready/blocked/excluded/context dispositions. Missing expectations remain blocked without synthetic assertions; selected input blockers prevent PASSED while independent valid cases may pass. Full means the supplied in-scope case inventory, not established requirement completeness. Sheets show summary, all selected case-targets, all planned assertions, evidence index, automation implementation, environment/readiness, preparation/cleanup and execution history. Assertion rows describe the latest effective result; history links preserve each invocation's full assertions, observations and any archived code. Direct rows leave code/runner fields empty and link their original execution record. Manual scope remains visible and is excluded only from the automatic gate.

Report the selected/executed/blocked/manual counts, evaluated/required assertions, environment/build, any test workspace, actionable failures and cleanup issues. Current gates are `PASSED`, `FAILED`, `INCOMPLETE` or `NO_AUTOMATABLE_CASES`; zero executed cases cannot pass. The legacy `NO_CODE_EXECUTION` gate remains only for historical results lacking either current execution mode, not for validated direct execution. Link existing native human reports when available. Keep raw records private under `.qa-state/` and export the workbook to the public artifact directory.

Validation checks structure, comparisons, provenance links and completeness. It cannot prove fabricated observations authentic or independently verify a visual judgment. Actual execution, truthful evidence and action/code/evidence inspection remain necessary; never edit the workbook to hide a gate failure.
