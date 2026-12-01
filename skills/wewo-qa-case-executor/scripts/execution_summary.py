"""Aggregate immutable invocations; never discard earlier failing evidence."""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
from pathlib import Path

from artifact_tools import (ValidationFailure, load_json, sha256_file, write_text_atomic,
                            validate_execution_profile_file, validate_results_file, _parse_datetime)
from execution_readiness import selected_pairs
from native_execution import invocation_receipts


def asset_signature(receipt, binding):
    entries = {b["asset"].replace("\\", "/") for b in receipt["bindings"]}
    own = binding["asset"].replace("\\", "/")
    relevant = [(a["path"],a["sha256"]) for a in receipt["assets"] if a["path"] == own or a["path"] not in entries]
    return hashlib.sha256(json.dumps(sorted(relevant)).encode()).hexdigest()


def direct_invocations(base):
    """Discover original direct attempts, including unfinished work, in the existing result tree."""
    found = []
    for path in sorted(base.glob("execution-results.*.json")):
        if path.name.endswith(".judged.json"):
            original = path.with_name(path.name.replace(".judged.json", ".json"))
            if not original.is_file():
                raise ValidationFailure(["judged invocation has no original results: " + path.name])
            continue
        data = load_json(path)
        run = data.get("run", {})
        ident = run.get("invocation_id", "")
        if path.name != "execution-results." + ident + ".json" or run.get("run_id") != base.name:
            raise ValidationFailure(["result does not identify its actual invocation: " + path.name])
        if run.get("execution_mode") == "direct":
            if run.get("execution_status") == "running":
                raise ValidationFailure(["unfinished direct invocation; preserve and recover original evidence: " + ident])
            found.append((path,data))
        elif not (base / "native" / ident / "receipt.json").is_file():
            raise ValidationFailure(["invocation has neither direct execution nor a native receipt: " + ident])
    return sorted(found,key=lambda item:(_parse_datetime(item[1]["run"]["started_at"]),item[0].name))


def judgment_inputs(data):
    original = copy.deepcopy(data)
    for result in original["results"]:
        for key in ("status","failure_reason","blocker"):
            result.pop(key,None)
        for assertion in result["assertions"]:
            for key in ("actual","status","reason","judgments"):
                assertion.pop(key,None)
    return original


def aggregate(manifest_path, profile_path):
    profile, manifest = validate_execution_profile_file(profile_path, manifest_path)
    if profile["schema_version"] != "1.2":
        raise ValidationFailure(["run aggregation requires profile 1.2; retain legacy reports as historical evidence"])
    base = profile_path.parent
    sources, history, unexecuted = [], {}, {}
    receipts = invocation_receipts(base)
    direct = direct_invocations(base)
    started = finished = profile["collected_at"]
    for receipt_path in receipts:
        receipt = load_json(receipt_path)
        ident = receipt_path.parent.name
        raw = base / ("execution-results." + ident + ".json")
        judged = base / ("execution-results." + ident + ".judged.json")
        if not raw.is_file():
            raise ValidationFailure(["invocation has no result file; recover its original evidence before summarizing: " + ident])
        validate_results_file(raw, manifest_path)
        path = judged if judged.is_file() else raw
        results, _ = validate_results_file(path, manifest_path)
        if receipt["profile_sha256"] != sha256_file(profile_path) or receipt["manifest_sha256"] != sha256_file(manifest_path):
            raise ValidationFailure(["invocation belongs to a different frozen profile or case baseline"])
        if results["run"].get("invocation_id") != ident or results["run"]["run_id"] != base.name:
            raise ValidationFailure(["result does not identify its actual invocation"])
        receipt_hash = sha256_file(receipt_path)
        if not sources:
            started = receipt["started_at"]
        finished = max(finished, receipt["finished_at"], key=_parse_datetime)
        source = {"invocation_id":ident, "receipt":receipt_path.relative_to(base).as_posix(), "receipt_sha256":receipt_hash,
                  "original":raw.name, "original_sha256":sha256_file(raw), "results":path.name, "results_sha256":sha256_file(path)}
        sources.append(source)
        for binding in receipt["bindings"]:
            pair = (binding["case_id"],binding["target_id"])
            result = next(r for r in results["results"] if (r["case_id"],r["target_id"]) == pair)
            if result.get("native_test", {}).get("receipt_sha256") != receipt_hash:
                raise ValidationFailure(["result replaced its original native execution mapping"])
            previous = history.setdefault(pair, [])
            rerun = binding.get("rerun", {})
            if previous and rerun.get("previous_receipt_sha256") != previous[-1]["receipt_sha256"]:
                raise ValidationFailure(["invocation history omits or mislinks an earlier attempt"])
            if not previous and rerun:
                raise ValidationFailure(["rerun has no preserved initial attempt"])
            previous.append({"source":path.name, "receipt_sha256":receipt_hash, "mode":"native",
                             "asset_signature":asset_signature(receipt,binding), "status":result["status"],
                             "rerun":rerun, "result":copy.deepcopy(result)})
    for raw, original in direct:
        validate_results_file(raw, manifest_path)
        judged = raw.with_name(raw.stem + ".judged.json")
        path = judged if judged.is_file() else raw
        results, _ = validate_results_file(path, manifest_path)
        if judgment_inputs(original) != judgment_inputs(results):
            raise ValidationFailure(["judged direct result changed original actions, observations or lifecycle"])
        invocation = results["run"]
        if not sources:
            started = invocation["started_at"]
        started = min(started,invocation["started_at"],key=_parse_datetime)
        finished = max(finished,invocation["finished_at"],key=_parse_datetime)
        original_hash = sha256_file(raw)
        sources.append({"invocation_id":invocation["invocation_id"],"mode":"direct",
                        "original":raw.name,"original_sha256":original_hash,
                        "results":path.name,"results_sha256":sha256_file(path)})
        for result in results["results"]:
            if result["attempts"] == 0:
                unexecuted[(result["case_id"],result["target_id"])] = copy.deepcopy(result)
                continue
            pair = (result["case_id"],result["target_id"])
            previous = history.setdefault(pair,[])
            rerun = result["direct_execution"].get("rerun",{})
            if previous and previous[-1]["mode"] != "direct":
                raise ValidationFailure(["changing direct/scripted execution for the same case requires a new linked run"])
            if previous and rerun.get("previous_results_sha256") != previous[-1]["original_sha256"]:
                raise ValidationFailure(["direct invocation history omits or mislinks an earlier attempt"])
            if not previous and rerun:
                raise ValidationFailure(["direct rerun has no preserved initial attempt"])
            if rerun.get("kind") == "retry" and any(a["rerun"].get("kind") == "retry" for a in previous):
                raise ValidationFailure(["only one controlled direct retry is allowed; retain the result and investigate"])
            saved = copy.deepcopy(result)
            saved["execution_source"] = path.name
            previous.append({"source":path.name,"original_sha256":original_hash,"mode":"direct",
                             "asset_signature":"direct","status":result["status"],"rerun":rerun,"result":saved})
    run = {"run_id":base.name,"manifest_path":profile["manifest_path"],"manifest_sha256":sha256_file(manifest_path),
           "execution_profile_path":profile_path.name,"execution_profile_sha256":sha256_file(profile_path),
           "case_workbook_sha256":profile["case_workbook_sha256"],"suite":profile["suite"],"targets":profile["targets"],
           "environments":profile["environments"],"environment":{k:profile["environments"][0][k] for k in ("name","kind","build")},
           "started_at":started,"finished_at":finished}
    if profile.get("notes"):
        run["notes"] = profile["notes"]
    presentation, pair_records, history_rows = [], [], []
    for case,target,auto in selected_pairs(manifest,profile["suite"],profile["targets"]):
        attempts = history.get((case["id"],target), [])
        if attempts:
            latest = attempts[-1]
            result = copy.deepcopy(latest["result"])
            previous_failures = [a for a in attempts[:-1] if a["status"] == "failed"]
            note = ""
            if result["status"] == "passed" and previous_failures:
                if any(a["asset_signature"] == latest["asset_signature"] for a in previous_failures):
                    result["status"] = "flaky"
                    note = "Equivalent execution/environment attempts include failure and pass; inspect all preserved evidence."
                elif latest["rerun"].get("kind") != "test-repair":
                    result["status"] = "blocked"
                    note = "Earlier failure followed by changed test assets without a documented test repair."
                else:
                    note = "Current test revision passed after a documented test repair; original failures are retained. " + latest["rerun"]["reason"]
            if note:
                result["history_note"] = note
                if result["status"] == "blocked":
                    result["blocker"] = note
                elif result["status"] == "flaky":
                    result["failure_reason"] = note
            result["attempts"] = len(attempts)
        else:
            readiness = next(r for r in profile["case_readiness"] if (r["case_id"],r["target_id"]) == (case["id"],target))
            result = unexecuted.get((case["id"],target)) or {"case_id":case["id"],"target_id":target,"status":"not-run" if auto["feasibility"] == "manual" else "blocked",
                      "attempts":0,"tool":"","assertions":[],"evidence":[],
                      "blocker":("manual-only: " if auto["feasibility"] == "manual" else "") + (readiness["reason"] or "No recorded execution; required readiness or execution evidence is incomplete.")}
        presentation.append(result)
        pair_records.append({"case_id":case["id"],"target_id":target,"status":result["status"],"attempts":len(attempts),
                             "latest_source":attempts[-1]["source"] if attempts else "","note":result.get("history_note",result.get("blocker",""))})
        for number, attempt in enumerate(attempts,1):
            history_rows.append({"case_id":case["id"],"target_id":target,"attempt":number,"status":attempt["status"],
                                 "source":attempt["source"],"kind":attempt["rerun"].get("kind","initial"),
                                 "reason":attempt["rerun"].get("reason",""),"reset_note":attempt["rerun"].get("reset_note","")})
    summary = {"format":"wewo-qa-run-summary/1","run":run,"sources":sources,"pairs":pair_records}
    view = {"run":run,"results":presentation,"history":history_rows,"readiness":copy.deepcopy(profile["case_readiness"])}
    return summary, view, manifest


def load_summary(path, manifest_path):
    saved = load_json(path)
    expected, view, manifest = aggregate(manifest_path, path.parent / "execution-profile.json")
    if saved != expected:
        raise ValidationFailure(["run summary is stale or modified; regenerate it from every preserved invocation"])
    return view, manifest


def main():
    parser = argparse.ArgumentParser(description="Summarize every direct and scripted invocation, including failures and unexecuted scope.")
    parser.add_argument("manifest",type=Path)
    parser.add_argument("profile",type=Path)
    parser.add_argument("--output",type=Path)
    args = parser.parse_args()
    profile = args.profile.resolve()
    output = args.output.resolve() if args.output else profile.with_name("execution-summary.json")
    if output.parent != profile.parent or output.name != "execution-summary.json":
        raise ValidationFailure(["summary belongs at execution-summary.json in the same run directory"])
    summary, _, _ = aggregate(args.manifest.resolve(),profile)
    write_text_atomic(output,json.dumps(summary,ensure_ascii=False,indent=2)+"\n")
    print("WROTE: " + str(output))
    return 0
