# Shared artifact runtime

Both QA Skills use one self-contained executable. Resolve the plugin root two directories above either `SKILL.md`, then choose the current host:

| Host | Executable relative to plugin root |
| --- | --- |
| Windows x64 | `bin/windows-x64/wewo-qa.exe` |
| Linux x64 | `bin/linux-x64/wewo-qa` |
| macOS arm64 | `bin/macos-arm64/wewo-qa` |
| macOS x64 | `bin/macos-x64/wewo-qa` |

Per-host distributions contain only the selected host's executable. Artifact operations need no tester-installed language runtime or dependencies. Direct acceptance execution uses available browser, computer-use or interface tools. Scripted tests additionally need suitable existing or agent-managed test runtimes; resolve the chosen mode's infrastructure during preflight.

Run `<qa-tool> --version` and `--help`. Current design contracts require `wewo-qa 0.5.0` with `apply-design`, `inspect-design`, `build-deliverables`, clarification/case import and validation, `run-native-tests` and `summarize-execution`. A missing, unsupported or stale binary requires updating/rebuilding the plugin. Direct execution additionally requires support for results 1.4 with direct_execution and complete-run aggregation; older builds with the same version may lack it. Human Excel execution also requires inspect-execution-input, extract-source --excel-cells and execution-cases/1 support through profile, judging and reporting. A matching version alone does not prove command compatibility. Never fall back to maintainer source modules or bypass a failed gate.

Decode command output and diagnostics as UTF-8, including redirected output on Windows; the native entry point normalizes legacy console encodings without replacing business characters.

Use `<qa-tool>` for the commands in the relevant Skill's artifact/execution references. A non-zero exit is a failed operation: preserve drafts/edits/evidence, resolve the cause, and rerun as needed. Generation helpers and internal state belong under `.qa-state`, not among tester deliverables.
