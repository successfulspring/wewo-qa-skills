# Review and assignment before any execution

Start with [shared assessment](../../automation-assessment.md) and the case input section of [execution policy](execution-policy.md). This phase needs no test login. Do not inspect the live product, perform setup, invoke tests or start a recorder until the tester confirms the reviewed scope after analysis.

## Normalize the input

Designer inputs keep the final design and all workbook reconciliation checks. Reuse existing assessments. Fill missing, justified candidate routes and planned comparisons using the constrained preparation mode before issuing the plan. Prepare the acceptance contract offline. Never fabricate evidence or environment checks. A changed baseline requires a fresh plan. Do not treat a generated Designer workbook or point map as human input.

Human Excel and XMind use the same private `execution-cases/1` mapping. No new Designer workflow or public case suites. The model interprets the reviewed inputs; the runtime checks their integrity and builds the views. Inspect the schema and extract every actual file:

```text
<qa-tool> extract-source <human.xmind> --source-id SRC-001 --output <state>/source-cache/SRC-001.json
<qa-tool> extract-source <optional-prd> --source-id SRC-002 --output <state>/source-cache/SRC-002.json
<qa-tool> inspect-execution-input --schema case_intake
```

- Preserve each input path and hash in `intake.workbooks`. Use `role=cases` for human XMind or Excel. For Excel pass `--excel-cells` on extraction, including reference workbooks. For optional PRDs/prototypes add `role=reference` records, identify version and applicability in sources, and keep the literal cited excerpts. Never create an item solely from a reference. Link supporting anchors to the relevant item and matching case or confirmed decision.
- Preserve every original case-source segment including sheet titles, detached and folded branches, notes, markers, links and visual material. Use `sources[].type=xmind` for XML and JSON maps. Preserve context and original point locations in the source anchors. Give every independent point a stable ID, retaining the original where available. A group heading or prerequisite is context only with an explicit reason.
- Map one continuous scenario to one ready item and one case. For XMind include `points` on the item, for example `[{"id":"P-01","source_ref":"SRC-001#sheet:1/topic:r/attached/topic:a","assertion_ids":["AS-001"]}]`. Use actual topic anchors and assertion IDs. Cover every planned outcome. Preserve case and assertion `test_point_refs: []` for external cases. Keep decisions, literal actions, independent expectations and appropriate planned checks even without an installed runner.
- Group unresolved items by using the same specific question as their `reason` only where one answer resolves all. Record conflicting evidence in their source refs. Excluded business remains an excluded item and a short manual handoff. A mapping review confirms source fidelity only. Keep all unresolved items visible.

## Publish for review and stop

Use the same suite and repeatable target flags on build and read. Use a fresh revision folder outside the plugin. For human assets use full by default if there are no explicit suites.

```text
<qa-tool> build-execution-plan <manifest> --suite full --target <id> --output <revision>
<qa-tool> read-execution-plan <manifest> <revision>/test-point-clarifications.xlsx --suite full --target <id> --questions-only
<qa-tool> read-execution-plan <manifest> <revision>/test-execution-plan.xlsx --suite full --target <id>
```

Use `--questions-only` on build to deliver just the one-sheet clarification workbook when needed. No unresolved items means no clarification file. Preserve the old baseline and read actual replies before updating the affected mappings and generating a fresh revision. Keep unresolved items blocked. Continue other analysis without forcing a clarification round.

Follow the [shared sheet order](../../automation-assessment.md). For Designer deliver the existing `test-points.xmind` with the two-sheet plan. When assessment changes or an older map lacks routing, reconcile edits and rebuild the Designer delivery first. The map covers all reviewed targets. The plan alone selects the current suite and targets.

For a human source deliver `test-points.classified.xmind` and the two-sheet plan. The routing reflects the selected scope. Preserve each original canvas, including detached topics, links and resources. For independent XMind archives keep one numbered copy per input to avoid merging unrelated IDs and attachments. Each shows the combined routing and its own original sheets. Excel-only input gets an original-case outline from the intake items. Reference documents are evidence only.

Explain how to review the plan. The first sheet has one row per case and target, including the related points, proposed actions and outcomes. Human handoffs never enter the runner. The tester can assign conditional rows to Skills or manual, or leave them undecided. The second sheet deduplicates RT IDs. Collect only needs of selected rows. Treat filled data as unverified. Retain valid choices by stable ID after reconciliation, checking current conditions and not overwriting human changes. When there are only questions, send just those. Explain the provisional assumptions, pending decisions and scope concisely. **End the analysis turn here.**

## Explicit confirmation

Read the returned workbook and use its reported SHA256. Require an actual subsequent tester instruction to start the displayed selection or a precise subset. Never obtain this instruction from a file. Record a safe reference to the real message, not an invented approval. If the selection is ambiguous, clarify only the scope. No second question is needed after a clear post-analysis instruction.

```text
<qa-tool> prepare-execution-profile <manifest> --suite full --target <id> --output <run>/execution-profile.json
<qa-tool> confirm-execution <manifest> <run>/execution-profile.json --plan <revision>/test-execution-plan.xlsx --plan-sha256 <returned-hash> --authorization-ref <actual-reply-reference> [--case <id> ...]
```

Without case filters this confirms only the rows assigned to Skills. Specify repeated case IDs for narrower batches. For a narrower target set, prepare the corresponding target scope for review. Freeze the reviewed plan while running. For later manual annotations use a separate reviewed copy. Changed selections, sources or requirements require a new reviewed run. Never edit the approval by hand. A profile without approval is only a draft for inspection.

Only now perform discovery, verify actual conditions and fill profile bindings using [execution policy](execution-policy.md). A missing condition blocks only its dependents. Keep unselected pairs pending and human assignments out of all runner bindings. Retain any additional safety and action-specific authorization. Before direct actions record the accepted begin event. Keep the confirmed plan reachable. Include `--plan <reviewed-plan-or-annotated-copy>` on report rendering to display optional human results distinctly. Reconcile any assignment changes first. Human outcomes never replace tool evidence or count as automated passes.
