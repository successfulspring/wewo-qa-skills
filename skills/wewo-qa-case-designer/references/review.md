# Review the design

Read when: conditions, tree, cases and assertions exist for a module or the whole scope. Read [assertion patterns](assertion-patterns.md) for the high-risk areas being reviewed.

Outputs: concrete review findings and the final conclusion in the existing design; no separate checklist artifact.

Do not proceed to final until: no high-risk obligation is silently missing; no included expectation is pending; every case can be reproduced and judged; no unsupported expectation or unreadable artifact remains.

Next: [artifact contract](artifact-contract.md) when the reviewed design is ready to export.

## What to challenge

Review the original materials and applicable replies, not only case titles. For each meaningful obligation, use the actual data, action and observation to distinguish a plausible wrong result. For each high-risk condition, state what wrong behavior the linked leaf would detect. For each case, state what wrong behavior its data, action and observation would detect.

Check each clause of a shared expectation against every referring scenario. A guarantee for one object or operation does not extend to another merely because they share a broader rule. Repair missing or partial paths, unsupported outcomes and cases that cannot be reproduced.

For collections and counts, check the count and the member identity, not only "list correct". For state changes, check before/after and protected fields. For permissions, distinguish invisible, visible-but-not-actionable and interface denial. For clone/copy, check value types, attachments, associations, new identity and source/copy independence. For asynchronous work, check loading, failure, retry and stale responses.

For any visible surface, check the fields, columns, status values and counts individually; "the record displays normally" must not hide a wrong field or count. For a non-transitioning action, check state, handler, history, counts and related records stay unchanged, including repeat click and dialog cancel. For any operation using a template, configuration, catalog item or version selected earlier, check what happens when it changes between open and submit.

Use [assertion patterns](assertion-patterns.md) as the completeness checklist for each covered risk decision. Ask what exact data, action and observation would fail if that pattern were implemented incorrectly. If no answer exists, repair the condition or record a pending question; do not mark the risk covered by a generic title.

For schema 3.9, review the shape like a tester using the XMind. Open each module and check whether a named branch exposes the field/aspect, actor/role, state, entry point, failure/retry path and consumer result. Five or more direct leaves under one node across different operations or condition families need intermediate branches; keep a flat group only when the feature truly has one aspect, with a resolved `structure` finding explaining why. A three-level tree on a substantial feature is a review failure, not a shortcut, and a 40+ leaf design still at four levels needs either more branches or a resolved structure explanation.

Review every case for one preparation and one continuous path. Split cases that mix success with cancel/failure/retry/duplicate, need different accounts/roles or isolated reset, observe across different surfaces/timings, span more than two operations, or carry more than five leaves. A coherent create-and-observe case is still valid; a create→list→detail→clone journey is not one case. Also check that every module with full coverage has at least one core-journey smoke case; a missing module smoke case needs a resolved `structure` finding with a real reason, not a count quota.

For schema 3.5+, review every broad leaf flagged by the atomicity gate. A leaf must verify one independently judgeable result. For schema 3.7+, a condition may point to multiple leaves only when they share the same expected result; multiple distinct expected outcomes require splitting the condition or a resolved atomicity finding. For schema 3.8+, check that every covered risk has pattern decisions for its applicable assertion patterns; a single condition cannot satisfy cancel/fail/retry/duplicate or copy/attachment/history/version by label. If the title contains a generic word such as complete/all/normal/correct/consistent and the leaf has multiple conditions or multiple expected clauses, split it or record a resolved `atomicity` finding explaining why it is one outcome. A resolved finding is not permission to hide fields, counts, permissions or state changes in one generic leaf.

## Coverage conclusion

Record findings with stable IDs in the existing design. A completed module is not a complete full suite. Check the visible tree with its textual tree and real case content. Do not create a parallel checklist. Structure findings are exceptions that must explain a deliberate shape; they are not a routine waiver for flat groups, bundled cases or missing module smoke.

Mechanical condition/leaf/case binding proves traceability, not that the data and action can exercise the condition. The semantic gate is the review above plus a multi-requirement benchmark: freeze source versions, replies, exclusions, model and tool conditions; compare coverage, unsupported expectations, executability and reviewer effort; use a previously unused requirement before claiming generalization.
