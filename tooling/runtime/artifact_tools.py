from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

from jsonschema import Draft202012Validator, FormatChecker
from validation_session import checked, current, operation, read_json


if getattr(sys, "frozen", False):
    # PyInstaller expands bundled schemas under its private runtime directory.
    PLUGIN_ROOT = Path(getattr(sys, "_MEIPASS")).resolve()
else:
    PLUGIN_ROOT = Path(__file__).resolve().parents[2]

DESIGNER_SCHEMA_ROOT = (
    PLUGIN_ROOT / "skills" / "wewo-qa-case-designer" / "references" / "schemas"
)
EXECUTOR_SCHEMA_ROOT = (
    PLUGIN_ROOT / "skills" / "wewo-qa-case-executor" / "references" / "schemas"
)
MANIFEST_SCHEMA_PATH = DESIGNER_SCHEMA_ROOT / "design.schema.json"
RESULTS_SCHEMA_PATH = EXECUTOR_SCHEMA_ROOT / "execution-results.schema.json"
EXECUTION_PROFILE_SCHEMA_PATH = EXECUTOR_SCHEMA_ROOT / "execution-profile.schema.json"


class ValidationFailure(ValueError):
    def __init__(self, errors: Iterable[str]):
        self.errors = list(errors)
        super().__init__("\n".join(self.errors))


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load_json(path: Path) -> Any:
    try:
        def reject_constant(value):
            raise ValueError("non-finite JSON constant: " + value)
        return read_json(path, lambda text: json.loads(text, object_pairs_hook=_reject_duplicate_keys, parse_constant=reject_constant))
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        raise ValidationFailure([f"{path}: cannot read valid UTF-8 JSON: {exc}"]) from exc


def load_schema(path: Path) -> dict[str, Any]:
    schema = load_json(path)
    Draft202012Validator.check_schema(schema)
    return schema


def schema_errors(instance: Any, schema_path: Path) -> list[str]:
    active = current()
    key = sha256_file(schema_path) if active else None
    if active and key in active.validators:
        validator = active.validators[key]
    else:
        validator = Draft202012Validator(load_schema(schema_path), format_checker=FormatChecker())
        if active:
            active.validators[key] = validator
            active.metrics['schema_compiles'] += 1
    errors: list[str] = []
    for error in sorted(validator.iter_errors(instance), key=lambda item: list(item.absolute_path)):
        location = ".".join(str(part) for part in error.absolute_path) or "$"
        errors.append(f"{location}: {error.message}")
    return errors


def _duplicates(values: Iterable[str]) -> set[str]:
    seen: set[str] = set()
    duplicate: set[str] = set()
    for value in values:
        if value in seen:
            duplicate.add(value)
        seen.add(value)
    return duplicate


def _root_reference(reference: str) -> str:
    return reference.split("#", 1)[0]


def walk_test_points(root: dict[str, Any]) -> Iterable[dict[str, Any]]:
    yield root
    for child in root["children"]:
        yield from walk_test_points(child)


def review_errors(review, *, final):
    """Check review disposition, not the semantic quality of the review."""
    errors, seen = [], set()
    if final and not review.get('notes', '').strip():
        errors.append('review needs an authored conclusion on coverage, executability and residual limitations')
    for finding in review.get('findings', []):
        if finding['id'] in seen:
            errors.append('duplicate review finding ' + finding['id'])
        seen.add(finding['id'])
        if finding['status'] == 'resolved' and not finding.get('resolution', '').strip():
            errors.append(finding['id'] + ': resolved finding requires resolution')
        if final and finding['status'] == 'open':
            errors.append(finding['id'] + ': unresolved review finding')
    return errors


def validate_test_points_data(test_points, *, final=True):
    from design_state import validate_structure
    validate_structure(test_points, final=final, require_tree=True)


@operation
def validate_test_points_file(path, *, final=True):
    design = load_json(path)
    validate_test_points_data(design, final=final)
    return design


@checked
def validate_manifest_data(manifest: Any, *, final: bool = True, _authoring: bool = False, _import_only: bool = False) -> None:
    if _import_only and (final or _authoring):
        raise ValidationFailure(['import inspection cannot authorize design or a final baseline'])
    if _authoring and final:
        raise ValidationFailure(['authoring preflight cannot validate a final baseline'])
    from prepare_execution_profile import is_external, validate_input_structure
    external = is_external(manifest)
    if external:
        validate_input_structure(manifest)
    else:
        from design_state import validate_structure
        validate_structure(manifest, final=final, require_tree=manifest.get('stage') != 'clarification')
    from draft_design import is_draft, pending_errors
    errors = pending_errors(manifest['cases'], final=final or not is_draft(manifest),
                            questions={q['id'] for q in manifest.get('questions', []) if q['status'] == 'open'})
    test_points = manifest if 'tree' in manifest else None

    sources = manifest["sources"]
    decisions = manifest["decisions"]
    targets = manifest["project"]["targets"]
    runtime_requirements = manifest["runtime_requirements"]
    cases = manifest["cases"]
    from testing_scope import case_scope_errors
    for case in cases:
        if not _import_only:
            errors.extend(case_scope_errors(case))
        for prerequisite in case.get('scope_review', {}).get('human_prerequisites', []):
            ref = prerequisite['runtime_requirement_ref']
            requirement = next((r for r in runtime_requirements if r['id'] == ref), {})
            if ref not in case['runtime_requirement_refs'] or requirement.get('collection') != 'user-input':
                errors.append(case['id'] + ': excluded-business prerequisite must reference a human-supplied runtime requirement: ' + ref)

    for label, values in (
        ("source", [item["id"] for item in sources]),
        ("decision", [item["id"] for item in decisions]),
        ("target", [item["id"] for item in targets]),
        ("runtime requirement", [item["id"] for item in runtime_requirements]),
        ("case", [item["id"] for item in cases]),
    ):
        for duplicate in sorted(_duplicates(values)):
            errors.append(f"duplicate {label} id: {duplicate}")

    source_ids = {item["id"] for item in sources}
    decision_ids = {item["id"] for item in decisions}
    target_by_id = {item["id"]: item for item in targets}
    runtime_requirement_by_id = {item["id"]: item for item in runtime_requirements}
    case_ids = {item["id"] for item in cases}

    errors.extend(review_errors(manifest["review"], final=final))
    if final and (manifest["review"]["status"] != "confirmed" or not manifest["review"].get("reviewed_at")):
        errors.append("case design review is pending; reconcile Excel edits and review before execution")

    for requirement in runtime_requirements:
        requirement_id = requirement["id"]
        target_ids = requirement.get("target_ids", [])
        if requirement["scope"] != "target" and target_ids:
            errors.append(f"{requirement_id}: only target-scoped requirements may declare target_ids")
        for target_id in target_ids:
            target = target_by_id.get(target_id)
            if target is None:
                errors.append(f"{requirement_id}: unknown target {target_id}")
            elif not target["in_scope"]:
                errors.append(f"{requirement_id}: out-of-scope target {target_id} cannot require runtime input")
        if requirement["kind"] == "credential" and not requirement["sensitive"]:
            errors.append(f"{requirement_id}: credential requirements must be sensitive")
        if requirement["sensitive"] and requirement["collection"] not in {"secret-reference", "authenticated-session"}:
            errors.append(
                f"{requirement_id}: sensitive requirements must use secret-reference or authenticated-session collection"
            )
        if not requirement["sensitive"] and requirement["collection"] in {"secret-reference", "authenticated-session"}:
            errors.append(f"{requirement_id}: secret/session collection requires sensitive=true")

    leaf_test_point_ids: set[str] = set()
    leaf_expectations: dict[str, str] = {}
    if test_points is not None:
        leaf_test_point_ids = {
            node["id"] for node in walk_test_points(test_points["tree"]) if not node["children"]
        }
        leaf_expectations = {node["id"]: node["verification"].get("expected") for node in walk_test_points(test_points["tree"]) if not node["children"] and "verification" in node}
        leaf_by_id = {node['id']: node for node in walk_test_points(test_points['tree']) if not node['children']}

    for decision in decisions:
        if decision["status"] == "assumed" and not decision.get("rationale", "").strip():
            errors.append(f"{decision['id']}: assumed decision requires rationale")

    for case in cases:
        case_id = case["id"]
        common_runtime_refs = set(case["runtime_requirement_refs"])
        suites = set(case["suite_membership"])
        if "full" not in suites:
            errors.append(f"{case_id}: every case must belong to full")
        if "smoke" in suites and "regression" not in suites:
            errors.append(f"{case_id}: smoke membership requires regression membership")
        if "regression" in suites and "full" not in suites:
            errors.append(f"{case_id}: regression membership requires full membership")

        for source_ref in case["source_refs"]:
            root_ref = _root_reference(source_ref)
            if root_ref not in source_ids and root_ref not in decision_ids:
                errors.append(f"{case_id}: unknown source or decision reference {source_ref}")
            if root_ref in source_ids:
                source = next(s for s in sources if s['id'] == root_ref)
                anchor = source_ref.partition('#')[2]
                if source['scope'] != 'included' or source['read_status'] != 'read' or (anchor and anchor not in {x['anchor'] for x in source['excerpts']}):
                    errors.append(f'{case_id}: case source anchor is unread, excluded or unknown: {source_ref}')

        for requirement_id in case["runtime_requirement_refs"]:
            requirement = runtime_requirement_by_id.get(requirement_id)
            if requirement is None:
                errors.append(f"{case_id}: unknown runtime requirement {requirement_id}")
            elif requirement["scope"] == "target":
                errors.append(
                    f"{case_id}: target-scoped runtime requirement {requirement_id} must be referenced by an automation target"
                )

        if test_points is not None:
            for test_point_ref in case["test_point_refs"]:
                if test_point_ref not in leaf_test_point_ids:
                    errors.append(f"{case_id}: unknown or non-leaf test point reference {test_point_ref}")

        applicable = set(case["applicable_targets"])
        for target_id in sorted(applicable):
            target = target_by_id.get(target_id)
            if target is None:
                errors.append(f"{case_id}: unknown applicable target {target_id}")
            elif not target["in_scope"]:
                errors.append(f"{case_id}: out-of-scope target {target_id} cannot be applicable")

        automation_ids = [item["target_id"] for item in case["automation"]]
        for duplicate in sorted(_duplicates(automation_ids)):
            errors.append(f"{case_id}: duplicate automation assessment for {duplicate}")
        automation_set = set(automation_ids)
        if automation_set != applicable:
            missing = sorted(applicable - automation_set)
            extra = sorted(automation_set - applicable)
            if missing:
                errors.append(f"{case_id}: missing automation assessment for {', '.join(missing)}")
            if extra:
                errors.append(f"{case_id}: automation assessment has non-applicable target(s) {', '.join(extra)}")

        assertions = {item["id"]: item for item in case["assertions"]}
        for duplicate in sorted(_duplicates(item["id"] for item in case["assertions"])):
            errors.append(f"{case_id}: duplicate planned assertion {duplicate}")
        used_assertions = {aid for step in case["steps"] for aid in step["assertion_refs"]}
        for aid in used_assertions - set(assertions):
            errors.append(f"{case_id}: step references unknown assertion {aid}")
        for aid in set(assertions) - used_assertions:
            errors.append(f"{case_id}: planned assertion is not assigned to a step: {aid}")
        asserted_points = {pid for a in assertions.values() for pid in a["test_point_refs"]}
        if asserted_points != set(case["test_point_refs"]):
            errors.append(f"{case_id}: planned assertions must exactly cover case test-point references")
        for assertion in assertions.values():
            if test_points is not None:
                for pid in assertion['test_point_refs']:
                    leaf = leaf_by_id.get(pid, {})
                    if (assertion.get('status') == 'pending') != (leaf.get('status') == 'pending') or set(assertion.get('question_refs', [])) != set(leaf.get('question_refs', [])):
                        errors.append(assertion['id'] + ': pending assertion and leaf question references disagree')
            if not _import_only and test_points is not None:
                for pid in assertion["test_point_refs"]:
                    if pid in leaf_expectations and assertion.get("expected") != leaf_expectations[pid]:
                        errors.append(f"{case_id}/{assertion['id']}: assertion expectation differs from confirmed leaf {pid}; reconcile the business baseline before final export")
            from observation_checks import check_errors
            if assertion.get('status') != 'pending':
                errors.extend(f"{case_id}/{assertion['id']}: {e}" for e in check_errors(assertion["check"]))
            if not set(assertion["target_ids"]) <= applicable:
                errors.append(f"{case_id}/{assertion['id']}: assertion has non-applicable target")
        for target_id in applicable:
            target_points = {pid for a in assertions.values() if target_id in a["target_ids"] for pid in a["test_point_refs"]}
            if target_points != set(case["test_point_refs"]):
                errors.append(f"{case_id}/{target_id}: each target requires planned assertions for every case test point")

        for automation in case["automation"]:
            feasibility = automation["feasibility"]
            route = automation["candidate_route"]
            target_id = automation["target_id"]
            for requirement_id in automation["runtime_requirement_refs"]:
                requirement = runtime_requirement_by_id.get(requirement_id)
                if requirement is None:
                    errors.append(f"{case_id}/{target_id}: unknown runtime requirement {requirement_id}")
                elif requirement["scope"] == "target" and target_id not in requirement.get("target_ids", []):
                    errors.append(
                        f"{case_id}/{target_id}: runtime requirement {requirement_id} does not apply to this target"
                    )
            if feasibility == "manual" and route != "none":
                errors.append(f"{case_id}/{target_id}: manual assessment must use route none")
            if feasibility != "manual" and route == "none":
                errors.append(f"{case_id}/{target_id}: {feasibility} assessment requires an execution route")
            if feasibility == "conditional" and not (common_runtime_refs or automation["runtime_requirement_refs"]):
                errors.append(f"{case_id}/{target_id}: conditional automation requires a structured runtime requirement")

        safety = case["safety"]
        if safety["impact"] in {"irreversible", "external"} and not safety["requires_confirmation"]:
            errors.append(f"{case_id}: {safety['impact']} impact requires confirmation")

        variant_of = case.get("variant_of")
        if variant_of:
            if variant_of == case_id:
                errors.append(f"{case_id}: variant_of cannot reference itself")
            elif variant_of not in case_ids:
                errors.append(f"{case_id}: variant_of references unknown case {variant_of}")

    if test_points is not None:
        covered_test_points = {ref for case in cases for ref in case["test_point_refs"]}
        for test_point_id in sorted(leaf_test_point_ids - covered_test_points):
            errors.append(f"{test_point_id}: leaf test point is not covered by any case")

    referenced_runtime_requirements = {
        requirement_id
        for case in cases
        for requirement_id in (
            case["runtime_requirement_refs"]
            + [
                ref
                for automation in case["automation"]
                for ref in automation["runtime_requirement_refs"]
            ]
        )
    }
    for requirement_id in sorted(set(runtime_requirement_by_id) - referenced_runtime_requirements):
        errors.append(f"{requirement_id}: runtime requirement is not referenced by any case or target assessment")

    if errors:
        raise ValidationFailure(errors)


@operation
def validate_manifest_file(path: Path, *, final: bool = True, _import_only: bool = False) -> dict[str, Any]:
    manifest = load_json(path)
    validate_manifest_data(manifest, final=final, _import_only=_import_only)
    from prepare_execution_profile import is_external, validate_input_files
    if is_external(manifest):
        validate_input_files(manifest, path)
    return manifest


def sha256_file(path: Path) -> str:
    active = current()
    if active:
        active.read(path)
        return active.files[Path(path).resolve()][1]
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _parse_datetime(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _safe_evidence_path(base_dir: Path, relative_path: str) -> Path | None:
    candidate = (base_dir / relative_path).resolve()
    base = base_dir.resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        return None
    return candidate


def runtime_requirement_ids_for_pair(case: dict[str, Any], target_id: str) -> set[str]:
    automation = next(item for item in case["automation"] if item["target_id"] == target_id)
    return set(case["runtime_requirement_refs"]) | set(automation["runtime_requirement_refs"])


def expected_runtime_requirement_ids(manifest: dict[str, Any], suite: str, targets: Iterable[str]) -> set[str]:
    selected_targets = set(targets)
    requirement_ids: set[str] = set()
    for case in manifest["cases"]:
        if suite not in case["suite_membership"]:
            continue
        for target_id in set(case["applicable_targets"]) & selected_targets:
            automation = next(item for item in case["automation"] if item["target_id"] == target_id)
            if automation["feasibility"] != "manual":
                requirement_ids.update(runtime_requirement_ids_for_pair(case, target_id))
    return requirement_ids


def validate_execution_profile_data(
    profile: Any,
    manifest: dict[str, Any],
    manifest_path: Path,
) -> None:
    errors = schema_errors(profile, EXECUTION_PROFILE_SCHEMA_PATH)
    if errors or not isinstance(profile, dict):
        raise ValidationFailure(errors or ["$: execution profile must be an object"])

    if profile["manifest_sha256"] != sha256_file(manifest_path):
        errors.append("manifest_sha256 does not match the supplied manifest")
    from prepare_execution_profile import case_input_digest
    try:
        if profile["case_workbook_sha256"] != case_input_digest(manifest, manifest_path, profile["suite"]):
            errors.append("case_workbook_sha256 does not match selected case input")
    except FileNotFoundError:
        errors.append("case_workbook_sha256 does not match selected suite workbook")

    target_by_id = {item["id"]: item for item in manifest["project"]["targets"]}
    for target_id in profile["targets"]:
        target = target_by_id.get(target_id)
        if target is None:
            errors.append(f"execution profile references unknown target {target_id}")
        elif not target["in_scope"]:
            errors.append(f"execution profile references out-of-scope target {target_id}")

    expected_ids = expected_runtime_requirement_ids(manifest, profile["suite"], profile["targets"])
    from execution_readiness import validate_readiness
    errors.extend(validate_readiness(profile, manifest))
    for item in profile.get("case_readiness", []):
        if item["status"] != "manual":
            expected_ids.update(item["runtime_requirement_refs"])
    binding_ids = [item["requirement_id"] for item in profile["bindings"]]
    for duplicate in sorted(_duplicates(binding_ids)):
        errors.append(f"duplicate runtime binding: {duplicate}")
    actual_ids = set(binding_ids)
    for requirement_id in sorted(expected_ids - actual_ids):
        errors.append(f"missing runtime binding for {requirement_id}")
    for requirement_id in sorted(actual_ids - expected_ids):
        errors.append(f"unexpected runtime binding for {requirement_id}")

    requirement_by_id = {item["id"]: item for item in manifest["runtime_requirements"] + profile.get("discovered_requirements", [])}
    human_prerequisites = {p['runtime_requirement_ref'] for c in manifest['cases']
                           if profile['suite'] in c['suite_membership'] and set(profile['targets']) & set(c['applicable_targets'])
                           for p in c.get('scope_review', {}).get('human_prerequisites', [])}
    for binding in profile["bindings"]:
        requirement_id = binding["requirement_id"]
        requirement = requirement_by_id.get(requirement_id)
        if requirement is None:
            continue
        status = binding["status"]
        if status == "resolved":
            if requirement_id in human_prerequisites and binding.get('source') != 'user-input':
                errors.append(requirement_id + ': excluded-business prerequisite requires human-supplied preparation')
            if not binding.get("source"):
                errors.append(f"{requirement_id}: resolved binding requires source")
            if requirement["sensitive"]:
                if binding.get("value"):
                    errors.append(f"{requirement_id}: sensitive value must not be stored in execution-profile.json")
                if not (binding.get("secret_ref") or binding.get("session_ref")):
                    errors.append(f"{requirement_id}: resolved sensitive binding requires secret_ref or session_ref")
                if binding.get("source") not in {"secret-reference", "authenticated-session"}:
                    errors.append(f"{requirement_id}: sensitive binding source must be secret-reference or authenticated-session")
            else:
                if not binding.get("value"):
                    errors.append(f"{requirement_id}: resolved non-sensitive binding requires value")
                if binding.get("secret_ref") or binding.get("session_ref"):
                    errors.append(f"{requirement_id}: non-sensitive binding must not use secret_ref or session_ref")
        else:
            if binding.get("value") or binding.get("secret_ref") or binding.get("session_ref"):
                errors.append(f"{requirement_id}: unresolved binding must not contain a value or reference")
            if status == "unavailable" and not binding.get("notes"):
                errors.append(f"{requirement_id}: unavailable binding requires notes")

    if errors:
        raise ValidationFailure(errors)


def validate_execution_profile_file(
    profile_path: Path,
    manifest_path: Path,
) -> tuple[dict[str, Any], dict[str, Any]]:
    manifest = validate_manifest_file(manifest_path)
    from prepare_execution_profile import validate_case_inputs
    validate_case_inputs(manifest, manifest_path)
    profile = load_json(profile_path)
    validate_execution_profile_data(profile, manifest, manifest_path)
    referenced_manifest = (profile_path.parent / profile["manifest_path"]).resolve()
    if referenced_manifest != manifest_path.resolve():
        raise ValidationFailure(["manifest_path in execution profile does not resolve to the supplied manifest"])
    return profile, manifest


def validate_results_data(
    results: Any,
    manifest: dict[str, Any],
    manifest_path: Path,
    evidence_base_dir: Path | None = None,
    execution_profile: dict[str, Any] | None = None,
) -> None:
    errors = schema_errors(results, RESULTS_SCHEMA_PATH)
    if errors or not isinstance(results, dict):
        raise ValidationFailure(errors or ["$: execution results must be an object"])

    run = results["run"]
    if run["manifest_sha256"] != sha256_file(manifest_path):
        errors.append("run.manifest_sha256 does not match the supplied manifest")
    from prepare_execution_profile import case_input_digest
    try:
        if run["case_workbook_sha256"] != case_input_digest(manifest, manifest_path, run["suite"]):
            errors.append("run.case_workbook_sha256 does not match selected case input")
    except FileNotFoundError:
        errors.append("run.case_workbook_sha256 does not match selected suite workbook")

    try:
        if _parse_datetime(run["finished_at"]) < _parse_datetime(run["started_at"]):
            errors.append("run.finished_at precedes run.started_at")
    except ValueError:
        pass

    target_by_id = {item["id"]: item for item in manifest["project"]["targets"]}
    run_targets = set(run["targets"])
    for target_id in sorted(run_targets):
        target = target_by_id.get(target_id)
        if target is None:
            errors.append(f"run references unknown target {target_id}")
        elif not target["in_scope"]:
            errors.append(f"run references out-of-scope target {target_id}")

    if execution_profile is not None:
        if results["schema_version"] == "1.4":
            if execution_profile["schema_version"] != "1.2" or run["environments"] != execution_profile.get("environments"):
                errors.append("result environments differ from the frozen execution profile")
            elif run["environment"] != {k:execution_profile["environments"][0][k] for k in ("name", "kind", "build")}:
                errors.append("summary environment differs from its target identity")
        if execution_profile["suite"] != run["suite"]:
            errors.append("execution profile suite does not match result run")
        if set(execution_profile["targets"]) != run_targets:
            errors.append("execution profile targets do not match result run")
        if execution_profile["case_workbook_sha256"] != run["case_workbook_sha256"]:
            errors.append("execution profile workbook does not match result run")
        binding_status = {item["requirement_id"]: item["status"] for item in execution_profile["bindings"]}
    else:
        binding_status = {}

    selected_cases = [case for case in manifest["cases"] if run["suite"] in case["suite_membership"]]
    expected_pairs = {
        (case["id"], target_id)
        for case in selected_cases
        for target_id in case["applicable_targets"]
        if target_id in run_targets
    }

    result_pairs = [(item["case_id"], item["target_id"]) for item in results["results"]]
    for duplicate in sorted(_duplicates(f"{case_id}\0{target_id}" for case_id, target_id in result_pairs)):
        case_id, target_id = duplicate.split("\0", 1)
        errors.append(f"duplicate result for {case_id}/{target_id}")
    actual_pairs = set(result_pairs)
    for case_id, target_id in sorted(expected_pairs - actual_pairs):
        errors.append(f"missing result for {case_id}/{target_id}")
    for case_id, target_id in sorted(actual_pairs - expected_pairs):
        errors.append(f"unexpected result for {case_id}/{target_id}")

    case_by_id = {case["id"]: case for case in manifest["cases"]}
    for result in results["results"]:
        case_id = result["case_id"]
        target_id = result["target_id"]
        status = result["status"]
        case = case_by_id.get(case_id)
        if case is None:
            continue
        automation = next((item for item in case["automation"] if item["target_id"] == target_id), None)
        if automation is None:
            continue

        if execution_profile is not None and status in {"passed", "failed", "flaky"}:
            from execution_readiness import pair_requirements
            unresolved = sorted(
                requirement_id
                for requirement_id in pair_requirements(execution_profile, case, target_id)
                if binding_status.get(requirement_id) != "resolved"
            )
            if unresolved:
                errors.append(
                    f"{case_id}/{target_id}: executed result has unresolved runtime requirement(s) {', '.join(unresolved)}"
                )

        if automation["feasibility"] == "manual":
            if status != "not-run" or result["attempts"] != 0:
                errors.append(f"{case_id}/{target_id}: manual case must be not-run with zero attempts")
            if "manual" not in result.get("blocker", "").lower():
                errors.append(f"{case_id}/{target_id}: manual not-run result must identify manual-only blocker")

        planned = {a["id"]: a for a in case["assertions"] if target_id in a["target_ids"]}
        submitted = [a["assertion_id"] for a in result["assertions"]]
        for aid in sorted(_duplicates(submitted)):
            errors.append(f"{case_id}/{target_id}: duplicate result assertion {aid}")
        if status in {"passed", "failed", "flaky"} or result["attempts"] > 0:
            for aid in sorted(set(planned) - set(submitted)):
                errors.append(f"{case_id}/{target_id}: missing required assertion {aid}")
        for aid in sorted(set(submitted) - set(planned)):
            errors.append(f"{case_id}/{target_id}: unknown or inapplicable assertion {aid}")
        evidence_by_id = {e["id"]: e for e in result["evidence"]}
        if result.get("direct_execution") or (run.get("execution_mode") == "direct" and result["attempts"]):
            try:
                from observation_checks import direct_execution_issues
                from execution_readiness import require_ready
                if run.get("execution_mode") != "direct" or results["schema_version"] != "1.4":
                    raise ValueError("direct execution requires a current direct invocation")
                require_ready(execution_profile, case_id, target_id)
                issues = direct_execution_issues(result, case, run, evidence_base_dir)
                if status == "passed" and issues:
                    raise ValueError("; ".join(issues))
            except (ValueError, KeyError, TypeError, StopIteration) as exc:
                errors.append(f"{case_id}/{target_id}: invalid direct execution: {exc}")
        elif results["schema_version"] == "1.4" and result["attempts"] and not result.get("native_test"):
            errors.append(f"{case_id}/{target_id}: executed result lacks direct or native execution evidence")
        if result.get("native_test") and evidence_base_dir is not None:
            link = result["native_test"]
            receipt_path = _safe_evidence_path(evidence_base_dir, link["receipt_path"])
            if receipt_path is None or not receipt_path.is_file() or sha256_file(receipt_path) != link["receipt_sha256"]:
                errors.append(f"{case_id}/{target_id}: native receipt missing or changed")
            else:
                receipt = load_json(receipt_path)
                if receipt.get("format") == "wewo-qa-native-run/2":
                    try:
                        from native_execution import receipt_file
                        from native_lifecycle import validate_lifecycle_result
                        if results["schema_version"] != "1.4" or receipt["environments"] != run.get("environments"):
                            raise ValueError("native environment baseline mismatch")
                        if receipt["profile_sha256"] != run["execution_profile_sha256"] or receipt["manifest_sha256"] != run["manifest_sha256"]:
                            raise ValueError("native receipt baseline mismatch")
                        from execution_readiness import require_ready
                        require_ready(execution_profile, case_id, target_id)
                        binding = next(b for b in receipt["bindings"] if (b["case_id"], b["target_id"]) == (case_id,target_id))
                        events = [json.loads(line) for line in receipt_file(evidence_base_dir, receipt, "observations").read_text(encoding="utf-8").splitlines()]
                        validate_lifecycle_result(receipt, events, binding, result)
                    except (ValueError, KeyError, StopIteration, OSError) as exc:
                        # Startup failures legitimately have no observation file.
                        if status in {"passed", "failed", "flaky"} or result.get("lifecycle"):
                            errors.append(f"{case_id}/{target_id}: {exc}")
                native_binding = [b for b in receipt["bindings"] if (b["case_id"], b["target_id"]) == (case_id,target_id)]
                if len(native_binding) != 1 or any(link[k] != native_binding[0][k] for k in ("asset","test_id","route")) or receipt["run_id"] != run["run_id"]:
                    errors.append(f"{case_id}/{target_id}: native mapping differs from the execution receipt")
                if status == "passed":
                    for a in result["assertions"]:
                        for observation in a["observations"]:
                            e = evidence_by_id.get(observation["evidence_id"])
                            p = _safe_evidence_path(evidence_base_dir,e["path"]) if e else None
                            if p is None or not p.is_file() or load_json(p).get("format") != "wewo-qa-native-observation/1":
                                errors.append(f"{case_id}/{target_id}: native passed case requires runner-produced observations")
        attempt_verdicts = []
        for eid in sorted(_duplicates(e["id"] for e in result["evidence"])):
            errors.append(f"{case_id}/{target_id}: duplicate evidence id {eid}")
        for assertion in result["assertions"]:
            aid = assertion["assertion_id"]
            expected_assertion = planned.get(aid)
            if expected_assertion is None:
                continue
            if assertion["expected"] != expected_assertion["expected"]:
                errors.append(f"{case_id}/{target_id}/{aid}: expected value differs from planned oracle")
            for eid in assertion["evidence_refs"]:
                if eid not in evidence_by_id:
                    errors.append(f"{case_id}/{target_id}/{aid}: unknown evidence {eid}")
            if assertion["status"] == "not-evaluated":
                if not assertion.get("reason"):
                    errors.append(f"{case_id}/{target_id}/{aid}: unevaluated assertion requires reason")
            else:
                if not assertion["actual"].strip():
                    errors.append(f"{case_id}/{target_id}/{aid}: evaluated assertion requires actual observation")
                types = {evidence_by_id[e]["type"] for e in assertion["evidence_refs"] if e in evidence_by_id}
                if not assertion["evidence_refs"] or not set(expected_assertion["required_evidence"]) <= types:
                    errors.append(f"{case_id}/{target_id}/{aid}: assertion is missing linked required evidence")
                try:
                    from observation_checks import evaluate_observations
                    verdicts = evaluate_observations(assertion, expected_assertion, evidence_by_id, run, result, evidence_base_dir)
                    derived = "passed" if verdicts and all(verdicts) else "failed"
                    if assertion["status"] != derived:
                        errors.append(f"{case_id}/{target_id}/{aid}: declared status disagrees with preserved UI observation comparison")
                    attempt_verdicts.append(verdicts)
                except (ValueError, ValidationFailure, TypeError, ArithmeticError) as exc:
                    errors.append(f"{case_id}/{target_id}/{aid}: {exc}")
        if status in {"passed", "failed", "flaky"} and len(attempt_verdicts) == len(planned):
            attempts_passed = [all(v[i] for v in attempt_verdicts) for i in range(result["attempts"])]
            if attempts_passed and any(attempts_passed) and not all(attempts_passed) and status != "flaky":
                errors.append(f"{case_id}/{target_id}: mixed outcomes across attempts require flaky status")
            if status == "flaky" and (not any(attempts_passed) or all(attempts_passed)):
                errors.append(f"{case_id}/{target_id}: flaky requires preserved passing and failing attempt outcomes")
        if status == "blocked" and any(a["status"] == "failed" for a in result["assertions"]):
            errors.append(f"{case_id}/{target_id}: observed product mismatch cannot be hidden as blocked")

        if status == "passed":
            if result["attempts"] < 1:
                errors.append(f"{case_id}/{target_id}: passed result requires at least one attempt")
            if not result["assertions"] or not all(item["status"] == "passed" for item in result["assertions"]):
                errors.append(f"{case_id}/{target_id}: passed result requires only passing assertions")
            if not result["evidence"]:
                errors.append(f"{case_id}/{target_id}: passed result requires evidence")
            present_types = {item["type"] for item in result["evidence"]}
            missing_types = set(automation["required_evidence"]) - present_types
            if missing_types:
                errors.append(f"{case_id}/{target_id}: missing required evidence type(s) {', '.join(sorted(missing_types))}")
        elif status == "failed":
            if result["attempts"] < 1 or not result.get("failure_reason"):
                errors.append(f"{case_id}/{target_id}: failed result requires an attempt and failure_reason")
            if not any(item["status"] == "failed" for item in result["assertions"]):
                errors.append(f"{case_id}/{target_id}: failed result requires a failing assertion")
            if not result["evidence"]:
                errors.append(f"{case_id}/{target_id}: failed result requires evidence")
        elif status == "blocked":
            if not result.get("blocker"):
                errors.append(f"{case_id}/{target_id}: blocked result requires blocker")
        elif status == "flaky":
            if result["attempts"] < 2 or not result.get("failure_reason") or not result["evidence"]:
                errors.append(f"{case_id}/{target_id}: flaky result requires two attempts, failure_reason, and evidence")
        elif status == "not-run":
            if result["attempts"] != 0 or not result.get("blocker"):
                errors.append(f"{case_id}/{target_id}: not-run result requires zero attempts and blocker")

        if evidence_base_dir is not None:
            for evidence in result["evidence"]:
                evidence_path = _safe_evidence_path(evidence_base_dir, evidence["path"])
                if evidence_path is None:
                    errors.append(f"{case_id}/{target_id}: evidence path escapes run directory: {evidence['path']}")
                elif not evidence_path.is_file():
                    errors.append(f"{case_id}/{target_id}: evidence file does not exist: {evidence['path']}")
                elif sha256_file(evidence_path) != evidence["sha256"]:
                    errors.append(f"{case_id}/{target_id}: evidence hash mismatch: {evidence['path']}")

    if errors:
        raise ValidationFailure(errors)


def validate_results_file(results_path: Path, manifest_path: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    manifest = validate_manifest_file(manifest_path)
    results = load_json(results_path)
    errors = schema_errors(results, RESULTS_SCHEMA_PATH)
    if errors or not isinstance(results, dict):
        raise ValidationFailure(errors or ["$: execution results must be an object"])
    referenced_manifest = (results_path.parent / results["run"]["manifest_path"]).resolve()
    if referenced_manifest != manifest_path.resolve():
        raise ValidationFailure(["run.manifest_path does not resolve to the supplied manifest"])
    profile_path = _safe_evidence_path(results_path.parent, results["run"].get("execution_profile_path", ""))
    if profile_path is None:
        raise ValidationFailure(["run.execution_profile_path escapes the run directory"])
    if not profile_path.is_file():
        raise ValidationFailure([f"execution profile does not exist: {profile_path}"])
    if results["run"].get("execution_profile_sha256") != sha256_file(profile_path):
        raise ValidationFailure(["run.execution_profile_sha256 does not match execution-profile.json"])
    execution_profile, _ = validate_execution_profile_file(profile_path, manifest_path)
    validate_results_data(results, manifest, manifest_path, results_path.parent, execution_profile)
    return results, manifest


def write_text_atomic(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
        os.replace(temp_name, path)
        if current():
            current().invalidate(path)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def write_bytes_atomic(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(content)
        os.replace(temp_name, path)
        if current():
            current().invalidate(path)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise
