# Company project profiles

Read when: the requirement names or clearly identifies one of the company projects below. This file selects which risk prompts to consider. It never supplies a business rule, expected result or feature. If the requirement does not contain an operation, do not add that operational pattern; the project profile is not a feature checklist.

Do not assume a capability from a project name. Identify the actual project, actor, interface and object from the requirement.

| Project | Additional applicability prompts |
| --- | --- |
| Rivers Promo / 外贸商城 | Internal seller/admin workflows only. Customer-side storefront behavior is human-owned. Consider platform, loading/retry, i18n and cross-border data scope. |
| ERP | State transitions, roles/organization scope, list/count consistency, import/export, cross-module consumers. |
| 工单系统 | State transitions, assignment, permissions, collection/count, cross-module consumers, SLA/timeout. |
| TMS | Transport states, driver/carrier/warehouse roles, time windows, cancellation/exception, cross-shipment isolation. |
| WMS | Stock quantities (not money), locations/batches, scanning/recheck, partial success, concurrency. |
| 卖家管理平台 | Permissions/data scope, review states, list/pagination, batch operations. |
| 财务管理平台 | Non-economic permissions, approval states, audit history, lists/exports. Amounts, prices, taxes, exchange rates, payment and settlement remain human-owned. |
| 玖礼平台 | Internal operator/seller/admin workflows only. PC, mobile and mini-program customer-side behavior is human-owned; consider platform differences, weak network, loading/retry and i18n. |

Before using any profile prompt, classify the clause with [company scope](../../testing-scope.md). Economic, Sage and commerce end-customer clauses remain human handoff even when they appear inside an eligible internal screen.
