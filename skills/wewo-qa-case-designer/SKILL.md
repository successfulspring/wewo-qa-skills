---
name: wewo-qa-case-designer
description: Design and maintain tester-facing full, regression and smoke cases from requirement materials. Clarify the business, author a business-organized XMind and three consistent case workbooks, and reconcile later answers or evidence. Does not require product source or execute tests.
---

# Wewo QA Case Designer

The model owns business understanding, risk/test-condition selection, scenario/data design, tree organization and suite choices. Tools extract materials, validate mechanical consistency and read/write artifacts. Passing a validator does not prove adequate business coverage.

Read [company scope](../testing-scope.md). Economic rules, Sage and commerce end-customer case design/execution are human-owned, including setup and cleanup. Split mixed requirements; preserve eligible internal behavior and a concise excluded-scope handoff. If everything is excluded, deliver that handoff without inventing cases.

## Understand and clarify

Read the authorized materials completely using [source intake](references/source-intake.md). Explain actors, objects, starting conditions, actions, observable results, exceptions and dependencies. Separate confirmed rules, reported implementation and risk hypotheses. Neither product source nor a deployed implementation is required.

Present the business understanding and independent clarification XLSX. Reuse actual applicable scope/main-flow confirmation; otherwise obtain it before designing the case deliverables. Preserve real replies and their evidence references. Local unknown results remain pending while known design proceeds. Do not ask the tester to select methods, tree depth or case counts.

Write clarification questions for the person who knows the business. Give a concrete situation and ask one independently answerable decision, using their object and action names. Split unrelated decisions; reuse one answer across affected scenarios instead of asking once per test point. Check the supplied materials and previous replies before asking. Offer short plausible alternatives only when helpful, clearly as choices to confirm, with free-text answers allowed; omit generic placeholders. Keep source codes, case IDs and internal approval terminology out of the question. Preserve the person's reply literally and summarize the adopted rule in plain language; a partial or undecided answer stays open. Review questions for readability as well as missing information.

## Design and review

Use [test engineering decisions](references/test-design.md). Work through the business modules and their applicable interactions, then reconcile shared rules and cross-module effects. Design the agreed full scope first; select regression by change impact, dependencies, risks and applicable defect history, then smoke by core business availability and readiness for further testing. Keep smoke ⊆ regression ⊆ full, common IDs and identical content, with a specific selection rationale.

Author the tree independently of the case rows. Share meaningful common conditions in parents; let business differences determine branch depth. Leaves describe independently judgeable outcomes. Choose scenarios first, then design the observations that prove their required results and protected state. Cases provide reproducible preparation/data, ordered actions, observation timing/locations, explicit outcomes and cleanup. Unknown expectations link questions and have no executable comparator. Assess automation after designing coverage; UI expectations retain UI evidence.

Review again from the original materials and risks. Challenge omitted conditions, unsupported oracles, duplicates, generic steps and misplaced observation timing. Record one concise actual review conclusion and residual limitations. Do not create mandatory method matrices or repeated confirmation ledgers.

## Deliver and update

Use [the single-design contract](references/artifact-contract.md) and the [native runtime](../runtime-tool.md). Maintain only `.qa-state/design.json` as authoritative design data. It contains shared project/source/decision information, questions and actual replies, the authored tree, cases and execution prerequisites. Do not create separate context, point and manifest baselines.

After scope confirmation, complete known design and deliver XMind, full/regression/smoke Excel and the updated clarification XLSX together. Drafts remain non-executable. Final delivery needs resolved included expectations and an actual review; there is no separate XMind approval.

For replies, Excel edits or later documents, import literal human changes first. Determine the affected behavior from the new evidence, preserve unchanged IDs, revise the same design and regenerate all views. A development report does not approve a changed business expectation; omission from a later document does not retire an earlier rule. Reconfirm only materially changed scope/main flows lacking applicable agreement. The tool archives previous revisions automatically. Handoff to Executor includes the entire artifact directory.
