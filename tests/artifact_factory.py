from __future__ import annotations

import json
import os
from pathlib import Path

from artifact_tools import load_json, sha256_file
from case_workbook import module_paths, render_case_workbook
from artifact_layout import SUITES
from prepare_execution_profile import build_profile


ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests" / "fixtures"


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def seal_synthetic_cases(manifest):
    manifest['review'].setdefault('notes', 'Synthetic fixture review; not a product review.')


def artifact_set(directory: Path, *, language=None):
    design = load_json(FIXTURES / 'design.json')
    if language:
        design['project']['output_language'] = language
    path = directory / 'design.json'
    write_json(path, design)
    for suite in SUITES:
        (directory / f'test-cases.{suite}.xlsx').write_bytes(render_case_workbook(design, sha256_file(path), module_paths(design), suite))
    return design, design, design, path


def draft_set(directory, *, language=None):
    design = load_json(FIXTURES / 'design.json')
    if language:
        design['project']['output_language'] = language
    design['stage'] = 'draft'
    design['review'] = {'status': 'pending'}
    design['questions'].insert(0, {'id':'Q2.1', 'description':'Which member name is displayed?',
        'impact':'Nickname assertion only', 'source_refs':['SRC-001'], 'status':'open', 'answers':[]})
    leaf = design['tree']['children'][0]['children'][1]
    leaf.update(status='pending', question_refs=['Q2.1'])
    leaf['verification'].pop('expected')
    assertion = design['cases'][0]['assertions'][1]
    assertion.update(status='pending', question_refs=['Q2.1'])
    assertion.pop('expected'); assertion.pop('check')
    design['cases'][0]['steps'][-1]['expected'] = 'Known home result; displayed member name pending Q2.1.'
    path = directory / 'design.json'
    write_json(path, design)
    return design, design, design, path


def initial_context(directory):
    design, _, _, path = draft_set(directory)
    design.update(stage='clarification', cases=[], runtime_requirements=[])
    design.pop('tree'); design.pop('confirmation')
    write_json(path, design)
    return design, path


def seal_synthetic_profile(profile, environment=None):
    """Synthetic validator fixture only; no real discovery or authorization."""
    environment = environment or {"name":"Synthetic QA", "kind":"test", "build":"fixture"}
    for env in profile["environments"]:
        env.update(environment, entry=environment.get("entry", "synthetic://fixture"), verified=True,
                   evidence="Synthetic fixture identity, not a live environment check.")
    for readiness in profile["case_readiness"]:
        if readiness["status"] != "manual":
            readiness["status"] = "ready"
        for check in readiness["checks"]:
            check.update(status="verified",detail="Synthetic protocol fixture: " + check["area"])


def execution_set(directory: Path, suite="smoke", targets=None):
    _, _, manifest, manifest_path = artifact_set(directory)
    targets = targets or ["web-chrome"]
    run_dir = directory / "runs" / "synthetic-run"
    profile_path = run_dir / "execution-profile.json"
    profile = build_profile(manifest, manifest_path, profile_path, suite, targets)
    needs = {r["id"]: r for r in manifest["runtime_requirements"]}
    for binding in profile["bindings"]:
        req = needs[binding["requirement_id"]]
        binding.update(status="resolved", source=req["collection"])
        if req["sensitive"]:
            binding["session_ref"] = "synthetic-session-reference"
        else:
            binding["value"] = "synthetic:" + binding["requirement_id"]
    seal_synthetic_profile(profile)
    write_json(profile_path, profile)
    results = {"schema_version": "1.3", "run": {
        "run_id": "synthetic-run", "manifest_path": Path(os.path.relpath(manifest_path, run_dir)).as_posix(),
        "manifest_sha256": sha256_file(manifest_path), "case_workbook_sha256": sha256_file(directory / f"test-cases.{suite}.xlsx"),
        "execution_profile_path": "execution-profile.json", "execution_profile_sha256": sha256_file(profile_path),
        "suite": suite, "targets": targets, "environment": {"name": "Synthetic QA", "kind": "test", "build": "fixture"},
        "started_at": "2026-09-04T10:00:00+08:00", "finished_at": "2026-09-04T10:01:00+08:00",
    }, "results": []}
    for case in manifest["cases"]:
        if suite not in case["suite_membership"]:
            continue
        for target in case["applicable_targets"]:
            if target not in targets:
                continue
            auto = next(a for a in case["automation"] if a["target_id"] == target)
            result = {"case_id": case["id"], "target_id": target, "status": "passed", "attempts": 1, "tool": "synthetic-test-fixture", "assertions": [], "evidence": [], "observed": "Synthetic observations, not a product execution."}
            if auto["feasibility"] == "manual":
                result.update(status="not-run", attempts=0, blocker="manual-only")
            else:
                types = set(auto["required_evidence"])
                planned = [a for a in case["assertions"] if target in a["target_ids"]]
                types.update(t for a in planned for t in a["required_evidence"])
                for i, kind in enumerate(sorted(types), 1):
                    evidence = {"id": f"EV-{i}", "type": kind, "path": f"evidence/{case['id']}-{target}-{kind}.txt", "description": "Synthetic validator evidence"}
                    evidence_path = run_dir / evidence["path"]
                    evidence_path.parent.mkdir(parents=True, exist_ok=True)
                    evidence_path.write_text("Synthetic fixture only", encoding="utf-8")
                    evidence["sha256"] = sha256_file(evidence_path)
                    result["evidence"].append(evidence)
                for a in planned:
                    eid = "UI-" + a["id"]
                    evidence = {"id":eid, "type":"tool-output", "path":f"evidence/{case['id']}-{target}-{a['id']}.json", "description":"Synthetic UI output; not a real product run"}
                    record = {"format":"wewo-qa-ui-observation/1", "run_id":results["run"]["run_id"], "case_id":case["id"], "target_id":target, "attempt":1, "subject":"synthetic-account", "location":a["observation"], "captured_at":"2026-09-04T10:00:30+08:00", "tool":result["tool"], "raw":{"value":a["check"]["expected_value"]}}
                    write_json(run_dir / evidence["path"], record)
                    evidence["sha256"] = sha256_file(run_dir / evidence["path"])
                    linked = [e["id"] for e in result["evidence"] if e["type"] in a["required_evidence"]] + [eid]
                    result["evidence"].append(evidence)
                    result["assertions"].append({"assertion_id": a["id"], "description": a["description"], "expected": a["expected"], "actual": a["expected"], "status": "passed", "evidence_refs":linked, "observations":[{"attempt":1,"phase":"after","evidence_id":eid,"pointer":"/raw/value"}]})
            results["results"].append(result)
    result_path = run_dir / "execution-results.json"
    write_json(result_path, results)
    return manifest, manifest_path, profile, profile_path, results, result_path


def mutate_observation(result, assertion, run_dir, value):
    observation = assertion["observations"][-1]
    evidence = next(e for e in result["evidence"] if e["id"] == observation["evidence_id"])
    path = run_dir / evidence["path"]
    record = load_json(path)
    record["raw"]["value"] = value
    write_json(path, record)
    evidence["sha256"] = sha256_file(path)


def external_case_set(directory, manifest=None):
    """Synthetic human workbook plus independently reviewable execution mapping."""
    import copy
    from openpyxl import Workbook
    from openpyxl.comments import Comment
    from extract_source import Extractor
    from prepare_execution_profile import INPUT_VERSION
    original = copy.deepcopy(manifest or load_json(FIXTURES / 'design.json'))
    names = ('generated_at', 'project', 'sources', 'decisions', 'runtime_requirements', 'cases', 'review')
    data = {k: original[k] for k in names}
    data.update(schema_version=INPUT_VERSION, decisions=[])
    directory.mkdir(parents=True, exist_ok=True)
    source = directory / '人工功能用例.xlsx'
    book = Workbook(); sheet = book.active; sheet.title = '功能用例'
    sheet.append(['原始编号', '用例名称', '前置条件', '测试数据', '操作步骤', '预期结果', '用例集合'])
    items = [{'id':'header','title':'Column labels','source_refs':['SRC-001#sheet:功能用例/cell:' + col + '1' for col in 'ABCDEFG'],
              'disposition':'context','reason':'Workbook headers, not a test.'}]
    for number, case in enumerate(data['cases'], 2):
        case['test_point_refs'] = []
        for assertion in case['assertions']: assertion['test_point_refs'] = []
        refs = ['SRC-001#sheet:功能用例/cell:' + col + str(number) for col in 'ABCDEFG']
        case['source_refs'] = refs
        original_id = '人工-' + str(number - 1)
        sheet.append([original_id, case['title'], '\n'.join(case['preconditions']), '\n'.join(case['test_data']),
                      '\n'.join(s['action'] for s in case['steps']), '\n'.join(a['expected'] for a in case['assertions']),
                      ','.join(case['suite_membership'])])
        items.append({'id':original_id, 'original_id':original_id, 'title':case['title'], 'source_refs':list(refs),
                      'disposition':'ready', 'reason':'Synthetic source/step/oracle fidelity review.', 'case_id':case['id'],
                      'suite_membership':list(case['suite_membership']), 'target_ids':list(case['applicable_targets'])})
    sheet['A1'].comment = Comment('Synthetic workbook; contains no real business data.', 'Test')
    hidden = book.create_sheet('说明'); hidden.sheet_state = 'hidden'; hidden.append(['Synthetic baseline notes'])
    hidden.merge_cells('A1:B1')
    book.save(source); book.close()
    extraction = Extractor(source,'SRC-001',directory / 'cache.json',excel_cells=True).run()
    known = {r for i in items for r in i['source_refs']}
    for index, segment in enumerate(extraction['segments']):
        ref = 'SRC-001#' + segment['anchor']
        if ref not in known:
            items.append({'id':'context-' + str(index),'title':segment['anchor'],'source_refs':[ref],
                          'disposition':'context','reason':'Synthetic note/layout inspected; no additional case.'})
    data['sources'] = [{'id':'SRC-001','title':'人工功能用例','type':'spreadsheet','locator':str(source),
                        'sha256':sha256_file(source),'authority':'authoritative','scope':'included','read_status':'read',
                        'excerpts':[{'anchor':s['anchor'],'content':s['content']} for s in extraction['segments']]}]
    data['intake'] = {'coverage':'provided-cases-only','workbooks':[{'source_id':'SRC-001','path':source.name,'sha256':sha256_file(source)}], 'items':items}
    path = directory / 'execution-cases.json'; write_json(path,data)
    return data,path,source
