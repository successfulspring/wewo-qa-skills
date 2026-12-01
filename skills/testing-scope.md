# Company testing scope

This policy applies before both case design and execution, including preparation and cleanup. Its runtime identifier is `company-v1`. It is an established boundary, not a question to repeat for each requirement.

## Project context

| Project | Context, not assumed requirements |
| --- | --- |
| Rivers Promo / 外贸商城 | Overseas B2B commerce |
| ERP | Internal business system |
| 工单系统 | Work-order system |
| TMS | Transportation management system |
| WMS | Warehouse management system |
| 卖家管理平台 | Seller management platform |
| 财务管理平台 | Finance management platform |
| 玖礼平台 | Domestic shopping on PC, mobile and mini program |

Identify the actual project, actor and interface from the supplied requirement. The list is not a capability checklist. Do not assume a web page, financial rule, integration contract or customer workflow from a project name.

## SAGE terminology

Distinguish two separate product families:

- **Promotional-products SAGE:** product research, supplier/distributor services and business management for the promotional-products industry; see the official [SAGE Supplier Center](https://www.sageworld.com/supplier/supplier-center.html).
- **Sage accounting/ERP software:** products such as Sage 50, Sage 100 and Sage X3; see the official [Sage product catalog](https://www.sage.com/en-us/products/).

The company's intended referent, internal aliases and integration boundary remain unconfirmed. Resolve them from applicable requirement evidence, actual system/product identifiers or user confirmation. Industry context is a clue; capitalization alone is not evidence. Public descriptions establish neither company usage nor company business rules.

Clauses explicitly requiring SAGE operations or verification of its integration results remain in the human handoff while the referent is unresolved. Clarify only the missing identity or boundary that affects the current scope; continue other established in-scope work. Retain a confirmed mapping and its evidence in the existing design sources/decisions and reuse it while applicable. Do not silently extend the exclusion to both product families or all ERP/finance functions.

## Human-owned exclusions

- **Economic rules (`economic`):** amounts, prices, charges, taxes, exchange rates, payment, settlement and related economic results. Humans write and execute these cases.
- **SAGE/Sage (`sage`):** the company's designated platform/system's internal features, integration operations and assertions about its integration results, including non-economic behavior. Resolve its identity using the terminology above. SAGE-directed operations remain excluded when launched from an internal ERP, WMS or other system; classify the behavior, not the screen hosting it.
- **Commerce end customers (`customer`):** customer-side operations for the overseas and domestic storefronts, including mobile and mini program. B2B purchasing users are still storefront customers for this boundary.

Internal operator, seller and management workflows remain eligible where their behavior is non-economic, non-Sage and not customer-side. Finance platform permissions, for example, are not automatically economic rules. Stock quantities, record counts, dates and identity mappings are not money merely because they are numeric. A record mentioning a customer is not itself a customer-side operation. Classify meaning and actor, not keywords or the whole application's name.

Split mixed material into meaningful clauses. Record excluded source anchors in `exclusions` with category, description and reason. Retain eligible internal clauses from the same source. Do not generate detailed steps, assertions, XMind leaves or manual-labeled cases for excluded clauses. The clarification/case workbooks show the concise handoff. Ask only about genuinely ambiguous boundaries, not excluded-business expected values.

Every included case needs `scope_review` with `policy=company-v1`, `category=internal`, a substantive `reason`, and `human_prerequisites`. Review the entire case: data, preparation, business actions, observations and cleanup. A manual automation assessment is for an in-scope case that lacks automation capability; it cannot override business exclusions.

If an internal test depends on an excluded business state, request a human-prepared record or isolated fixture. For each such dependency, record its excluded `category`, required `state`, permitted internal `verification`, and `runtime_requirement_ref` pointing to a case-linked `RT-*` with `collection=user-input`. Observe only the permitted internal readiness signal. Do not perform the excluded workflow to prepare/reset data, infer its correctness, or assert the excluded result. Missing human preparation blocks only dependent execution.

Legacy artifacts must be classified and reviewed against this policy before renewed design or execution. Never bulk-stamp old cases as internal, silently delete user edits, or run an old executable to avoid a new gate. Preserve the original baseline outside the delivery views, reconcile Excel changes, remove excluded cases and their derived leaves, reassess coverage, and regenerate current views. Historical execution receipts remain historical evidence; they are not current-policy approval.
