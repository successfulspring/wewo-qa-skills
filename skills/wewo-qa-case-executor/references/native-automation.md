# Direct execution, reusable automation and evidence

Both routes require the [confirmed assignment](assignment.md) before starting. Limit actions to approved pairs and check readiness before each case. No script invocation or direct action is allowed during analysis.

Use the direct section for AI-driven tool execution. Read workspace/runner sections only when running reusable test code. The original-observation and comparison rules apply to both modes; neither a tool action nor a runner success replaces business assertions.

## Direct execution without a test script

Use the recorder to maintain the existing result format; do not repeatedly hand-assemble full result files or create a custom recorder per task.

```text
<qa-tool> start-direct-execution <manifest> <run>/execution-profile.json
<qa-tool> record-direct-event <results> <manifest> --input <event.json> [--base-sha256 <current-hash>]
<qa-tool> finish-direct-execution <results> <manifest> [--interrupted --reason <actual-reason>]
```

The start command returns the unique running result path and includes every selected case-target. Before a case's business actions, send a begin event with kind, case_id, target_id and actual tool; carry authorization_ref for consequential cases and rerun for an authorized repeated attempt. The recorder checks readiness and copies the frozen steps/assertion identities. A running record may be continued after interruption of the chat while the same profile remains applicable; finalized records are immutable.

Events may be a JSON array from one actual tool batch. Every event names case_id and target_id. An observe event contains tool, subject, location, captured_at and the original non-sensitive raw output. Optional step (or steps) links the actual reviewed action(s); optional lifecycle supplies phase/status/detail and environment entry/build; optional assertions supplies [{id,pointer,phase}] where pointer selects the original /raw value and phase is before or after. A capture may support multiple checks of that same subject/moment. Do not fill raw with expected values. The recorder chooses collision-safe file names, hashes and references; labels differing only by case cannot overwrite each other on Windows.

Preserve environment, preparation and cleanup observations in that order. Verify preparation before business actions; observe required results before cleanup. A passing case needs every reviewed action. A failed/interrupted case retains all planned assertions and only the actions actually performed. For screenshots or other required evidence, send attachment with type, original local path, description and assertion_ids. The recorder copies immutable bytes; it does not take screenshots or operate the product. Keep event inputs/private captures under .qa-state and never include credentials.

For evidence-review checks, inspect original evidence and provide the observation's judgment={status,reason}; deterministic checks need no model verdict. Missing before/after values or a missing visual judgment remain unchecked. note events can record observed and blocker in plain business language. Finish recomputes comparisons and enforces the existing evidence/environment/lifecycle validation. It never manufactures missing observations. Finished complete cases retain their outcome when the user pauses a batch; unfinished cases stay incomplete. An unfinished invocation cannot silently disappear from aggregation.

Another attempt uses a new invocation and evidence files. Its begin event's rerun links previous_results_sha256 to the latest original file, kind=repeat|retry, reason and reset_note. Allow one controlled diagnostic retry, never loop until green or relabel retries as repeats. Failure/pass history remains inconsistent. Changing the same case from direct tools to a reusable runner starts another preserved run. Previously authored 1.4 direct records remain valid inputs; new work uses the recorder.

## Workspace and implementation

Check authorized existing test assets before replaying a case interactively. Reuse an existing script when its steps, assertions, evidence and cleanup match the reviewed case on the verified target. For new stable scenarios with repeated execution in this or later runs, reuse an authorized test workspace or create a persistent `qa-automation/<artifact-id>/` workspace beside `qa-artifacts/`. It need not be a Git repository or contain product source. Keep tests, helpers, dependency manifests/locks and test-only configuration there. Do not put scripts among tester-facing deliverables or require a workspace for direct execution.

Select a mature runner from actual target/control needs and available tooling. Reuse existing suitable infrastructure. Inspect live UI and supplied interface documentation for real operations/locators. An interface contract is not product source. Use deterministic waits, isolated data and cleanup. Existing fixtures/helpers are useful only when their behavior preserves the current case.

Map each case-target to one native test ID and every required assertion. One coherent journey may check multiple leaves; a final success message cannot replace independent business checks. Keep the expected values frozen.

## Plan and runtime binding

Native plan 2 uses `workspace`, `runner`, explicit `argv`, `manifest_sha256`, `profile_sha256`, `report_format` and `bindings`. Each binding has case_id, target_id, asset, asset_sha256, test_id, route, assertion_ids and `review` describing the actual step/assertion walkthrough. `support_files` archives local helpers, runner configuration and dependency locks used by the entry assets, with path and SHA256. Scope these assets to the authorized workspace. Preserve source paths in the archived tree.

The actual route must match the reviewed candidate surface. Native report collection supports JUnit XML and Playwright JSON. Resolve test IDs from real discovery/report output; JUnit uses classname::name and Playwright uses suite/spec titles with [projectName]. Additional runners need an appropriate established reporter/adapter preserving the same evidence, not a fabricated report.

Limit runner selection to the mapped tests. Any native report test ID outside the plan blocks a pass, even if that extra test passed. A nonzero runner exit without a mapped native failure also blocks a pass. Preserve valid business observations and demonstrated mismatches while reporting these execution problems; judging the results again must not remove them.

Use collection/list mode to inspect test IDs before running business steps. Execute focused checks, full runs and repair verification through `run-native-tests`; they all belong to the preserved invocation history. Do not run an unrecorded business trial and report only the later successful attempt.

The runner receives `WEWO_QA_PROFILE_FILE` pointing to the frozen profile. Generated tests read their target's verified entry/build and safe bindings from that profile. Record the actual target entry/build in the lifecycle record and check it against the profile; do not merely label results with an unrelated environment JSON.

```text
<qa-tool> run-native-tests <manifest> <run>/execution-profile.json <run>/native-plan.json
```

The command expands {report}, {output_dir}, {observations}; it sets WEWO_QA_RUN_ID, WEWO_QA_REPORT_FILE and WEWO_QA_OBSERVATIONS_FILE. argv is an argument array, never a composed shell command. Credentials are obtained through approved references/session setup, never command arguments.

## Original observations

Each assertion JSONL event has run_id, case_id, target_id, test_id, assertion_id, attempt=1, phase=before/after, subject, location, captured_at and the actual value. Emit values observed from the deployed system, not copied expectations or seed data. `number-delta` and `unchanged` require exactly one before and one after event with the same subject/location. Other comparators, including `equals` and `evidence-review`, require exactly one after event; an extra before event makes the comparison invalid. Capture other diagnostic state in separate attachments.

A lifecycle event uses `event="lifecycle"`, the same run/case/target/test identity, phase=environment/preparation/cleanup and status=passed/failed/not-required, detail and captured_at. Environment events additionally contain the actual entry and build. Cleanup not-required needs a concrete reason; failed cleanup stays visible. Preserve real event order and capture evidence before cleanup. The collector carries these into results and checks them independently of business comparisons. Missing or failed conditions cannot be repaired by changing result prose.

Attachments carry type/path/description, are relative to the invocation directory and must exist there. Keep native HTML reports where supported. Tests emit each available assertion before applying a failing framework assertion, so the original mismatch survives an early stop. Subsequent unperformed checks remain unchecked.

## Repeats and repair

Disable hidden runner retries. Before launching tests, the runtime persists a receipt with `status=running` and no final outcome, then finalizes it with the preserved outcomes; finalized invocations are immutable. A caught interruption records `status=interrupted`, its exception type, available evidence and incomplete results without permitting a pass, before propagating the interruption. A hard process exit can leave an unfinished receipt or invocation directory: missing or unfinished receipts block further execution and aggregation. Verify that the runner has stopped and recover only trustworthy original evidence; never delete the attempt or invent completion metadata. If recovery is unavailable, retain this run and begin a new run with its interruption linked in the notes.

Repeating a mapped pair requires `rerun` on that binding: previous_receipt_sha256, kind (repeat/retry/test-repair), reason and reset_note. The previous hash identifies its latest actual attempt in this run. State why rerunning is warranted and how the same initial state was restored. Test-repair additionally documents the test defect and why the change preserves the frozen oracle.

Use one controlled retry to diagnose a transient outcome; do not loop until passing. A changed deployment/profile begins another run, linked in its notes to the earlier run. A legitimate script repair preserves the old code/observations and records the new code; it is not evidence of a product fix.

`summarize-execution` gathers all invocation results for the run and rejects missing history. Unexplained fail/pass changes remain incomplete or flaky. Equivalent passing/failing runs are flaky; documented test repairs remain visible even when the current tests pass. Only actual new-version execution can verify a product repair.


## Observation integrity and review

Record real tool execution, never synthesize expected values as observations. Tool availability, valid case design and a matching JSON file are separate facts. Run the original business steps on the required surface, wait for the specified observable timing, and inspect the correct subject/location on the selected test build. Interface cases preserve actual responses; UI cases preserve the required UI evidence. Preparation responses alone cannot prove a subsequent business outcome.

## Direct tool observations

For every evaluated assertion and each direct action/lifecycle evidence reference, preserve the relevant original output in this run's evidence directory using `schemas/ui-observation.schema.json`. Reuse an original capture when it genuinely supports multiple checks; do not create duplicates merely to satisfy a count:

```json
{
  "format": "wewo-qa-ui-observation/1",
  "run_id": "run-001", "case_id": "TC-001", "target_id": "target-001",
  "attempt": 1, "subject": "test-record-identifier",
  "location": "business-visible quantity field",
  "captured_at": "2026-10-08T10:00:00+08:00",
  "tool": "actual-ui-tool-name",
  "raw": {"value": "original output returned by that tool"}
}
```

`raw` is the original tool result, which may be an object, list or text. The example shape is illustrative: do not add a fabricated `value` field to make a pointer resolve. Preserve original output; if it contains secrets, obtain a narrowly scoped non-sensitive observation from the UI instead. If the needed value is available only in pixels, preserve the actual screenshot and relevant original tool response, and use a previously designed evidence-review check. A frozen deterministic check whose observation route cannot be resolved is blocked and returned to Designer; do not change its method during execution.

If screenshot, rendered text and DOM/accessibility observations conflict, inspect the current settled UI and preserve the conflicting evidence. Do not select the favorable representation. Resolve whether the captures describe different moments/subjects; if the required timing or observation cannot be established, leave the affected check unevaluated with a blocker.

Evidence entries have id, `type=tool-output`, local path, description and exact file `sha256`. All other evidence files also have SHA256. Each evaluated result assertion has `observations` with `attempt`, `phase=after` (plus before for delta/unchanged), `evidence_id`, and JSON Pointer under `/raw`. Link these IDs in `evidence_refs` alongside the assertion's required screenshots or other evidence. Compare values from original output, not the agent's prose.

`actual` is the last attempt's observed text, or JSON serialization for a non-text value. For before/after checks it is a sorted-key JSON object containing `after` and `before`; the runtime requires it to agree with preserved values. Every controlled attempt has its own observations. Preserve matching subject/location, the same field pointer, and chronological before/after timestamps. Evaluated assertions require observations for all recorded attempts; interrupted missing checks remain not-evaluated with reasons.

Deterministic kinds are recomputed during result validation. An assertion is passed only if every recorded attempt passed; otherwise its aggregate is failed. A case with both complete passing and failing attempts is flaky, even if its last attempt passed. For `evidence-review`, include `judgments=[{attempt,status,reason}]` in attempt order; reasons tie actual pixels/text to frozen objective criteria. These judgments remain agent assessments in the original records linked from the concise report. They must not replace a deterministic comparator.

Hashes and metadata reject accidental changes, stale runs, mismatched subjects and inconsistent declarations. They cannot prove a fabricated tool result authentic, prove the stated check timing was actually awaited, or independently verify a visual judgment. Truthful UI execution and inspection are still required. Missing tool/data/access/evidence causes blocking or unchecked coverage; an observed product mismatch cannot be hidden as a tool blocker.

## Native test observations

`wewo-qa-native-observation/1` additionally links its original runner-produced JSONL line to an immutable native-run receipt. The validator checks receipt/profile/manifest, exact test mapping, native report status, archived executable asset hashes, observed value, subject/time and report/log hashes. `run-native-tests` creates these records from actual process execution; do not fabricate UI wrapper records to represent generated code. Native report adapters are described in the native report adapters above.

## Complete objective evidence review

Keep the original invocation result. For an `evidence-review` assertion with all planned observations and required attachments present, inspect each attachment and compare it with the frozen objective criteria. In the canonical `execution-results.<invocation-id>.judged.json` copy, provide `judgments` with attempt, passed/failed status and a substantive reason tied to the observed pixels/text. Set the assertion's actual value from its preserved observation, its supported status, and remove the prior unevaluated reason. Do not create new observed values or alter evidence hashes to obtain a pass.

Recompute case status from all assertion and native/lifecycle outcomes: remaining unchecked assertions or invalid lifecycle keep it blocked; demonstrated mismatches make it failed; only a complete valid pass can pass. Validate this copy before summarizing. When evidence is insufficient, retain the original blocked result and explain the missing check. A deterministic check remains deterministic even if a visual route would be easier.
