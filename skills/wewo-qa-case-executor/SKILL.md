---
name: wewo-qa-case-executor
description: Analyze tester-authored XMind or Excel with an optional PRD, or reuse reviewed Designer cases. Resolve unclear expectations, classify automation and prepare assignments. Wait for explicit confirmation before running selected checks on a deployed test environment and reporting evidence.
---

# Wewo QA Case Executor

Start with [review and assignment](references/assignment.md). Reuse the current Designer map or create a single classified copy of a supplied human map. Follow the [shared sheet order](../automation-assessment.md) and preserve the source file. Analyze supplied tests first, even when the initial request asks to run them. Reuse an existing reviewed assignment for a later confirmation. The tester need not supply JSON, a fixed template, a test environment during analysis or a generated suite. Do not enter a deployed system, run a script or start direct execution during analysis.

Keep Skill instructions and examples in English. Follow the user's conversation language; inherit `project.output_language` for the report and authored readiness details, failure explanations and review notes, defaulting to Chinese for legacy cases. Preserve literal expected values, source quotations and identifiers.

Read [company testing scope](../testing-scope.md) first. Economic rules, Sage and commerce end-customer case writing and execution belong to humans. Check the entire selected case, including setup and cleanup, before accessing the environment. A manual label cannot admit excluded business. Legacy cases require scope review with Designer.

## Boundaries

- Supplied, applicable cases define correct behavior. Resolve live locators, accounts, records and setup here. Clarify missing/conflicting business expectations with their owner; use Designer for changes to a Designer baseline, not as a mandatory detour for human Excel or XMind. Never infer the expected outcome from the live result.
- A development handoff's reported implementation, limitation or self-test is not execution evidence and does not override reviewed case expectations. Reuse relevant supplied setup/interface documentation; let Designer reconcile business changes through its source-update workflow.
- Product source and a product repository are not prerequisites. Inspect only supplied test assets, authorized documentation and live test surfaces. Create an independent automation workspace only when scripts are useful; do not request product source or modify production implementation.
- Preserve the case's observation surface. UI expectations require actual UI observations; interface expectations use the specified interface. Supporting API setup does not replace required UI checks. Mocked/unit-only checks cannot prove deployed business behavior.
- Discover existing or host-provided control capabilities. Direct execution needs the relevant tool, browser/device and access, not an installed test framework. Scripted execution uses mature frameworks, declared dependencies and an independent workspace. The bundled artifact tool reuses verified existing or host-provided Node; testers do not install dependencies.

## Execute with useful progress and proportionate cost

Full, regression and smoke select cases independently of execution route. After confirmation, use this order for all input sources:

1. **Reuse a suitable script first.** Check the authorized test assets for a matching case and confirm that it preserves the current starting data, action order, every required assertion, evidence and cleanup. Run suitable scripts through the native runner.
2. **Prefer Playwright for ordinary Web steps.** Use a verified Playwright CLI, runner or equivalent semantic browser control for navigation, accessible controls and visible values. Discover unfamiliar paths directly. When a path is verified and steps are deterministic and repeated, batch them in the current run or persist a script in the independent test workspace if reuse justifies it. Keep isolated starting states and individual assertions when batching.
3. **Use Computer Use only for the steps that require visual interaction or observation.** Use an available visual route for a canvas, layout or desktop control when semantic or platform controls cannot meet the required check. Resume the semantic route for the other steps. A missing locator or broken browser tool alone is a reason to check the current page and tool readiness.

Use the required interface for interface-defined cases. Preserve the required acceptance surface and per-assertion evidence in every route. If the suitable route cannot perform a step or preserve its required evidence, record the affected blocker and continue independent ready cases. Follow the host's control restrictions.

## Workflow

1. Resolve the [runtime](../runtime-tool.md) once. Apply [shared assessment](../automation-assessment.md) and [review and assignment](references/assignment.md). Reconcile input, clarify only remaining questions, publish the classified map and two-sheet assignment workbook, and stop. Keep unresolved and human-owned scope visible. Only resume against the reviewed plan on a subsequent explicit execution instruction.
2. Record the confirmed scope with `confirm-execution`. Follow [input and preflight](references/execution-policy.md). Verify the authorized environment, controls, credentials, observations, data and cleanup for assigned cases. Unprepared pairs stay pending. A material change to the assessed scope requires reconciliation before starting affected actions. Freeze the verified profile before any run.
3. Group independent cases by useful shared setup, role and module. Reuse verified login/fixtures only while their state remains applicable; isolate destructive/stateful cases. Check readiness per target/check. Unavailable observation access may defer only independent assertions under the partial-readiness rules; unresolved action, preparation, authorization or cleanup conditions still block dependent actions. Keep all selected cases visible.
4. Use the [direct recorder or native runner](references/native-automation.md). Begin before business actions, append original observations as they happen, and let the runtime maintain IDs, hashes and deterministic comparisons. Read only needed UI information; collect evidence at assertion/critical/failure states, not automatically a full page and screenshot after each click. Reuse a capture within its actual case/subject/time; preserve all required evidence. Reason about business failures, not repetitive result-file formatting.
5. Finish each coherent batch and update the [task summary](references/result-contract.md). Continue from remaining work without asking again for already authorized scope. At user pause or an agreed budget limit, preserve evidence and cleanup status and report remaining cases as incomplete or not run. On resumption recheck applicable environment/data; do not repeat completed compatible cases merely because the chat changed. Changed deployments stay separate. Failed attempts remain visible; diagnose bounded retries, never retry until green.
6. Include tester-entered results separately via the reviewed plan, preserve per-point outcomes, and deliver one updated test-execution-report.xlsx with Execution Results and Issues, business-language explanations and evidence links. Internal detailed records stay under .qa-state/runs. State effective progress, product findings, remaining work and who must resolve real blockers. Record available elapsed/usage information; tool calls or saved images are not token billing. Do not claim cost savings without comparable measurements.

Completion requires actual checks of the whole selected scope or a truthful incomplete report. Partial checks never become a full pass. Tool errors are not product defects; generated code, screenshots without checks and a successful process exit do not establish business acceptance.
