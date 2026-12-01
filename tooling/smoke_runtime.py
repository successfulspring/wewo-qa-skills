from __future__ import annotations

"""Maintenance check: use the bundled executable for complete artifact operations."""

import argparse
import json
import copy
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "tooling/runtime"), str(ROOT / "skills/wewo-qa-case-designer/scripts"), str(ROOT / "skills/wewo-qa-case-executor/scripts"), str(ROOT / "tests")]
from artifact_factory import artifact_set, execution_set, write_json, mutate_observation, initial_context, draft_set
from artifact_tools import sha256_file
from openpyxl import load_workbook
from runtime_version import VERSION


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime", required=True, type=Path)
    args = parser.parse_args()
    runtime = args.runtime.resolve()
    def run(*arguments, fail=False):
        result = subprocess.run([str(runtime), *map(str, arguments)], text=True, encoding="utf-8", errors="replace", capture_output=True, timeout=90)
        if (result.returncode != 0) != fail:
            raise RuntimeError(f"command {' '.join(map(str, arguments))}: {result.returncode}\n{result.stdout}\n{result.stderr}")
        return result.stdout
    if run("--version").strip() != f"wewo-qa {VERSION}":
        raise RuntimeError("runtime version does not match source")
    # Reuse the maintenance protocol fixture to exercise real process launch,
    # collection and complete-run rendering through the packaged executable.
    # Its observations are synthetic; this is not a product acceptance test.
    from test_workflow import NativeRunnerTests
    fixture = NativeRunnerTests()
    fixture.setUp()
    try:
        forbidden = copy.deepcopy(fixture.manifest)
        forbidden['cases'][0]['scope_review']['category'] = 'sage'
        forbidden_path = fixture.path.with_name('excluded-manifest.json')
        write_json(forbidden_path, forbidden)
        run('validate-design', forbidden_path, fail=True)
        plan_path = fixture.profile_path.with_name("native-plan.json")
        write_json(plan_path, fixture.plan)
        write_json(fixture.repo / "fixture-events.json", {
            "events": fixture.events,
            "report": '<testsuites><testsuite><testcase classname="Synthetic" name="acceptance"/></testsuite></testsuites>',
            "exit_code": 0,
        })
        run("run-native-tests", fixture.path, fixture.profile_path, plan_path)
        result_path = next(fixture.profile_path.parent.glob("execution-results.*.json"))
        run("validate-execution-results", result_path, fixture.path)
        run("judge-execution-results", result_path, fixture.path)
        judged_path = result_path.with_name(result_path.stem + ".judged.json")
        run("validate-execution-results", judged_path, fixture.path)
        run("render-execution-report", result_path, fixture.path, fail=True)
        run("summarize-execution", fixture.path, fixture.profile_path)
        summary_path = fixture.profile_path.with_name("execution-summary.json")
        run("render-execution-report", summary_path, fixture.path)
        book = load_workbook(fixture.profile_path.with_name("test-execution-report.xlsx"))
        if book["执行汇总"]["B3"].value != "PASSED" or book["执行历史"].max_row != 2:
            raise RuntimeError("native invocation was not preserved in the complete run report")
        book.close()
        original = json.loads(result_path.read_text(encoding="utf-8"))
        receipt_path = fixture.profile_path.parent / original["results"][0]["native_test"]["receipt_path"]
        fixture.plan["bindings"][0]["rerun"] = {
            "previous_receipt_sha256": sha256_file(receipt_path), "kind": "repeat",
            "reason": "Synthetic unmapped-report regression", "reset_note": "Synthetic fixture data rewritten"}
        write_json(plan_path, fixture.plan)
        write_json(fixture.repo / "fixture-events.json", {
            "events": fixture.events,
            "report": '<testsuite><testcase classname="Synthetic" name="acceptance"/><testcase classname="Unexpected" name="extra"><failure/></testcase></testsuite>',
            "exit_code": 1,
        })
        run("run-native-tests", fixture.path, fixture.profile_path, plan_path)
        blocked_path = next(p for p in fixture.profile_path.parent.glob("execution-results.*.json")
                            if p != result_path and not p.name.endswith(".judged.json"))
        blocked = json.loads(blocked_path.read_text(encoding="utf-8"))["results"][0]
        if blocked["status"] != "blocked" or "Unexpected::extra" not in blocked["blocker"]:
            raise RuntimeError("unmapped native failure incorrectly passed")
        run("judge-execution-results", blocked_path, fixture.path)
        run("summarize-execution", fixture.path, fixture.profile_path)
        run("render-execution-report", summary_path, fixture.path)
        book = load_workbook(fixture.profile_path.with_name("test-execution-report.xlsx"))
        if book["执行汇总"]["B3"].value != "INCOMPLETE" or book["执行历史"].max_row != 3:
            raise RuntimeError("unmapped native failure disappeared during judging or reporting")
        book.close()
        unfinished = fixture.profile_path.parent / "native" / "synthetic-unfinished"
        pending = json.loads(receipt_path.read_text(encoding="utf-8"))
        pending.pop("finished_at")
        pending["status"] = "running"
        write_json(unfinished / "receipt.json", pending)
        run("summarize-execution", fixture.path, fixture.profile_path, fail=True)
        run("run-native-tests", fixture.path, fixture.profile_path, plan_path, fail=True)
    finally:
        fixture.doCleanups()
    # Direct tool evidence uses the same packaged validation/report path without a runner.
    from test_executor_discovery import DirectExecutionTests
    direct = DirectExecutionTests()
    direct.setUp()
    try:
        run("validate-execution-results", direct.output, direct.path)
        run("judge-execution-results", direct.output, direct.path)
        run("summarize-execution", direct.path, direct.profile_path)
        summary = direct.profile_path.with_name("execution-summary.json")
        run("render-execution-report", summary, direct.path)
        book = load_workbook(direct.profile_path.with_name("test-execution-report.xlsx"))
        try:
            if book["执行汇总"]["B3"].value != "PASSED" or book["自动化实现"]["E2"].value:
                raise RuntimeError("direct execution requires code or failed to reach the complete run report")
        finally:
            book.close()
        direct.result["direct_execution"]["steps"].clear()
        direct.save()
        run("validate-execution-results", direct.output, direct.path, fail=True)
        direct.results["run"]["execution_status"] = "running"
        direct.save()
        run("summarize-execution", direct.path, direct.profile_path, fail=True)
    finally:
        direct.doCleanups()
    # The same native binary accepts human Excel without Designer artifacts.
    from test_executor_discovery import ExternalExcelExecutionTests
    external = ExternalExcelExecutionTests()
    external.setUp()
    try:
        run('inspect-execution-input', '--schema', 'case_intake')
        run('extract-source', external.source, '--source-id', 'SRC-001', '--excel-cells', '--output', external.root / 'read.json')
        run('prepare-execution-profile', external.path, '--suite', 'full', '--target', 'web-chrome', '--output', external.root / 'draft-profile.json')
        run('validate-execution-results', external.output, external.path)
        run('judge-execution-results', external.output, external.path)
        run('summarize-execution', external.path, external.profile_path)
        summary = external.profile_path.with_name('execution-summary.json')
        run('render-execution-report', summary, external.path)
        book = load_workbook(external.profile_path.with_name('test-execution-report.xlsx'))
        try:
            if book['执行汇总']['B3'].value != 'PASSED' or '用例来源' not in book.sheetnames:
                raise RuntimeError('human Excel failed the same evidence/report contract')
        finally:
            book.close()
        run('render-execution-report', summary, external.path, '--output', external.source, fail=True)
        external.source.write_bytes(external.source.read_bytes() + b'changed')
        run('validate-execution-results', external.output, external.path, fail=True)
    finally:
        external.doCleanups()
    # One authoritative file supports clarification, drafts, literal replies and atomic edits.
    with tempfile.TemporaryDirectory(prefix='wewo-qa-single-design-smoke-') as folder:
        state = Path(folder) / '.qa-state'; state.mkdir()
        design, path = initial_context(state)
        design['questions'][0]['blocking'] = True
        write_json(path, design)
        run('inspect-design', '--schema', 'list')
        run('inspect-design', '--schema', 'test_point')
        run('build-deliverables', state.parent, '--stage', 'clarification')
        output = state.parent / 'requirement-clarifications.xlsx'
        book = load_workbook(output)
        if [c.value for c in book['需求澄清'][2]] != ['编号', '需要你确认的问题', '你的答复', '状态', '确认结果']:
            raise RuntimeError('clarification did not render the compact reply view')
        book['需求澄清']['C3'] = 'Synthetic partial reply: still undecided.'
        book.save(output); book.close()
        packet = json.loads(run('import-clarification-workbook', path))
        if packet['responses'] != [{'question_id':'Q2.1', 'text':'Synthetic partial reply: still undecided.'}]:
            raise RuntimeError('literal clarification reply was lost')
        run('render-clarification-workbook', path, fail=True)
        design['questions'][0]['answers'].append({'text':packet['responses'][0]['text'],
            'evidence_ref':'synthetic://workbook/1','recorded_at':'2026-11-30T10:00:00Z'})
        request = state / 'work/candidate.json'; write_json(request, design)
        before = sha256_file(path)
        run('apply-design', path, '--input', request, '--base-sha256', before)
        run('apply-design', path, '--input', request, '--base-sha256', before, fail=True)
        run('build-deliverables', state.parent, '--stage', 'clarification')
    with tempfile.TemporaryDirectory(prefix='wewo-qa-draft-smoke-') as folder:
        state = Path(folder) / '.qa-state'; state.mkdir()
        design, _, _, path = draft_set(state)
        for case in design['cases']: case['suite_membership'].reverse()
        candidate = state / 'work/candidate.json'; write_json(candidate, design)
        run('apply-design', path, '--input', candidate, '--base-sha256', sha256_file(path))
        run('build-deliverables', state.parent, '--stage', 'draft')
        run('validate-deliverables', state.parent, '--draft')
        run('import-case-workbook', path)
        actual = json.loads((state / 'design.pending.json').read_text(encoding='utf-8'))
        if actual != json.loads(path.read_text(encoding='utf-8')):
            raise RuntimeError('draft suite roundtrip changed the design')
        run('validate-deliverables', state.parent, fail=True)
        run('prepare-execution-profile', path, '--suite', 'smoke', '--target', 'web-chrome',
            '--output', state / 'runs/blocked/execution-profile.json', fail=True)
    with tempfile.TemporaryDirectory(prefix="wewo-qa-smoke-") as folder:
        directory = Path(folder)
        manifest, path, profile, profile_path, results, results_path = execution_set(directory)
        # The extracted runtime must contain the language catalog and retain
        # typed Chinese literals while generating and importing English views.
        english_dir = directory / "english"
        _, _, english_manifest, english_path = artifact_set(english_dir, language="en")
        run("validate-design", english_dir / "design.json")
        run("render-test-points-xmind", english_dir / "design.json")
        run("render-test-points-xmind", english_dir / "design.json", "--format", "zen", "--output", english_dir / "points-zen.xmind")
        run("render-case-workbook", english_path)
        run("validate-case-workbook", english_path)
        run("import-case-workbook", english_path)
        imported = json.loads((english_dir / "design.pending.json").read_text(encoding="utf-8"))
        if imported != english_manifest:
            raise RuntimeError("English workbook roundtrip changed business data")
        english_book = load_workbook(english_dir / "test-cases.full.xlsx")
        try:
            if english_book["Test Cases"]["A1"].value != "Case ID":
                raise RuntimeError("English case workbook labels were not rendered")
        finally:
            english_book.close()
        run("validate-design", directory / "design.json")
        run("render-test-points-xmind", directory / "design.json")
        run("render-test-points-xmind", directory / "design.json", "--format", "zen", "--output", directory / "points-zen.xmind")
        run("validate-design", path)
        run("render-case-workbook", path)
        run("validate-case-workbook", path)
        # A new export changes the workbook container hash; bind this run to that export.
        workbook_hash = sha256_file(directory / "test-cases.smoke.xlsx")
        profile["case_workbook_sha256"] = workbook_hash
        write_json(profile_path, profile)
        results["run"]["case_workbook_sha256"] = workbook_hash
        results["run"]["execution_profile_sha256"] = sha256_file(profile_path)
        write_json(results_path, results)
        run("prepare-execution-profile", path, "--suite", "smoke", "--target", "web-chrome", "--output", results_path.parent / "missing-profile.json")
        run("validate-execution-profile", profile_path, path)
        run("validate-execution-results", results_path, path)
        run("judge-execution-results", results_path, path)
        run("validate-execution-results", results_path.with_name("execution-results.judged.json"), path)
        run("render-execution-report", results_path, path)
        # Missing planned checks must fail independently of a successful interaction.
        removed = results["results"][0]["assertions"].pop()
        write_json(results_path, results)
        run("validate-execution-results", results_path, path, fail=True)
        results["results"][0]["assertions"].append(removed)
        results["results"][0].update(status="failed", failure_reason="Controlled synthetic mismatch")
        removed.update(status="failed", actual="Synthetic mismatching outcome")
        mutate_observation(results["results"][0], removed, results_path.parent, "Synthetic mismatching outcome")
        # A falsely declared pass must be rejected, then judging must recover the
        # failing verdict from the evidence without changing the expected value.
        removed["status"] = "passed"
        results["results"][0]["status"] = "passed"
        write_json(results_path, results)
        run("validate-execution-results", results_path, path, fail=True)
        run("judge-execution-results", results_path, path, "--output", results_path.with_name("fault-judged.json"))
        run("validate-execution-results", results_path.with_name("fault-judged.json"), path)
        removed["status"] = "failed"
        results["results"][0]["status"] = "failed"
        write_json(results_path, results)
        run("render-execution-report", results_path, path)
        report = load_workbook(results_path.parent / "test-execution-report.xlsx")
        if report["执行汇总"]["B3"].value != "FAILED":
            raise RuntimeError("controlled mismatch did not fail the report gate")
        report.close()
        workbook = load_workbook(directory / "test-cases.smoke.xlsx")
        workbook["测试用例"]["C2"] = "Tester edit"
        workbook.save(directory / "test-cases.smoke.xlsx")
        workbook.close()
        run("validate-case-workbook", path, fail=True)
        run("import-case-workbook", path)
        pending = json.loads((directory / "design.pending.json").read_text(encoding="utf-8"))
        if pending["review"]["status"] != "pending" or not any(c["title"] == "Tester edit" for c in pending["cases"]):
            raise RuntimeError("Excel edit was not retained for review")
        run("validate-design", directory / "design.pending.json", fail=True)
        source = directory / "source.docx"
        from docx import Document
        document = Document()
        document.add_paragraph("Synthetic source rule")
        document.save(source)
        run("extract-source", source, "--source-id", "SRC-001", "--output", directory / "source.json")
        from pptx import Presentation
        presentation = Presentation()
        slide = presentation.slides.add_slide(presentation.slide_layouts[1])
        slide.shapes.title.text = "Synthetic flow"
        presentation.save(directory / "source.pptx")
        run("extract-source", directory / "source.pptx", "--source-id", "SRC-002", "--output", directory / "slides.json")
        from pypdf import PdfWriter
        writer = PdfWriter()
        writer.add_blank_page(width=100, height=100)
        writer.write(directory / "source.pdf")
        run("extract-source", directory / "source.pdf", "--source-id", "SRC-003", "--output", directory / "pdf.json")
        from PIL import Image
        Image.new("RGB", (10, 10), "white").save(directory / "source.png")
        run("extract-source", directory / "source.png", "--source-id", "SRC-004", "--output", directory / "image.json")
        run("extract-source", directory / "test-cases.smoke.xlsx", "--source-id", "SRC-005", "--output", directory / "excel-source.json")
        run("extract-source", directory / "test-points.xmind", "--source-id", "SRC-006", "--output", directory / "xmind-source.json")
        invalid = copy.deepcopy(manifest)
        invalid['review'] = {'status':'pending'}
        write_json(path, invalid)
        run('validate-design', path, fail=True)
    print("OK: bundled single design, literal replies/revision updates, draft delivery/execution rejection, direct/native execution and summary, extraction, XMind, suite workbook roundtrip, profile, assertion rejection and failure report smoke")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
