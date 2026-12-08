# Assertion patterns

Read when: writing conditions or reviewing a design, especially before declaring a risk decision covered. These are observation patterns, not business rules and not expected values.

Outputs: the concrete observation, subject, timing and protected state used by the linked leaf/assertion.

Do not use a pattern to invent a feature or expected result. If the requirement does not define the expected outcome, keep a pending question.

These are optional operation archetypes, not a feature checklist. Apply a pattern only when the actual requirement contains the matching operation characteristic. If the requirement has no copy/duplicate operation, create no copy conditions. If it has no state transition, create no state conditions. If it has no collection, create no count/pagination conditions. Absence of a pattern is not a gap.

## Permission and access

Apply when an operation has actors, ownership, roles, groups, organizations, tenants or visible/actionable states.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Invisible | The actor cannot see the entry, row, detail or field. | Hiding action but leaking data. |
| Visible but not actionable | The actor sees the item but the action is disabled/hidden; protected data remains unchanged. | Showing the button and allowing the operation. |
| Interface denial | A direct interface call by the unauthorized actor is rejected. | UI-only permission checks. |
| Parameter tamper | Changing an ID/scope parameter does not grant another object or wider data. | Trusting client-supplied ownership. |
| Role union/fallback | Multiple roles use the documented union/fallback rule; duplicate roles do not duplicate actions. | Wrong precedence or double permission. |
| Permission derivation | View, operate and copy/derive permissions are checked separately; one does not imply another. | A viewer silently gains action or copy rights. |

## State and lifecycle

Apply when an operation enters, leaves or repeats a state, assigns a handler or has a timeout.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Before/after | Same subject before the event and after it settles, including protected fields. | Reporting only the target state. |
| Claim/recover | Who can claim or recover, where the item appears afterwards, and whether the handler is preserved. | State changed but list/owner wrong. |
| Re-entry | Entering the same state again follows the same or documented different rule. | One-time-only state handling. |
| SLA/timeout | Whether the timer continues, pauses or changes with the state. | State changes but deadline behavior is wrong. |
| Assignment | The actual handler after reassignment, no-handler case and subsequent action eligibility. | Using the previous handler. |

## Copy / duplicate / derive

Apply only when an operation creates a copy, duplicate, derived record or new version.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Copy/clear contract | Every supported value type and structure; clearly retained, cleared and initialized fields. | Copying only plain text. |
| Attachments/references | Attachment preview/download and handling of missing or invalid referenced people/options. | Attachment lost or silently replaced. |
| Identity/time | New ID/number/creation time; node/deadline time follows the new flow. | Copying source identity or timestamps. |
| Independence | Editing or processing the copy does not change the source, and the source remains visible. | Shared mutable state. |
| History/instance | No copied workflow instance, approval history or operation dynamics unless confirmed. | Copying historical state. |
| Initial state/step | The copy enters the initial state/step with the correct owner, status and actions. | Copy starts in the source state. |
| Validation/version | Required/invalid values cannot bypass normal create validation; a source/template change during submission is rejected or handled as confirmed. | Copy bypasses validation or submits a stale version. |

## Non-transition actions

Apply only when an action is available but does not advance the object's state.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| State unchanged | Same object before/after; no transition, no new history entry, no handler change unless confirmed. | An action accidentally commits a transition. |
| Protected effects | State, handler, history, counts and related records remain unchanged; no new record is created. | A non-transition action silently writes data or changes a count. |
| Repeat action | Clicking again does not advance twice or create duplicate history. | Duplicate transition from repeated clicks. |
| Dialog/cancel | If a confirmation dialog exists, cancel leaves state, handler and history unchanged. | Dialog cancel still commits. |
| Default form | Opening the action shows the documented default fields without changing the record. | Opening the action mutates data. |

## Retry and idempotency

Apply when a response can be lost, a request can be retried or a submit can be repeated.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Lost response | Submit succeeds but the response is lost; retry does not create a second effect. | Duplicate record after retry. |
| Retry success | Retry completes once and all consumers see one result. | Partial or duplicate append. |
| Retry failure | Failed retry preserves the original state and allows correction. | Corrupt/partial state after retry. |

## Initialization and seeding

Apply when the system has initial data, seed scripts, first admin or restart behavior.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Initial baseline | Counts, records and first admin match the confirmed initial state. | Missing or extra seed data. |
| Restart | Restarting/reinitializing does not duplicate seeds or reset user data. | Duplicate seeding or data loss. |
| Empty environment | A fresh environment is distinguishable from a failed load. | Empty state masking a failure. |

## Transaction and partial failure

Apply when one action writes multiple records or calls multiple services.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Rejection | A business rejection leaves all related records unchanged. | Partial write after rejection. |
| Fault/rollback | A service/database fault rolls back the whole action. | Orphan records or half-updated state. |
| Recovery | Retry after failure does not append a second copy. | Duplicate partial result. |

## Reference and version at submission

Apply when a create, update, copy or submit uses a template, configuration, catalog item or version selected earlier. Do not limit this to copy operations.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Recheck | The referenced item is validated again at submission, not only when the form opened. | Submitting a reference disabled or changed since selection. |
| Change handling | A reference change between open and submit follows the confirmed accept/reject behavior and writes no partial result. | Silent stale submission or half-saved data. |
| New version | The submitted result uses either the version the user saw or the confirmed latest-version rule, consistently across consumers. | Mixed old/new versions in one result. |

## Catalog and reference ordering

Apply when categories, dictionaries, ordered lists or references can be reordered, disabled or deleted.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Order | Swapping/editing order updates consumers consistently. | Stale consumer order. |
| Disable chain | Disabling a parent/category blocks the documented descendants and can be restored. | Disabled parent still usable. |
| Delete/release | Referenced items cannot be deleted; after release they can be deleted and names/IDs follow the confirmed reuse rule. | Deleting referenced data or reusing identity silently. |

## Cross-frontend/data contract

Apply when public, admin, backend or multiple frontends share one object.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Same object | Each frontend shows the same identity, state and field values. | One frontend uses mock/stale data. |
| Visibility | Public visibility, admin visibility and direct access follow the same confirmed rule. | Deleted/offline data still visible publicly. |
| Response semantics | Success, validation, authorization, not-found and fault are distinguishable. | Mock or generic success hiding failure. |

## Collection and count

Apply when an operation lists, groups, searches, paginates, counts or aggregates.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Count/members | Both the displayed total and the complete member identity/value mapping. | Correct count with wrong or missing members. |
| Empty/single/multiple | Each supported cardinality, including zero and one. | Empty state or single-item layout failure. |
| Add/remove | Count and membership after adding and removing a related item. | Count not updated or stale row. |
| Batch/retry | Total after partial loading and after a failed request is retried. | Showing loaded-batch count as total. |
| Pagination | No duplicate or missing row across pages; tie-break rule. | Page overlap or unstable order. |
| Dedup/identity | Same ID appears once; same display name with different IDs remains distinct. | Dedup by name or duplicate append. |

## Async and isolation

Apply when data loads remotely or multiple contexts can be open.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Loading/failure | Loading and failure states are distinguishable; the failed area does not show stale/out-of-scope data. | Empty state masking an error. |
| Retry | Retry success creates one consistent result, not duplicates. | Duplicate append after retry. |
| Stale response | A late response from an old context does not overwrite the current context. | Cross-session/cross-tab contamination. |
| Cross-object | Data from another ticket/session/tenant/object does not appear or overwrite. | Wrong identity binding. |

## Data, identity and UI

Apply when fields, labels, long values or localization can change the result.

| Pattern | Must observe | Wrong result it catches |
| --- | --- | --- |
| Null/zero/type | Empty value, zero, date, single/multiple choice and repeated group render correctly. | Treating zero/empty as missing. |
| Field/column mapping | Each displayed field, column, status value or count has its confirmed value, empty/placeholder and protected neighboring state observed. | "Record displayed correctly" while one field, column or count is wrong. |
| Long/special | Long IDs, names, special characters and large counts remain readable and do not hide actions. | Layout truncation or overlap. |
| Identity | Same display name with different IDs is distinguished; empty node/name follows the confirmed rule. | Name-based identity. |
| Localization/platform | Confirmed language(s), platform differences and responsive behavior. | Chinese fallback or broken mobile layout. |
| Downstream | Each consumer (list, detail, board, report, notification) is observed separately. | One consumer correct, another stale. |

## Applicability test

Before using a section, answer: **does the actual requirement contain this operation or relationship?** If no, skip the section. If the requirement is genuinely ambiguous, ask a question; do not create a case to fill the pattern. A project without copy/duplicate, state transition, collection or remote loading simply has no conditions from those sections.

## Review question

For each covered risk decision, ask: **if this pattern were implemented incorrectly, which exact data, action and observation in the linked leaf would fail?** If no answer exists, the condition is not complete.
