---
name: wewo-qa-case-designer
description: Design and maintain tester-facing full, regression and smoke cases from requirement materials. Clarify the business, assess automation feasibility, publish execution routing and the original business tree in one XMind and three consistent case workbooks, and reconcile later answers or evidence. Does not require product source or execute tests.
---

# Wewo QA Case Designer

This file is a router. Read one phase file when its phase starts, finish the phase outputs, then read the next. Do not preload all references.

| Phase | Read | Produce | Do not proceed until |
| --- | --- | --- | --- |
| 0 Source | [company scope](../testing-scope.md), [source intake](references/source-intake.md) | source inventory, visual review, scope classification | included images/tables/structural segments are reviewed or unreadable; exclusions are recorded |
| 1 Clarify | [clarify](references/clarify.md), [shared rules](../automation-assessment.md) | business explanation, questions, actual confirmation | a real reply/evidence is recorded; no approval is inferred from silence |
| 2 Test basis | [test basis](references/test-basis.md); [project profiles](references/project-profiles.md) only when a project is named | operations, inventory, risk decisions, conditions, pending questions | every inventory item is disposed; every operation has decisions for its applicable risks; unknown expectations are pending |
| 3 Design | [test design](references/test-design.md), [assertion patterns](references/assertion-patterns.md) | tree, atomic leaves, cases, assertions, suites | every condition reaches a case-backed leaf; the tree exposes condition/role/state/entry branches; each case has one preparation and path; every module's core journey is smoke-covered |
| 4 Review | [shared assessment](../automation-assessment.md), [review](references/review.md), [assertion patterns](references/assertion-patterns.md) | high-risk adversarial checks, coverage conclusion, residual findings | no silent high-risk gap, no pending included expectation, every case is reproducible and judgeable |
| 5 Deliver | [artifact contract](references/artifact-contract.md), [native runtime](../runtime-tool.md) | design.json, XMind, full/regression/smoke Excel, clarification workbook | `build-deliverables` passes and displayed business text is readable. New designs use schema 3.9; 3.0–3.8 remain readable legacy. |

Use [design examples](references/design-examples.md) only when a concrete design choice is unclear. Use `inspect-design --schema list` and the specific schema definition needed; do not read the full design schema file.

## Global rules

- For existing tester-authored XMind or Excel submitted for feasibility or execution, route to Executor. Use Designer when asked to design, extend or reconcile business coverage. Read applicable PRDs and previous answers before asking questions.
- During review assess each supported case-target with the [shared rules](../automation-assessment.md). Store the assessment in the existing design, including the concrete reason and any special RT requirements. Keep only genuinely unknown routes unprepared. Reuse valid assessments when updating. Never access the live product, decide this run's assignment, or authorize execution.

- You own business understanding, risk and test-condition selection, scenario/data design, tree organization and suite choices. Tools extract materials, validate mechanical consistency and read/write artifacts. Passing a validator does not prove adequate business coverage.
- Apply company scope at clause level. Economic rules, Sage and commerce end-customer case design/execution are human-owned, including setup and cleanup. Preserve eligible internal behavior and deliver a concise excluded-scope handoff.
- Do not assume a feature, rule or expected result from a project name. Project profiles select risk prompts only.
- Do not impose fixed case counts, a one-to-one case/node mapping, or a mandatory row per condition family. Record conditions that can change an outcome.
- Organize output like an experienced tester's XMind: branch on the dimension that distinguishes sibling leaves (actor/role, entry point, state, field/aspect, data class, operation, failure/recovery, consumer). Five or more direct leaves under one node that differ by condition or aspect need intermediate branches; do not flatten a composite feature into `module → feature → leaf`.
- Author one case per reproducible scenario. Several leaves may share a case only when preparation, path and continuous observation are the same. Split when preparation, role/account, success-versus-failure/retry, isolated reset or observation timing differs, or when a case would span more than two operations. Smoke must cover each module's core journey, not only one global minimum path.
- Unknown expectations become pending questions; they are not deleted or marked not-applicable because the requirement omitted the answer.
- Maintain only `.qa-state/design.json` as authoritative design data. Do not create parallel context, point or manifest baselines.
- For replies, Excel edits or later documents, import the literal human changes first, reconcile affected rules and consumers, preserve unchanged IDs, and regenerate all views at handoff. A development report does not approve a changed business expectation.

## Delivery sequence

After phase 1 confirmation, author the source/operation/condition basis first, then the tree and cases. Use coherent module batches, not a tool call per case. Publish one XMind with execution routing first, questions and notes when needed, and the original business tree last. Derive routing automatically from the shared case and target assessments. Keep the authored tree organized by business behavior. Publish this XMind, the three Excel suites and the clarification workbook together at useful draft/final checkpoints. Drafts are non-executable. Final delivery needs resolved included expectations, no known unfinished coverage work and an actual whole-scope review; execution additionally needs Executor preparation.

When assessing generation efficiency, distinguish reading, business design, authoring/rework, artifact generation and user-wait time. Compare effective scenarios and valid expectations against the original sources and applicable human cases; fewer rows or faster output alone is not improvement.
