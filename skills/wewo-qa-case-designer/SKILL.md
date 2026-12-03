---
name: wewo-qa-case-designer
description: Design and maintain tester-facing full, regression and smoke cases from requirement materials. Clarify the business, author a business-organized XMind and three consistent case workbooks, and reconcile later answers or evidence. Does not require product source or execute tests.
---

# Wewo QA Case Designer

The model owns business understanding, risk/test-condition selection, scenario/data design, tree organization and suite choices. Tools extract materials, validate mechanical consistency and read/write artifacts. Passing a validator does not prove adequate business coverage.

Read [company scope](../testing-scope.md). Economic rules, Sage and commerce end-customer case design/execution are human-owned, including setup and cleanup. Split mixed requirements; preserve eligible internal behavior and a concise excluded-scope handoff. If everything is excluded, deliver that handoff without inventing cases.

## Understand and clarify

Read the authorized materials completely using [source intake](references/source-intake.md). Explain actors, objects, starting conditions, actions, observable results, exceptions and dependencies. Separate confirmed rules, reported implementation and risk hypotheses. Neither product source nor a deployed implementation is required.

Before drafting cases, explain the business in the conversation: actors and objects, a normal journey, decisive conditions and state changes, exceptions, and effects on other modules. Use concrete business language. A version/scope list alone is not this explanation. Present conflicting main-flow rules and high-impact questions together; obtain or reuse an applicable confirmation of that actual explanation. Store the presented explanation in confirmation.business_summary and the literal reply/evidence in the existing confirmation. Do not fabricate approval from silence or ask the tester to choose methods, depth or counts.

Then generate the known case draft and collect remaining local questions together in the existing simple clarification workbook. Keep unknown outcomes pending. Apply replies to affected rules/cases, preserving unchanged IDs; ask again only for new material conflicts. Do not require a separate approval document, method matrix or repeated whole-scope confirmation. This sequence is understanding → concentrated business confirmation → draft with remaining questions → reconciliation.

Write clarification questions for the person who knows the business. Give a concrete situation and ask one independently answerable decision, using their object and action names. Split unrelated decisions; reuse one answer across affected scenarios instead of asking once per test point. Check the supplied materials and previous replies before asking. Offer short plausible alternatives only when helpful, clearly as choices to confirm, with free-text answers allowed; omit generic placeholders. Keep source codes, case IDs and internal approval terminology out of the question. Preserve the person's reply literally and summarize the adopted rule in plain language; a partial or undecided answer stays open. Review questions for readability as well as missing information.

## Design and review

Use [test engineering decisions](references/test-design.md). Establish the whole agreed scope from the original materials, then author coherent modules and reconcile shared rules and cross-module effects. While working in batches, retain known unfinished modules/coverage checks as open review.findings in the same design; resolve them after actually completing the work. A completed module is not a complete full suite. Select regression by change impact, dependencies, risks and applicable defect history, then smoke by core business availability and readiness for further testing. Keep smoke ⊆ regression ⊆ full, common IDs and identical content, with a specific selection rationale.

Author the tree independently of the case rows. Share meaningful common conditions in parents; let business differences determine branch depth. Leaves describe independently judgeable outcomes. Choose scenarios first, then design the observations that prove their required results and protected state. Cases provide reproducible preparation/data, ordered actions, observation timing/locations, explicit outcomes and cleanup. Unknown expectations link questions and have no executable comparator. Assess automation after designing coverage; UI expectations retain UI evidence. Define what proves each business outcome here; discover actual accounts, locators, devices and access in Executor. Assign targets and evidence to each result, never copy the case-wide union to every assertion. Use deterministic comparisons for exact values, membership and state; reserve evidence-review for genuinely visual or semantic judgments. Case-level prerequisites apply to every check; target- or assertion-specific prerequisites belong only at that scope.

Review again from the original materials and risks. Challenge omitted conditions, unsupported oracles, duplicates, generic steps and misplaced observation timing. Record one concise actual review conclusion and residual limitations. Do not create mandatory method matrices or repeated confirmation ledgers.

## Deliver and update

Use [the single-design contract](references/artifact-contract.md) and the [native runtime](../runtime-tool.md). Maintain only `.qa-state/design.json` as authoritative design data. It contains shared project/source/decision information, questions and actual replies, the authored tree, cases and execution prerequisites. Do not create separate context, point and manifest baselines.

After business confirmation, write the initial design with the bundled tool, then submit coherent ID-based changes using the existing apply-design command. Reuse verified reading caches and applicable answers; inspect only affected records and schema definitions. Do not create a task-specific generator to reproduce the tool's merge, reference or export mechanics. The model still authors scenarios, tree branches, business criteria and suite choices.

Publish XMind, full/regression/smoke Excel and the clarification XLSX together at useful draft/final delivery points, not after every module edit. Reuse the tool's readback/consistency validation and perform representative visual inspection; correct an observed problem rather than reimplementing the exporters. Drafts remain non-executable. Final delivery needs resolved included expectations, no known unfinished coverage work and an actual whole-scope review; there is no separate XMind approval.

For replies, Excel edits or later documents, import literal human changes first. Determine affected rules and all dependent scenarios, preserve unchanged IDs, revise the same design and regenerate all views at handoff. Omitted records remain unchanged; remove only explicitly justified scope or verified duplication, preserving distinct inputs, entry paths and expected outcomes. A development report does not approve a changed business expectation; omission from a later document does not retire an earlier rule. Reconfirm only materially changed scope/main flows lacking applicable agreement. The tool archives previous revisions automatically. Handoff to Executor includes the entire artifact directory.

When assessing generation efficiency, distinguish reading, business design, authoring/rework, artifact generation and user-wait time using available timestamps. File-output timings do not measure the whole task or token billing. Compare effective scenarios and valid expectations against the original sources and applicable human cases; fewer rows or faster output alone is not improvement.
