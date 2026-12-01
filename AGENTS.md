# Repository maintenance

- Keep `skills/` as the single canonical Skill tree for every host.
- Keep shared runtime instructions in `skills/runtime-tool.md`; keep essential maintainer instructions in `README.md` and generated build/package work outside the repository.
- Keep Case Designer limited to requirement clarification and tester-facing case design; it does not inspect product source. Case Executor executes reviewed cases on the deployed test environment through suitable direct tools or reusable scripts. Persist scripts for stable repeated scenarios in an independent test workspace; product source and scripts are not prerequisites for direct execution.
- Preserve the reviewed cases' business evidence: UI or interface-defined acceptance tests and relevant setup/checks. Do not substitute mocked/unit-only checks for end-to-end acceptance, add unrelated developer test scope, or change production implementation.
- Do not hardcode Web, mobile, desktop, iOS, Android, or a page-based interface as a universal project target.
- Distribute a bundled Node.js artifact tool for Windows agents; the deployed project's OS is independent. Reuse verified existing or host-provided Node >=22.13.0; never ask testers to install runtimes or dependencies. Keep rollout provisioning and infrastructure blockers with maintainers. Generated automation uses suitable verified host controls or declared test runtimes.
- Keep Designer-owned schemas and source modules under `skills/wewo-qa-case-designer/` and Executor-owned schemas and source modules under `skills/wewo-qa-case-executor/`.
- Keep shared runtime, build, and package-validation sources under `tooling/`. Maintain JavaScript ESM source and tests; bundle runtime dependencies during maintenance, never through tester-side npm installation. Do not retain parallel Python/native implementations.
- Keep Claude and Codex plugin names and semantic versions synchronized.
- Version the artifact runtime in `tooling/runtime/core.mjs`. Reuse its bundle for instruction-only/plugin-version updates; preserve runtime version, source/schema/locked-dependency contract and all distributed file hashes. CI must verify the committed bundle used by Git installs before any rebuild can mask a stale artifact.
- Run repository tests, package validation, both host validators when available, and runtime smoke tests before release.
- Runtime archives include instructions, plugin metadata, notices and the JavaScript bundle with required PDF assets; exclude maintenance source, tests, node_modules, Git state and temporary files. Verify extracted archives using only an explicit supported Node runtime, with no Python/npm/developer dependencies available to the tool. Distinguish this from clean-machine and real-host acceptance.
- Never commit generated QA artifacts, credentials, authenticated session data, or real production data.
- Push to GitHub only when the user explicitly requests uploading the current changes; earlier upload requests do not authorize later changes.
