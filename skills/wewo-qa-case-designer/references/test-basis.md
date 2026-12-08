# Build the test basis

Read when: source intake and visual review are sufficiently complete, and before authoring conditions, leaves or cases. Read [project profiles](project-profiles.md) only when the requirement names a company project.

Outputs: source inventory, operation inventory, risk decisions, condition ledger, and pending questions for unknown expectations.

Do not proceed until: every inventory item has a disposition; every operation has decisions for its applicable risks; every known condition links to an operation and inventory item; unknown expectations are pending, not omitted.

Next: [test design](test-design.md).

## Source inventory

Record facts that can change a test: text rules, tables, images, fields, columns, controls, states, actions, exceptions and downstream consumers. Every included image/table/structural segment needs a reviewed inventory item with its asset reference. A one-line image summary is not a visual review.

A visible surface is a set of independently observable facts, not one "display correct" item. Inventory each field, column, status value, count and row aspect with its value rule, empty/placeholder behavior and any protected neighboring state. A prototype that shows five fields supports five observable outcomes; do not collapse them into one object-level item.

For included Markdown/text documents in schema 3.6, inventory every level-2 section as an item with `kind:"section"` and the section line anchor. Give each section a disposition: covered by conditions, pending with a question, or not-applicable with a concrete reason. Background, goals, scope and acceptance headings may be not-applicable, but they cannot silently disappear.

Each item has a stable `INV-*` ID, exact content, source refs, optional asset ref, review status and disposition. `covered` items link to conditions; `pending` items link to open questions; `not-applicable` items give a concrete reason. Apply [company scope](../../testing-scope.md) at item level before designing cases.

## Operation inventory

Group the inventory into operations with actors, entry points, object, states, data, collections, failures and consumers. Use these as prompts, not requirements. Every operation needs at least one condition eventually.

Classify each action as state-changing or non-transitioning. A visible action that does not advance state still has protected effects: the object state, handler/owner, history, counts and related records should remain unchanged unless the requirement says otherwise. Repeated clicks, confirmation dialogs and cancel behavior belong to that action's conditions.

## Risk decisions

Declare the applicable set in `operation.risk_profile`. `failure` and `authorization` are always required. Add the other risks only when the operation actually exposes them; a list/count surface must include `collection` and `consistency`, a multi-context surface must include `isolation`, and a stateful or multi-consumer operation must include `state`/`downstream`. Do not declare generic factors to satisfy prompts.

If the requirement has no copy/duplicate operation, no state transition, no collection or no remote loading, do not create conditions or risk decisions for that archetype. The absence of an archetype is not an omission.

For each operation, decide the applicable risks before writing conditions:

| Risk | Apply when |
| --- | --- |
| failure | The operation creates, updates, deletes, clones, submits, transitions or loads remote data. Include cancel, failure, retry, duplicate submission, partial completion. |
| authorization | The operation has actors, ownership, roles, groups, organizations, tenants or a visible/actionable distinction. |
| collection | The operation lists, groups, searches, paginates, counts or aggregates. Include empty, single, multiple, pagination, sort ties, deduplication and count consistency. |
| consistency | A visible total, count, aggregate or summary must match its records and update after add/remove. |
| isolation | Multiple tickets, sessions, tabs, objects or tenants can be opened or changed concurrently. Include stale responses. |
| state | The operation enters, leaves or repeats a state, or assigns a handler/timeout. |
| downstream | The changed object appears in several consumers, such as list, detail, board, report or notification. |

For schema 3.8+, a covered risk also needs pattern decisions for its applicable observation patterns:

| Risk | Required patterns |
| --- | --- |
| failure | cancel, fail, retry, duplicate, partial |
| authorization | invisible, visible-not-actionable, interface, parameter, derivation |
| collection | cardinality, pagination, tie, count, dedup |
| consistency | count-update, batch-retry |
| isolation | stale-response, cross-object |
| state | before-after, claim, recover, re-entry, sla, assignment |
| downstream | consumer |
| copy | copy-clear, attachment-reference, independence, time-history, invalid, version, initial-state |

Each decision is `covered` (with condition refs), `pending` (with open question refs), or `not-applicable` (with a concrete reason). A clone/copy operation must declare the `copy` risk. Do not mark failure, pagination or empty state as not-applicable merely because the requirement omitted the answer; ask instead. When a risk is covered, read [assertion patterns](assertion-patterns.md) and ensure at least one linked condition observes the pattern's subject, timing and protected state; a decision without an observable assertion is not covered.

Any create, update, copy or submit that reads a template, configuration, catalog item or version selected earlier needs a reference-validity condition: what happens if it changes between opening the form and submission. This applies beyond copy operations; an unknown outcome becomes pending, not omitted.

## Conditions

Write conditions from the inventory and risk decisions, not from case steps. Use validation, failure, authorization, state, collection and cross-object as analysis prompts, not a mandatory row per family. A condition that changes an outcome gets a row; a condition with an unknown result becomes pending with an open question. Expand multi-field surfaces into field/aspect-level outcomes rather than one "record displays normally" condition.

After the ledger is complete, expand covered conditions into atomic leaves and write cases against those leaves. A leaf is an outcome under a covered or pending condition; it must not exist only because a case step happens to observe it. `define` is notation only and requires existing `condition_refs`.
