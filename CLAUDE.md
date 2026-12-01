# Claude Code maintenance context

This repository is a cross-host plugin. Follow `AGENTS.md` when maintaining it.

Installed behavior is defined only by `skills/`. `.claude-plugin/` declares the Claude Code package and marketplace; it must not contain a copied Skill tree. Use the bundled JavaScript file tool through verified existing or host-provided Node >=22.13.0 as described in `skills/runtime-tool.md`; its dependencies ship in the bundle. Acceptance tests use verified host controls against the deployed test environment; an independent automation workspace is needed only for reusable scripts. Product source is not required. Runtime provisioning belongs to the maintainer, not the tester.
