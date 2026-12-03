# Test engineering decisions

Use this guide during design and review. It provides decision criteria, not a checklist that must be copied into every rule. Select applicable techniques with the model; detailed decision/state tables are useful working material when they clarify a real interaction, not mandatory artifacts.

## Establish the test mission

Define the agreed feature/version and affected existing behavior. Identify important journeys, changed/shared rules, objects and dependencies. Consider failure impact, exposure, change reach and applicable defect history to prioritize depth; do not fabricate numerical risk scores. Company exclusions apply even to important business risks.

The full suite covers this agreed scope. It does not imply coverage of every company system or all conceivable combinations. When historical rules or affected-system material are missing, disclose the regression limitation and ask a specific question if it changes the expected behavior.

## From rules and risks to test conditions

Identify conditions that can change an outcome: actors/ownership, initial states, operations and entry points, input classes, collection membership, relationships, sequencing and dependent consumers. Trace normal, alternative and relevant failure paths through the business journey. Use the original sources and confirmed project knowledge, rather than existing generated cases, as the inventory.

Work through the business modules, completing each module's shortest successful journey and relevant alternative/failure scenarios before moving on. Reconcile shared rules and cross-module effects afterwards. Read FAQ entries, prototype annotations and restrictions as behavioral evidence; assign them to their business topic rather than mirroring document headings. Before delivery, check every in-scope topic against the original material; a missing topic needs design or an explicit unresolved question, not silent omission. Continue in batches when needed instead of truncating scope to fit one response.

Distinguish explicit requirements, confirmed existing contracts, justified consequences of those contracts and experience-based risk hypotheses. A possible failure suggests investigation; it does not establish a feature, a rejection policy or an error message. If an actual operation has an unknown expected outcome, record a pending question and continue known scenarios. Do not label it inapplicable because the requirement omitted the answer.

Use historical cases/defects only after checking version, scope and authority. Reuse their reasoning patterns, but re-establish expected results from applicable evidence; an old pending question may already have an answer, and a detailed human expectation may still be unsupported. An implementation report that says a feature is missing does not cancel the confirmed acceptance expectation.

## Select techniques where they add value

| Business characteristic | Useful design work |
| --- | --- |
| Inputs with different accepted/rejected behavior | Equivalence classes with representative data and observable outcomes; distinguish missing, invalid and permitted exceptional values. |
| A confirmed number, length, count or time limit | Values below/on/above the actual boundary, with confirmed inclusivity, units and precision. No invented thresholds. |
| Several conditions jointly determine an outcome | Preserve the actual AND/OR, exceptions and condition scope. For required factors, use scenarios that distinguish each factor's effect, not only all-satisfied and all-unsatisfied data; justify infeasible combinations. A complete table over missing factors is still incomplete. See [combined conditions](design-examples.md#combined-conditions) when this interaction exists. |
| State-dependent events | Allowed and denied transitions, initial-state preparation, resulting state and protected invariants. Include sequence/repeat effects where relevant. |
| Roles, ownership or data scope | Permitted and denied operations, cross-object access and visibility, with actual authorization rules. |
| Collections or aggregation | Empty/single/multiple members, mixed eligibility, overlaps, identity mapping, order and boundary records as applicable. Equal counts do not establish equal membership. |
| Copying or cloning | Supported value types and structures, retained/cleared associations, new identity and source/copy independence according to the contract. |
| Writes, asynchronous work or changing context | Relevant cancellation, failed/partial completion, repeated actions, recovery and stale/interleaved results. Confirm the expected preservation/recovery behavior. |
| Cross-object effects | Trigger, shared identity, before/after observations and invariants for each affected consumer; include supported failure/rollback behavior. |

Do not apply every row to every feature or enumerate unrelated Cartesian products. A simple rule needs a simple design. Known interacting factors need explicit scenarios; pairwise sampling alone does not prove those interactions. Security/data isolation, reliability, compatibility, usability, accessibility and performance deserve test conditions when the actual target, requirements and risk warrant them, not as universal extra scope.

After individual rules, check their relevant interactions:

| Trigger in the requirement | Cross-check to perform |
| --- | --- |
| A rule applies through several write paths or a feature has several entry points | Separate shared rules from entry-specific defaults, carried/cleared associations, eligibility and effects. Verify each applicable create, edit, clone or other supported path with data that exposes a bypass or wrong binding; the same button label does not prove the same contract. Shared data may be reused, but distinct paths must remain reproducible. See [entry points](design-examples.md#entry-points) for this distinction. |
| A page stages changes before a separate submission | Identify what each stage may change: page display, temporary selection, persistent objects and linked objects. Observe required changes and protected state before submission, at submission-time rechecks and after completion. Test documented cancellation/rejection at its actual stage; do not assume that a scan, selection or success hint is the business commit. See [staged changes](design-examples.md#staged-changes). |
| An operation can fail and has a supported recovery path | Observe the state immediately after failure, then follow the documented retry, correction, cancellation or undo path. Check the required recovery result and protected state, including duplicate or partial records where relevant. |
| Objects have identity, uniqueness or repeated operations | Distinguish the same object repeated from different objects with equal display values. Check the stated uniqueness scope, associations and repeated-submission behavior; use different actors/contexts when they can expose incorrect identity binding. |

These interactions apply only to supported, in-scope behavior. They do not establish new import/undo/retry features, uniqueness rules or idempotency guarantees. Where a relevant outcome is unknown, preserve known actions and link a question. Read only the matching section of the fictional examples above; borrow the reasoning, not their product rules or a fixed tree shape. Incorporate scenarios into the existing tree/cases; no separate interaction ledger is required.

## Author the tree and executable cases

Choose a business hierarchy that helps a tester navigate. For a stateful lifecycle, states can group entry conditions, permitted/denied actions, transitions and outcomes. For queries or input/output behavior, group by operations, decisive conditions and results; do not invent a state machine. Share common conditions in parents. Do not prescribe a fixed depth or eliminate every single-child branch; each level should contribute meaning. Titles should be short enough to scan and their visible path should identify condition, trigger and result. Notes hold detailed provenance and setup.

Design the tree independently of the case list. When many sibling titles repeat an entry point, actor or state, consider moving that shared condition into a parent and branching on the remaining meaningful choices. For example, a copy operation can branch by entry point, then success/cancellation/rejection, then independent results; use that shape only where those distinctions exist. Do not turn every case title into a sibling merely because cases are stored as rows.

Each leaf represents one independently judgeable outcome with rule references and `verification={condition, action, expected}`. Different conditions or operations may need distinct leaves even if expected text matches. A uniform invariant over a collection can be one leaf when it verifies the complete relevant identity/value mapping; independently observable associations, state changes and numeric effects remain separate.

First choose the behavior to exercise: actor, starting state, data, action and relevant sequence. Then separately decide what observations prove it correct: required visible or persisted results, affected consumers, and what must remain unchanged. Select these from the contract, not from whichever assertion is easiest to implement. A success message alone cannot prove a required new identity, saved value or association; equal totals cannot prove equal membership. This is a reasoning sequence, not another document or confirmation stage.

Build cases around those reproducible scenarios. Include concrete data or unambiguous selection criteria, preparation, ordered actions, completion/settlement condition, observation location and cleanup. Bind each required result to the step that observes it, identifying the same subject in before/after checks. Avoid “normal result”, unspecified waits and invented messages. A case can cover several independently judged outcomes in a coherent journey; distinct setup or action paths need separately reproducible cases. Missing observation access is an execution prerequisite to resolve, not a reason to drop the acceptance result. Do not combine unrelated pages, input paths or device matrices into one case merely to reduce counts. Shared setup is reusable; independently reproducible scenarios retain separate IDs. Choose smoke by a short demonstrable core journey, not by hiding many checks inside a few cases.

Choose data that can expose the relevant failure: a populated source association can reveal failure to clear it, while an empty-only sample cannot; different creation/update ordering can reveal the wrong sort key. When the contract requires preserving optional values, populated and empty representatives may both be needed. Do not extend a contract that specifies only one of those states. Check transient/intermediate states while they are observable, before switching context or continuing an operation that removes them. Give meaningful step-specific expectations instead of repeating generic completion/evidence text and deferring every assertion to a final check.

For pending business expectations, preserve known data/actions, link a question, and omit the unknown expected value and executable comparator. Unknown business rules are different from runtime prerequisites. For known numeric assertions use explicit units/tolerances; economic checks remain excluded. UI expectations require UI observations; interface-defined acceptance uses the interface. A backend setup/check cannot silently replace the promised UI result.

## Select full, regression and smoke

All designed in-scope cases belong to full. Choose regression from changed behavior, affected dependencies, shared contracts, critical established journeys and applicable historical defects. Include high-value negative/permission/state scenarios where they protect against plausible regressions. Choose smoke to establish core entry/flow/data availability and prerequisites for meaningful further testing, with manageable execution cost.

Maintain smoke ⊆ regression ⊆ full. Use the same case IDs, steps and assertions across views. `suite_rationale` explains the actual reason for inclusion, including relevant impact/risk or smoke purpose. Priority alone is insufficient: P0 does not automatically mean smoke. Do not impose fixed suite/negative-case percentages or case-count floors/caps. If no meaningful subset exists, explain an empty suite; it is not a passing execution gate.

## Review the design, then record the conclusion

Review original material and confirmed decisions (using verified reading caches when unchanged), including clauses outside the techniques emphasized above. Check whether each obligation has an adequate scenario and observable result; challenge overbroad “not applicable” decisions. On updates, follow changed shared rules to every affected entry point, state and consumer, then reconcile the whole scope before finalizing. Explain reduced case/assertion/suite coverage against changed requirements or verified duplication; equal counts alone do not prove preservation. For important behaviors, propose a plausible wrong result and identify the data, observation step and assertion that would expose it. For example, correct rows with an outdated count require a count observation; a generic “list correct” check is insufficient. If nothing would detect the error, repair the gap or record the missing business decision. This reasoning is not evidence that a product defect exists or was executed; Designer does not run exploratory product tests.

Review the visible tree for meaningful grouping and all cases for data/setup, steps, observation, oracle consistency and suite rationale. Keep findings only when they explain an actual gap or repair. Record a concise review conclusion including residual limitations in the existing design; software verifies its presence and disposition, not its truth.

For Skill maintenance comparisons, freeze source versions, applicable replies and exclusions; keep model/tool conditions comparable. Generate independently before revealing human cases or held-out faults. Compare condition/action/outcome coverage as covered, partial, missing, conflicting, unsupported or excluded; human expectations also need valid business evidence. Track harmful omissions, wrong expectations, duplication, executability and reviewer effort. A case repeatedly used to tune the Skill is a regression example, not independent evidence of generalization; include a previously unused requirement before claiming broader improvement. Actual fault detection needs authorized execution with evidence and a healthy control. Counts, tree depth, source links and passing tool tests do not measure exhaustive business coverage.
