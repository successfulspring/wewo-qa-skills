from __future__ import annotations

import argparse
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from artifact_tools import (
    ValidationFailure,
    expected_runtime_requirement_ids,
    sha256_file,
    validate_execution_profile_data,
    validate_manifest_file,
    write_text_atomic,
)
from artifact_layout import case_workbook_path
import json


INPUT_VERSION = "execution-cases/1"


def is_external(manifest):
    return isinstance(manifest, dict) and manifest.get("schema_version") == INPUT_VERSION


def input_schema():
    """Reuse the execution fields; an Excel intake does not fabricate a design tree."""
    import copy
    from artifact_tools import load_schema, MANIFEST_SCHEMA_PATH, EXECUTION_PROFILE_SCHEMA_PATH
    shared = load_schema(MANIFEST_SCHEMA_PATH)
    names = ("generated_at", "project", "sources", "decisions", "runtime_requirements", "cases", "review")
    schema = {"$schema": shared["$schema"], "type": "object", "additionalProperties": False,
              "required": ["schema_version", *names, "intake"],
              "properties": {name: copy.deepcopy(shared["properties"][name]) for name in names},
              "$defs": copy.deepcopy(shared["$defs"])}
    schema["properties"].update(schema_version={"const": INPUT_VERSION}, intake={"$ref": "#/$defs/case_intake"})
    schema["$defs"]["case_intake"] = load_schema(EXECUTION_PROFILE_SCHEMA_PATH)["$defs"]["case_intake"]
    for name in ("test_case", "assertion"):
        schema["$defs"][name]["properties"]["test_point_refs"] = {"type": "array", "maxItems": 0}
    return schema


def validate_input_structure(manifest):
    from jsonschema import Draft202012Validator, FormatChecker
    from artifact_tools import _duplicates
    errors = ["execution input: " + e.message for e in Draft202012Validator(input_schema(), format_checker=FormatChecker()).iter_errors(manifest)]
    if errors:
        raise ValidationFailure(errors)
    cases = {c["id"]: c for c in manifest["cases"]}
    sources = {s["id"]: s for s in manifest["sources"]}
    decisions = {d["id"] for d in manifest["decisions"]}
    refs = {s["id"] + "#" + x["anchor"]: x["content"] for s in sources.values() for x in s["excerpts"]}
    items = manifest["intake"]["items"]
    workbooks = manifest["intake"]["workbooks"]
    for label, values in (("intake", [i["id"] for i in items]), ("workbook", [w["source_id"] for w in workbooks])):
        errors.extend("duplicate " + label + " id: " + value for value in _duplicates(values))
    if {w["source_id"] for w in workbooks} != set(sources):
        errors.append("every external source must identify its original workbook")
    for source in sources.values():
        if source["scope"] != "included" or source["read_status"] != "read":
            errors.append(source["id"] + ": intake requires complete reading; classify exclusions at item level")
        errors.extend(source["id"] + ": duplicate anchor " + value for value in _duplicates(x["anchor"] for x in source["excerpts"]))
    covered, mapped = set(), []
    target_ids = {t["id"] for t in manifest["project"]["targets"] if t["in_scope"]}
    excluded_refs = {r for i in items if i["disposition"] == "excluded" for r in i["source_refs"]}
    for item in items:
        covered.update(item["source_refs"])
        if not set(item["source_refs"]) <= set(refs):
            errors.append(item["id"] + ": unknown original source anchor")
        suites = set(item.get("suite_membership", []))
        if suites and ("full" not in suites or ("smoke" in suites and "regression" not in suites)):
            errors.append(item["id"] + ": intake suites require smoke <= regression <= full")
        if set(item.get("target_ids", [])) - target_ids:
            errors.append(item["id"] + ": unknown intake target")
        if item["disposition"] == "ready":
            mapped.append(item["case_id"])
            case = cases.get(item["case_id"])
            if case is None:
                errors.append(item["id"] + ": ready intake item has no executable case")
            elif (set(case["source_refs"]) - decisions != set(item["source_refs"]) or
                  set(case["suite_membership"]) != suites or
                  set(case["applicable_targets"]) != set(item["target_ids"])):
                errors.append(item["id"] + ": intake mapping differs from executable case sources/suites/targets")
            if excluded_refs.intersection(item["source_refs"]):
                errors.append(item["id"] + ": excluded source cannot enter an executable case; split mixed clauses with precise source evidence")
    if covered != set(refs):
        errors.append("intake must account for every original workbook segment, including headers, hidden sheets and notes")
    if set(mapped) != set(cases) or len(mapped) != len(set(mapped)):
        errors.append("intake must map every executable case exactly once")
    for case in cases.values():
        if any(set(a["target_ids"]) != set(case["applicable_targets"]) for a in case["assertions"]):
            errors.append(case["id"] + ": every target needs every planned outcome; separate genuinely different target scenarios")
    for decision in manifest["decisions"]:
        if decision["status"] != "confirmed":
            errors.append(decision["id"] + ": unconfirmed business decision cannot enter execution")
        if not set(decision.get("source_refs", [])) <= set(refs):
            errors.append(decision["id"] + ": clarification must reference original workbook anchors")
    if errors:
        raise ValidationFailure(errors)


def source_workbook_paths(manifest, manifest_path):
    return [(manifest_path.parent / w["path"]).resolve() for w in manifest["intake"]["workbooks"]]


def validate_input_files(manifest, manifest_path):
    """Bind literal source content and complete inventory; the model reviews meaning."""
    import tempfile
    from extract_source import Extractor
    sources = {s["id"]: s for s in manifest["sources"]}
    errors = []
    for record, path in zip(manifest["intake"]["workbooks"], source_workbook_paths(manifest, manifest_path)):
        if path.suffix.lower() not in {".xlsx", ".xlsm"}:
            errors.append(str(path) + ": provide a readable OOXML workbook/export; never execute macros")
            continue
        if not path.is_file() or sha256_file(path) != record["sha256"]:
            errors.append(str(path) + ": original workbook changed or unavailable; reconcile a new baseline/run")
            continue
        source = sources[record["source_id"]]
        if source.get("sha256") != record["sha256"]:
            errors.append(source["id"] + ": source hash differs from original workbook")
        try:
            with tempfile.TemporaryDirectory(prefix="wewo-qa-intake-") as directory:
                extracted = Extractor(path, source["id"], Path(directory) / "source.json", excel_cells=True).run()
            actual = {x["anchor"]: x["content"] for x in extracted["segments"]}
            if (actual.get("sheet:_baseline/cell:A1") == "format" and
                    any(k.startswith("sheet:_baseline/cell:A") and v == "manifest_sha256" for k, v in actual.items())):
                errors.append(source["id"] + ": generated Designer workbook must use its original baseline/edit review, not external intake")
            excerpts = {x["anchor"]: x["content"] for x in source["excerpts"]}
            if actual != excerpts:
                errors.append(source["id"] + ": literal workbook content/inventory differs from intake; reread before execution")
        except (OSError, ValueError, KeyError) as exc:
            errors.append(str(path) + ": cannot inspect workbook: " + str(exc))
    if errors:
        raise ValidationFailure(errors)


def case_input_digest(manifest, manifest_path, suite):
    if not is_external(manifest):
        return sha256_file(case_workbook_path(manifest_path, suite))
    import hashlib
    # Bind all source revisions; suite selection is separately frozen by the profile.
    validate_input_files(manifest, manifest_path)
    value = [(w["source_id"], w["sha256"]) for w in manifest["intake"]["workbooks"]]
    return hashlib.sha256(json.dumps(sorted(value), separators=(",", ":")).encode()).hexdigest()


def validate_case_inputs(manifest, manifest_path):
    if is_external(manifest):
        validate_input_files(manifest, manifest_path)
    else:
        from case_workbook import validate_case_workbooks
        validate_case_workbooks(manifest_path)


def blocked_input_items(manifest, suite, targets):
    return [i for i in manifest.get("intake", {}).get("items", []) if i["disposition"] == "blocked"
            and (not i.get("suite_membership") or suite in i["suite_membership"])
            and (not i.get("target_ids") or set(targets).intersection(i["target_ids"]))]


def inspect_input_main():
    parser = argparse.ArgumentParser(description="Inspect the shared case fields and Executor-owned Excel intake contract.")
    parser.add_argument("--schema", default="input", choices=("input", "project", "test_case", "assertion", "source", "runtime_requirement", "case_intake"))
    args = parser.parse_args()
    schema = input_schema()
    selected = schema if args.schema == "input" else schema["properties"]["project"] if args.schema == "project" else schema["$defs"][args.schema]
    print(json.dumps(selected, ensure_ascii=False, indent=2))
    return 0


def build_profile(
    manifest: dict[str, Any],
    manifest_path: Path,
    output_path: Path,
    suite: str,
    targets: list[str],
) -> dict[str, Any]:
    requirement_ids = expected_runtime_requirement_ids(manifest, suite, targets)
    relative_manifest = Path(os.path.relpath(manifest_path, output_path.parent)).as_posix()
    profile = {
        "schema_version": "1.2",
        "manifest_path": relative_manifest,
        "manifest_sha256": sha256_file(manifest_path),
        "case_workbook_sha256": case_input_digest(manifest, manifest_path, suite),
        "suite": suite,
        "targets": targets,
        "collected_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "bindings": [
            {"requirement_id": requirement_id, "status": "missing"}
            for requirement_id in sorted(requirement_ids)
        ],
    }
    from execution_readiness import draft_readiness
    profile.update(discovered_requirements=[],
        environments=[{"target_id":target, "name":"", "kind":"test", "entry":"", "build":"", "verified":False, "evidence":""} for target in targets],
        case_readiness=draft_readiness(manifest, suite, targets))
    validate_execution_profile_data(profile, manifest, manifest_path)
    return profile


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare a deduplicated Wewo QA execution-input profile.")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--suite", required=True, choices=("smoke", "regression", "full"))
    parser.add_argument("--target", action="append", required=True, dest="targets")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()

    manifest_path = args.manifest.resolve()
    output_path = args.output.resolve()
    try:
        if output_path.exists():
            raise ValidationFailure(["execution profile already exists; reconcile discovery in place or use a new run directory"])
        manifest = validate_manifest_file(manifest_path)
        validate_case_inputs(manifest, manifest_path)
        profile = build_profile(manifest, manifest_path, output_path, args.suite, args.targets)
    except ValidationFailure as exc:
        for error in exc.errors:
            print(f"ERROR: {error}")
        return 1

    write_text_atomic(output_path, json.dumps(profile, ensure_ascii=False, indent=2) + "\n")
    print(f"WROTE: {output_path}")
    print(f"MISSING: {len(profile['bindings'])} runtime requirement(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
