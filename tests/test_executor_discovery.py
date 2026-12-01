from __future__ import annotations

import copy
import io
import json
import subprocess
import sys
import unittest
from unittest.mock import patch
from openpyxl import load_workbook

import test_workflow as workflow
from artifact_factory import write_json, seal_synthetic_cases, seal_synthetic_profile, execution_set, mutate_observation
from case_workbook import render_case_workbooks
from artifact_tools import ValidationFailure, sha256_file, validate_execution_profile_file, validate_results_file
from prepare_execution_profile import build_profile
from native_execution import execute
from execution_summary import aggregate, load_summary
from render_execution_report import automatic_gate, render_report
from judge_execution_results import judge


class ExecutorDiscoveryTests(unittest.TestCase):
    setUp = workflow.NativeRunnerTests.setUp
    run_fixture = workflow.NativeRunnerTests.run_fixture

    def test_draft_discovery_cannot_start_a_runner(self):
        draft = build_profile(self.manifest,self.path,self.profile_path,"smoke",["web-chrome"])
        write_json(self.profile_path,draft)
        self.plan["profile_sha256"] = sha256_file(self.profile_path)
        with patch("native_execution.subprocess.run") as runner:
            with self.assertRaisesRegex(ValidationFailure,"readiness is pending"):
                execute(self.plan,self.path,self.profile_path)
            runner.assert_not_called()

    def test_discovered_need_blocks_only_its_ready_pair_until_resolved(self):
        requirement = {"id":"RT-EXTRA-DATA","name":"Prepared account","kind":"test-data","scope":"case",
                       "description":"Observed missing isolated account","sensitive":False,"collection":"user-input"}
        # Reuse an existing schema-supported data kind rather than invent one.
        requirement["kind"] = next(r["kind"] for r in self.manifest["runtime_requirements"] if not r["sensitive"])
        self.profile["discovered_requirements"].append(requirement)
        self.profile["case_readiness"][0]["runtime_requirement_refs"].append(requirement["id"])
        self.profile["bindings"].append({"requirement_id":requirement["id"],"status":"missing"})
        write_json(self.profile_path,self.profile)
        with self.assertRaisesRegex(ValidationFailure,"unresolved execution prerequisites"):
            validate_execution_profile_file(self.profile_path,self.path)
        self.profile["case_readiness"][0].update(status="blocked",reason="Isolated account is unavailable")
        write_json(self.profile_path,self.profile)
        validate_execution_profile_file(self.profile_path,self.path)
        summary,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(view["results"][0]["status"],"blocked")
        self.assertIn("Isolated account",view["results"][0]["blocker"])
        self.assertEqual(automatic_gate(view,self.manifest),"INCOMPLETE")

    def test_ready_requires_observation_and_verified_environment(self):
        self.profile["case_readiness"][0]["checks"][1].update(status="not-applicable",detail="No observation route")
        self.profile["environments"][0]["verified"] = False
        write_json(self.profile_path,self.profile)
        with self.assertRaisesRegex(ValidationFailure,"verified target environment"):
            validate_execution_profile_file(self.profile_path,self.path)

    def test_runtime_route_cannot_replace_reviewed_ui_evidence(self):
        self.plan["bindings"][0]["route"] = "api"
        with self.assertRaisesRegex(ValidationFailure,"evidence surface"):
            execute(self.plan,self.path,self.profile_path)

    def test_independent_workspace_runs_without_product_repository(self):
        self.assertFalse((self.repo/".git").exists())
        _,results = self.run_fixture()
        self.assertEqual(results["results"][0]["status"],"passed")
        summary,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"PASSED")
        self.assertEqual(len(summary["sources"]),1)

    def test_cleanup_failure_survives_judging_and_report_gate(self):
        self.runner.write_text(self.runner.read_text(encoding="utf-8").replace('data.get("cleanup_status","passed")','"failed"'),encoding="utf-8")
        self.plan["bindings"][0]["asset_sha256"] = sha256_file(self.runner)
        _,results = self.run_fixture()
        result = results["results"][0]
        self.assertTrue(all(a["status"] == "passed" for a in result["assertions"]))
        self.assertEqual(result["status"],"blocked")
        self.assertEqual(judge(results,self.manifest,self.profile_path.parent)["results"][0]["status"],"blocked")
        _,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"INCOMPLETE")

    def test_wrong_actual_build_cannot_produce_business_pass(self):
        self.runner.write_text(self.runner.read_text(encoding="utf-8").replace('build=env["build"]','build="wrong-build"'),encoding="utf-8")
        self.plan["bindings"][0]["asset_sha256"] = sha256_file(self.runner)
        _,results = self.run_fixture()
        self.assertEqual(results["results"][0]["status"],"blocked")
        self.assertTrue(all(a["status"] == "not-evaluated" for a in results["results"][0]["assertions"]))

    def test_equivalent_failure_then_pass_is_flaky_in_whole_run(self):
        events = copy.deepcopy(self.events)
        events[0]["value"] = "Observed controlled mismatch"
        self.run_fixture(events=events)
        self.run_fixture()
        summary,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(view["results"][0]["status"],"flaky")
        self.assertEqual(len(view["history"]),2)
        self.assertEqual(automatic_gate(view,self.manifest),"INCOMPLETE")
        book = load_workbook(io.BytesIO(render_report(view,self.manifest,results_dir=self.profile_path.parent,report_dir=self.root)))
        self.assertEqual(book["执行历史"].max_row,3)
        book.close()

    def test_missing_invocation_results_cannot_be_hidden(self):
        path,_ = self.run_fixture()
        path.unlink()
        with self.assertRaisesRegex(ValidationFailure,"no result file"):
            aggregate(self.path,self.profile_path)

    def test_interrupt_preserves_evidence_and_requires_linked_rerun(self):
        run = subprocess.run
        def interrupt_after_run(*args, **kwargs):
            run(*args, **kwargs)
            raise KeyboardInterrupt()
        with patch("native_execution.subprocess.run", side_effect=interrupt_after_run):
            with self.assertRaises(KeyboardInterrupt):
                self.run_fixture()
        base = self.profile_path.parent
        receipt_path = next((base / "native").glob("*/receipt.json"))
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        self.assertEqual(receipt["interruption"], "KeyboardInterrupt")
        self.assertIn("report", receipt)
        output = base / ("execution-results." + receipt_path.parent.name + ".json")
        results, _ = validate_results_file(output, self.path)
        self.assertEqual(results["results"][0]["status"], "blocked")
        self.assertTrue(all(a["status"] == "passed" for a in results["results"][0]["assertions"]))
        self.assertEqual(judge(results, self.manifest, base)["results"][0]["status"], "blocked")
        _, view, _ = aggregate(self.path, self.profile_path)
        self.assertEqual(automatic_gate(view, self.manifest), "INCOMPLETE")
        original = receipt_path.read_bytes()
        with patch("native_execution.subprocess.run") as runner:
            with self.assertRaisesRegex(ValidationFailure, "repeat requires a link"):
                execute(self.plan, self.path, self.profile_path)
            runner.assert_not_called()
        self.run_fixture()
        summary, view, _ = aggregate(self.path, self.profile_path)
        self.assertEqual(len(summary["sources"]), 2)
        self.assertEqual([r["status"] for r in view["history"]], ["blocked", "passed"])
        self.assertEqual(receipt_path.read_bytes(), original)

    def test_abrupt_process_exit_leaves_a_durable_unfinished_invocation(self):
        plan_path = self.root / "plan.json"
        write_json(plan_path, self.plan)
        write_json(self.repo / "fixture-events.json", {"events": self.events,
            "report": '<testsuite><testcase classname="Synthetic" name="acceptance"/></testsuite>', "exit_code": 0})
        code = '''import json, os, sys
from pathlib import Path
root = Path(sys.argv[1])
sys.path[:0] = [str(root / p) for p in ("tooling/runtime", "skills/wewo-qa-case-designer/scripts", "skills/wewo-qa-case-executor/scripts")]
import native_execution
run = native_execution.subprocess.run
def terminate_after_run(*args, **kwargs):
    run(*args, **kwargs)
    os._exit(17)
native_execution.subprocess.run = terminate_after_run
native_execution.execute(json.loads(Path(sys.argv[4]).read_text(encoding="utf-8")), Path(sys.argv[2]), Path(sys.argv[3]))
'''
        process = subprocess.run([sys.executable, "-B", "-c", code, str(workflow.ROOT),
                                  str(self.path), str(self.profile_path), str(plan_path)],
                                 capture_output=True, text=True, timeout=30)
        self.assertEqual(process.returncode, 17, process.stderr)
        invocation = next((self.profile_path.parent / "native").iterdir())
        self.assertTrue((invocation / "report.xml").is_file())
        self.assertTrue((invocation / "receipt.json").is_file())
        original = (invocation / "receipt.json").read_bytes()
        with self.assertRaisesRegex(ValidationFailure, "unfinished native invocation"):
            aggregate(self.path, self.profile_path)
        with patch("native_execution.subprocess.run") as runner:
            with self.assertRaisesRegex(ValidationFailure, "unfinished native invocation"):
                execute(self.plan, self.path, self.profile_path)
            runner.assert_not_called()
        self.assertEqual((invocation / "receipt.json").read_bytes(), original)

    def test_invocation_directory_without_receipt_cannot_disappear(self):
        orphan = self.profile_path.parent / "native" / "interrupted-before-receipt"
        orphan.mkdir(parents=True)
        with self.assertRaisesRegex(ValidationFailure, "unfinished native invocation"):
            aggregate(self.path, self.profile_path)
        with patch("native_execution.subprocess.run") as runner:
            with self.assertRaisesRegex(ValidationFailure, "unfinished native invocation"):
                execute(self.plan, self.path, self.profile_path)
            runner.assert_not_called()

    def test_unmapped_native_failure_stays_incomplete_through_judging_and_export(self):
        report = '<testsuite><testcase classname="Synthetic" name="acceptance"/><testcase classname="Unexpected" name="extra"><failure/></testcase></testsuite>'
        output, results = self.run_fixture(report=report, exit_code=1)
        result = results["results"][0]
        self.assertEqual(result["status"], "blocked")
        self.assertIn("Unexpected::extra", result["blocker"])
        self.assertTrue(all(a["status"] == "passed" for a in result["assertions"]))
        judged = judge(results, self.manifest, output.parent)
        self.assertEqual(judged["results"][0]["status"], "blocked")
        write_json(output.with_name(output.stem + ".judged.json"), judged)
        _, view, _ = aggregate(self.path, self.profile_path)
        self.assertEqual(automatic_gate(view, self.manifest), "INCOMPLETE")
        book = load_workbook(io.BytesIO(render_report(view, self.manifest)))
        try:
            self.assertEqual(book["执行汇总"]["B3"].value, "INCOMPLETE")
            self.assertIn("Unexpected::extra", book["用例结果"]["I2"].value)
        finally:
            book.close()
        forged = copy.deepcopy(results)
        forged["results"][0]["status"] = "passed"
        forged["results"][0].pop("blocker", None)
        forged_path = output.with_name("forged.json")
        write_json(forged_path, forged)
        with self.assertRaisesRegex(ValidationFailure, "unmapped native test"):
            validate_results_file(forged_path, self.path)

    def test_unmapped_pass_is_also_an_execution_scope_mismatch(self):
        report = '<testsuite><testcase classname="Synthetic" name="acceptance"/><testcase classname="Unexpected" name="extra"/></testsuite>'
        _, results = self.run_fixture(report=report)
        self.assertEqual(results["results"][0]["status"], "blocked")
        self.assertIn("Unexpected::extra", results["results"][0]["blocker"])

    def test_playwright_unmapped_failure_is_not_a_pass(self):
        ident = "Acceptance [synthetic]"
        self.plan["report_format"] = "playwright-json"
        self.plan["bindings"][0]["test_id"] = ident
        for event in self.events:
            event["test_id"] = ident
        self.runner.write_text(self.runner.read_text(encoding="utf-8").replace("Synthetic::acceptance", ident), encoding="utf-8")
        self.plan["bindings"][0]["asset_sha256"] = sha256_file(self.runner)
        report = json.dumps({"suites": [{"specs": [
            {"title": "Acceptance", "tests": [{"projectName": "synthetic", "results": [{"status": "passed"}]}]},
            {"title": "Unexpected", "tests": [{"projectName": "synthetic", "results": [{"status": "failed"}]}]}
        ]}]})
        _, results = self.run_fixture(report=report, exit_code=1)
        self.assertEqual(results["results"][0]["status"], "blocked")
        self.assertIn("Unexpected [synthetic]", results["results"][0]["blocker"])

    def test_unmapped_failure_does_not_hide_a_demonstrated_business_mismatch(self):
        events = copy.deepcopy(self.events)
        events[0]["value"] = "Observed controlled mismatch"
        report = '<testsuite><testcase classname="Synthetic" name="acceptance"><failure/></testcase><testcase classname="Unexpected" name="extra"><failure/></testcase></testsuite>'
        _, results = self.run_fixture(events=events, report=report, exit_code=1)
        self.assertEqual(results["results"][0]["status"], "failed")
        self.assertEqual(automatic_gate(results, self.manifest), "FAILED")

    def test_summary_becomes_stale_after_another_invocation(self):
        self.run_fixture()
        summary,_,_ = aggregate(self.path,self.profile_path)
        path = self.profile_path.with_name("execution-summary.json")
        write_json(path,summary)
        self.run_fixture()
        with self.assertRaisesRegex(ValidationFailure,"stale or modified"):
            load_summary(path,self.path)

    def test_profile_cannot_be_rewritten_after_execution(self):
        self.run_fixture()
        self.profile["environments"][0]["build"] = "fixture-v2"
        write_json(self.profile_path,self.profile)
        self.plan["profile_sha256"] = sha256_file(self.profile_path)
        with self.assertRaisesRegex(ValidationFailure,"profile changed after execution"):
            execute(self.plan,self.path,self.profile_path)

    def test_malformed_lifecycle_still_produces_an_incomplete_report(self):
        self.runner.write_text(self.runner.read_text(encoding="utf-8").replace('data.get("cleanup_status","passed")','"invalid-status"'),encoding="utf-8")
        self.plan["bindings"][0]["asset_sha256"] = sha256_file(self.runner)
        _,results = self.run_fixture()
        self.assertEqual(results["results"][0]["status"],"blocked")
        _,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"INCOMPLETE")

    def test_unavailable_runner_is_reported_as_blocked(self):
        self.plan["argv"] = [str(self.repo / "absent-runner.exe")]
        _,results = self.run_fixture()
        self.assertEqual(results["results"][0]["status"],"blocked")
        _,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"INCOMPLETE")

    def test_missing_case_evidence_does_not_break_incomplete_reporting(self):
        self.case["automation"][0]["required_evidence"].append("screenshot")
        seal_synthetic_cases(self.manifest)
        write_json(self.path,self.manifest)
        render_case_workbooks(self.path)
        self.profile.update(manifest_sha256=sha256_file(self.path),case_workbook_sha256=sha256_file(self.root / "test-cases.smoke.xlsx"))
        write_json(self.profile_path,self.profile)
        self.plan.update(manifest_sha256=sha256_file(self.path),profile_sha256=sha256_file(self.profile_path))
        _,results = self.run_fixture()
        self.assertEqual(results["results"][0]["status"],"blocked")
        self.assertEqual(judge(results,self.manifest,self.profile_path.parent)["results"][0]["status"],"blocked")
        aggregate(self.path,self.profile_path)

    def test_missing_data_does_not_prevent_an_independent_ready_case(self):
        self.profile = build_profile(self.manifest,self.path,self.profile_path,"regression",["web-chrome"])
        old_bindings = {b["requirement_id"]:b for b in json.loads(self.profile_path.read_text())["bindings"]}
        for index,binding in enumerate(self.profile["bindings"]):
            if binding["requirement_id"] in old_bindings:
                self.profile["bindings"][index] = old_bindings[binding["requirement_id"]]
        seal_synthetic_profile(self.profile,self.environment)
        self.profile["case_readiness"][1].update(status="blocked",reason="Isolated lockout reset data is unavailable")
        write_json(self.profile_path,self.profile)
        self.plan["profile_sha256"] = sha256_file(self.profile_path)
        self.run_fixture()
        _,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual([r["status"] for r in view["results"]],["passed","blocked"])
        self.assertIn("lockout",view["results"][1]["blocker"])

    def test_report_fixed_labels_follow_english_without_translating_actual_values(self):
        _,results = self.run_fixture()
        manifest = copy.deepcopy(self.manifest)
        manifest["project"]["output_language"] = "en"
        book = load_workbook(io.BytesIO(render_report(results,manifest)))
        self.assertIn("Execution Summary",book.sheetnames)
        self.assertIn("Preparation and Cleanup",book.sheetnames)
        self.assertEqual(book["Assertion Results"]["G2"].value,results["results"][0]["assertions"][0]["actual"])
        for sheet in book:
            for cell in sheet[1]:
                self.assertFalse(any("\u3400" <= c <= "\u9fff" for c in str(cell.value)))
        book.close()


class DirectExecutionTests(unittest.TestCase):
    """Synthetic evidence-contract tests; these do not claim live UI execution."""

    def setUp(self):
        import tempfile
        from pathlib import Path
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.manifest, self.path, self.profile, self.profile_path, self.results, old = execution_set(self.root)
        old.unlink()
        self.base = self.profile_path.parent
        self.results["schema_version"] = "1.4"
        self.results["run"].update(invocation_id="direct-01", execution_mode="direct", execution_status="completed",
                                   environments=copy.deepcopy(self.profile["environments"]))
        self.output = self.base / "execution-results.direct-01.json"
        self.result = self.results["results"][0]
        self.case = self.manifest["cases"][0]
        self.result["direct_execution"] = {"route":"browser-ui", "tools":[self.result["tool"]], "steps":[]}
        self.result["lifecycle"] = []
        env = self.profile["environments"][0]
        for phase, second in (("environment",0),("preparation",5),("cleanup",55)):
            timestamp = f"2026-09-04T10:00:{second:02d}+08:00"
            eid = self.evidence(phase, timestamp, {"phase":phase, "status":"passed", "entry":env["entry"], "build":env["build"]})
            event = {"phase":phase,"status":"passed","captured_at":timestamp,"detail":"Synthetic observed " + phase,"evidence_refs":[eid]}
            if phase == "environment": event.update(entry=env["entry"],build=env["build"])
            self.result["lifecycle"].append(event)
        for index, step in enumerate(self.case["steps"],1):
            eid = self.evidence("step-" + str(index), f"2026-09-04T10:00:{10+index:02d}+08:00", {"action":step["action"],"result":"Synthetic tool response"})
            self.result["direct_execution"]["steps"].append({"step":index,"evidence_refs":[eid]})
        self.save()

    def evidence(self, name, timestamp, raw):
        eid = "DIRECT-" + name
        relative = "evidence/" + self.results["run"]["invocation_id"] + "-" + name + ".json"
        write_json(self.base / relative, {"format":"wewo-qa-ui-observation/1","run_id":self.results["run"]["run_id"],
            "case_id":self.result["case_id"],"target_id":self.result["target_id"],"attempt":1,"tool":self.result["tool"],
            "subject":"synthetic-account","location":name,"captured_at":timestamp,"raw":raw})
        self.result["evidence"].append({"id":eid,"type":"tool-output","path":relative,"description":"Synthetic original tool evidence", "sha256":sha256_file(self.base / relative)})
        return eid

    def save(self):
        write_json(self.output,self.results)

    def test_direct_execution_can_validate_aggregate_and_report_without_test_code(self):
        validate_results_file(self.output,self.path)
        summary,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"PASSED")
        self.assertEqual(len(summary["sources"]),1)
        self.assertFalse((self.base / "native").exists())
        book = load_workbook(io.BytesIO(render_report(view,self.manifest,results_dir=self.base,report_dir=self.root)))
        try:
            self.assertEqual(book["执行汇总"]["B3"].value,"PASSED")
            self.assertEqual(book["自动化实现"].max_row,2)
            self.assertFalse(book["自动化实现"]["E2"].value)
            self.assertTrue((self.root / book["自动化实现"]["G2"].hyperlink.target).is_file())
        finally: book.close()

    def test_direct_checks_still_require_every_assertion_and_original_evidence(self):
        original = copy.deepcopy(self.results)
        for mutation in (lambda: self.result["assertions"].pop(),
                         lambda: self.result["direct_execution"]["steps"].clear(),
                         lambda: self.result["lifecycle"][1]["evidence_refs"].clear(),
                         lambda: self.result["direct_execution"].update(route="api")):
            self.results = copy.deepcopy(original); self.result = self.results["results"][0]
            mutation(); self.save()
            with self.assertRaises(ValidationFailure): validate_results_file(self.output,self.path)

    def test_direct_cleanup_failure_cannot_be_judged_as_passed(self):
        self.result["lifecycle"][-1]["status"] = "failed"
        judged = judge(self.results,self.manifest,self.base)
        self.assertEqual(judged["results"][0]["status"],"blocked")
        self.results = judged; self.save()
        _,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"INCOMPLETE")

    def test_direct_ui_mismatch_is_failed_and_not_a_tool_blocker(self):
        mutate_observation(self.result,self.result["assertions"][0],self.base,"Actual wrong result")
        self.results = judge(self.results,self.manifest,self.base); self.save()
        _,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),"FAILED")

    def test_unfinished_direct_invocation_cannot_disappear_from_summary(self):
        self.results["run"]["execution_status"] = "running"; self.save()
        with self.assertRaisesRegex(ValidationFailure,"unfinished direct"):
            aggregate(self.path,self.profile_path)

    def test_wrong_build_and_observations_after_cleanup_are_rejected(self):
        self.result["lifecycle"][0]["build"] = "different-build"; self.save()
        with self.assertRaises(ValidationFailure): validate_results_file(self.output,self.path)
        self.result["lifecycle"][0]["build"] = self.profile["environments"][0]["build"]
        observation = self.result["assertions"][0]["observations"][0]
        evidence = next(e for e in self.result["evidence"] if e["id"] == observation["evidence_id"])
        path = self.base / evidence["path"]
        data = json.loads(path.read_text(encoding="utf-8")); data["captured_at"] = "2026-09-04T10:00:59+08:00"
        write_json(path,data); evidence["sha256"] = sha256_file(path); self.save()
        with self.assertRaises(ValidationFailure): validate_results_file(self.output,self.path)

    def test_changed_profile_and_unreviewed_readiness_are_rejected(self):
        self.profile["case_readiness"][0].update(status="blocked",reason="No verified interaction")
        write_json(self.profile_path,self.profile)
        with self.assertRaises(ValidationFailure): validate_results_file(self.output,self.path)
        self.results["run"]["execution_profile_sha256"] = sha256_file(self.profile_path); self.save()
        with self.assertRaisesRegex(ValidationFailure,"readiness"):
            validate_results_file(self.output,self.path)

    def test_direct_failure_then_pass_retains_history_and_is_flaky(self):
        passing = copy.deepcopy(self.results)
        mutate_observation(self.result,self.result["assertions"][0],self.base,"Actual wrong result")
        self.results = judge(self.results,self.manifest,self.base); self.save()
        prior = sha256_file(self.output)
        # Give the second invocation its own original evidence, never overwrite the first.
        for evidence in passing["results"][0]["evidence"]:
            source = self.base / evidence["path"]
            if evidence["type"] == "tool-output" and source.suffix == ".json":
                data = json.loads(source.read_text(encoding="utf-8"))
                assertion = next((a for a in self.case["assertions"] if evidence["id"] == "UI-" + a["id"]),None)
                if assertion: data["raw"]["value"] = assertion["check"]["expected_value"]
                evidence["path"] = evidence["path"].replace("evidence/","evidence/second-")
                write_json(self.base / evidence["path"],data); evidence["sha256"] = sha256_file(self.base / evidence["path"])
        passing["run"]["invocation_id"] = "direct-02"
        passing["results"][0]["direct_execution"]["rerun"] = {"previous_results_sha256":prior,"kind":"retry","reason":"Diagnose transient outcome","reset_note":"Synthetic state reset"}
        second = self.base / "execution-results.direct-02.json"
        write_json(second,passing)
        summary,view,_ = aggregate(self.path,self.profile_path)
        self.assertEqual(view["results"][0]["status"],"flaky")
        self.assertEqual(len(view["history"]),2)
        self.assertEqual(len(summary["sources"]),2)
        self.output.unlink()
        with self.assertRaises(ValidationFailure): aggregate(self.path,self.profile_path)

    def test_direct_hybrid_tools_keep_original_tool_identity(self):
        observation = self.result["assertions"][0]["observations"][0]
        evidence = next(e for e in self.result["evidence"] if e["id"] == observation["evidence_id"])
        path = self.base / evidence["path"]
        record = json.loads(path.read_text(encoding="utf-8")); record["tool"] = "synthetic-computer-use"
        write_json(path,record); evidence["sha256"] = sha256_file(path); self.save()
        with self.assertRaisesRegex(ValidationFailure,"different run/case/target/attempt/tool"):
            validate_results_file(self.output,self.path)
        self.result["direct_execution"]["tools"].append(record["tool"]); self.save()
        validate_results_file(self.output,self.path)

    def test_judged_copy_cannot_replace_original_actions(self):
        changed = copy.deepcopy(self.results)
        changed["results"][0]["direct_execution"]["tools"].append("undeclared-second-tool")
        write_json(self.output.with_name(self.output.stem + ".judged.json"),changed)
        with self.assertRaisesRegex(ValidationFailure,"changed original actions"):
            aggregate(self.path,self.profile_path)

    def test_all_three_suites_retain_unexecuted_cases(self):
        original = copy.deepcopy(self.results)
        for suite in ("smoke","regression","full"):
            with self.subTest(suite=suite):
                self.profile = build_profile(self.manifest,self.path,self.profile_path,suite,["web-chrome"])
                seal_synthetic_profile(self.profile)
                for binding in self.profile["bindings"]:
                    binding.update(status="resolved",source="user-input",value="synthetic-value")
                    req = next(r for r in self.manifest["runtime_requirements"] if r["id"] == binding["requirement_id"])
                    if req["sensitive"]:
                        binding.pop("value"); binding.update(source="authenticated-session",session_ref="synthetic-session")
                write_json(self.profile_path,self.profile)
                self.results = copy.deepcopy(original)
                self.results["run"].update(suite=suite,case_workbook_sha256=self.profile["case_workbook_sha256"],execution_profile_sha256=sha256_file(self.profile_path))
                expected = [c for c in self.manifest["cases"] if suite in c["suite_membership"]]
                for case in expected[1:]:
                    self.results["results"].append({"case_id":case["id"],"target_id":"web-chrome","status":"not-run","attempts":0,"tool":"","assertions":[],"evidence":[],"observed":"","blocker":"Not attempted in this invocation"})
                self.save()
                _,view,_ = aggregate(self.path,self.profile_path)
                self.assertEqual({r["case_id"] for r in view["results"]},{c["id"] for c in expected})
                self.assertEqual(automatic_gate(view,self.manifest),"PASSED" if suite == "smoke" else "INCOMPLETE")
                for result in view["results"][1:]:
                    self.assertEqual(result["status"],"not-run")
                    self.assertEqual(result["blocker"],"Not attempted in this invocation")


class ExternalExcelExecutionTests(DirectExecutionTests):
    """Run the same direct evidence regressions through the human-Excel entry."""

    def setUp(self):
        super().setUp()
        from artifact_factory import external_case_set
        from prepare_execution_profile import case_input_digest
        old = self.path
        self.manifest, self.path, self.source = external_case_set(self.root, self.manifest)
        # This entry must work without any Designer baseline or public workbooks.
        old.unlink()
        for suite in ('full', 'regression', 'smoke'):
            (self.root / ('test-cases.' + suite + '.xlsx')).unlink()
        self.profile.update(manifest_path='../../execution-cases.json', manifest_sha256=sha256_file(self.path),
                            case_workbook_sha256=case_input_digest(self.manifest,self.path,'smoke'))
        write_json(self.profile_path,self.profile)
        self.results['run'].update(manifest_path=self.profile['manifest_path'], manifest_sha256=sha256_file(self.path),
                                   case_workbook_sha256=self.profile['case_workbook_sha256'],
                                   execution_profile_sha256=sha256_file(self.profile_path))
        self.case = self.manifest['cases'][0]
        self.save()

    def rebind(self):
        write_json(self.path,self.manifest)
        self.profile['manifest_sha256'] = sha256_file(self.path)
        write_json(self.profile_path,self.profile)
        self.results['run'].update(manifest_sha256=sha256_file(self.path),execution_profile_sha256=sha256_file(self.profile_path))
        self.save()

    def test_no_designer_tree_or_exports_are_required_and_source_ids_are_reported(self):
        self.assertNotIn('tree',self.manifest)
        self.assertNotIn('confirmation',self.manifest)
        self.assertFalse((self.root/'design.json').exists())
        validate_results_file(self.output,self.path)
        _,view,_ = aggregate(self.path,self.profile_path)
        book = load_workbook(io.BytesIO(render_report(view,self.manifest)))
        try:
            self.assertIn('用例来源',book.sheetnames)
            self.assertTrue(any(row[0] == '人工-1' for row in book['用例来源'].iter_rows(values_only=True)))
            self.assertTrue(any('未证明需求全覆盖' in str(row[1]) for row in book['执行汇总'].iter_rows(values_only=True)))
        finally: book.close()

    def test_literal_source_change_and_fake_excerpt_are_rejected(self):
        from artifact_tools import validate_manifest_file
        original = self.source.read_bytes()
        book = load_workbook(self.source); book['功能用例']['F2'] = 'Changed expectation'; book.save(self.source); book.close()
        with self.assertRaisesRegex(ValidationFailure,'original workbook changed'):
            validate_results_file(self.output,self.path)
        self.source.write_bytes(original)
        self.manifest['sources'][0]['excerpts'][1]['content'] = 'Invented source'
        write_json(self.path,self.manifest)
        with self.assertRaisesRegex(ValidationFailure,'literal workbook content'):
            validate_manifest_file(self.path)

    def test_hidden_rows_and_notes_cannot_silently_disappear(self):
        from artifact_tools import validate_manifest_file
        self.manifest['intake']['items'].pop()
        write_json(self.path,self.manifest)
        with self.assertRaisesRegex(ValidationFailure,'every original workbook segment'):
            validate_manifest_file(self.path)

    def test_unmapped_case_and_missing_expected_or_step_are_rejected(self):
        from artifact_tools import validate_manifest_data
        for mutate in (lambda m: m['cases'].pop(),
                       lambda m: m['cases'][0]['assertions'][0].pop('expected'),
                       lambda m: m['cases'][1]['steps'].pop(),
                       lambda m: m['cases'][0]['assertions'][0].update(target_ids=['ios-app'])):
            candidate=copy.deepcopy(self.manifest); mutate(candidate)
            with self.assertRaises(ValidationFailure): validate_manifest_data(candidate)

    def test_company_scope_and_suite_rules_are_not_weakened(self):
        from artifact_tools import validate_manifest_data
        for mutate in (lambda m: m['cases'][0]['scope_review'].update(category='sage'),
                       lambda m: m['cases'][0].pop('scope_review'),
                       lambda m: m['cases'][0].update(suite_membership=['smoke','full']),
                       lambda m: m['review'].update(status='pending'),
                       lambda m: m['intake']['items'][1].update(disposition='excluded',category='economic')):
            candidate=copy.deepcopy(self.manifest); mutate(candidate)
            with self.assertRaises(ValidationFailure): validate_manifest_data(candidate)

    def block_second_input(self, suites=None):
        case=self.manifest['cases'].pop(1)
        item=next(i for i in self.manifest['intake']['items'] if i.get('case_id')==case['id'])
        item.pop('case_id'); item.update(disposition='blocked',reason='Original expected outcome is ambiguous; no invented oracle.')
        if suites: item['suite_membership']=suites
        else: item.pop('suite_membership')
        used={r for c in self.manifest['cases'] for r in c['runtime_requirement_refs']+[r for a in c['automation'] for r in a['runtime_requirement_refs']]}
        self.manifest['runtime_requirements']=[r for r in self.manifest['runtime_requirements'] if r['id'] in used]
        self.rebind()
        return item

    def test_missing_oracle_keeps_ready_case_running_but_blocks_overall_pass(self):
        item=self.block_second_input()
        validate_results_file(self.output,self.path)
        _,view,_=aggregate(self.path,self.profile_path)
        self.assertEqual(view['results'][0]['status'],'passed')
        self.assertEqual(automatic_gate(view,self.manifest),'INCOMPLETE')
        book=load_workbook(io.BytesIO(render_report(view,self.manifest)))
        try:
            self.assertEqual(book['用例结果'].max_row,3)
            self.assertEqual(book['用例结果']['D3'].value,'阻塞')
            self.assertEqual(book['用例结果']['I3'].value,item['reason'])
        finally: book.close()

    def test_known_other_suite_blocker_does_not_block_smoke(self):
        self.block_second_input(['regression','full'])
        _,view,_=aggregate(self.path,self.profile_path)
        self.assertEqual(automatic_gate(view,self.manifest),'PASSED')

    def test_changed_normalized_oracle_invalidates_frozen_run(self):
        self.case['assertions'][0]['expected']='Unsupported replacement'
        write_json(self.path,self.manifest)
        with self.assertRaises(ValidationFailure): validate_results_file(self.output,self.path)

    def test_actual_clarification_can_be_traced_without_rewriting_excel(self):
        from artifact_tools import validate_manifest_file
        original=self.source.read_bytes()
        self.manifest['decisions']=[{'id':'DEC-001','topic':'Synthetic clarification','resolution':self.case['assertions'][0]['expected'],
            'status':'confirmed','evidence_ref':'synthetic://user-reply/1','response_text':'Synthetic explicit acceptance reply.',
            'source_refs':self.case['source_refs'][:1]}]
        self.case['source_refs'].append('DEC-001')
        write_json(self.path,self.manifest)
        validate_manifest_file(self.path)
        self.assertEqual(original,self.source.read_bytes())
        self.manifest['decisions'][0]['status']='assumed'
        write_json(self.path,self.manifest)
        with self.assertRaisesRegex(ValidationFailure,'unconfirmed business decision'):
            validate_manifest_file(self.path)

    def test_human_handoff_keeps_excluded_original_in_report(self):
        item=self.block_second_input(['full','regression'])
        item.update(disposition='excluded',category='economic',reason='Synthetic excluded economic clause; human-owned.')
        self.rebind()
        _,view,_=aggregate(self.path,self.profile_path)
        book=load_workbook(io.BytesIO(render_report(view,self.manifest)))
        try:
            self.assertTrue(any(row[3]=='excluded' for row in book['用例来源'].iter_rows(values_only=True)))
        finally: book.close()

    def test_external_cases_also_use_the_existing_native_runner(self):
        from artifact_factory import external_case_set
        from prepare_execution_profile import case_input_digest
        fixture=workflow.NativeRunnerTests(); fixture.setUp()
        try:
            fixture.manifest,fixture.path,_=external_case_set(fixture.root,fixture.manifest)
            fixture.profile.update(manifest_path='../../execution-cases.json',manifest_sha256=sha256_file(fixture.path),
                                   case_workbook_sha256=case_input_digest(fixture.manifest,fixture.path,'smoke'))
            write_json(fixture.profile_path,fixture.profile)
            fixture.plan.update(manifest_sha256=sha256_file(fixture.path),profile_sha256=sha256_file(fixture.profile_path))
            fixture.run_fixture()
            _,view,_=aggregate(fixture.path,fixture.profile_path)
            self.assertEqual(automatic_gate(view,fixture.manifest),'PASSED')
        finally: fixture.doCleanups()

    def test_all_blocked_inputs_report_zero_execution_without_fake_cases(self):
        for item in self.manifest['intake']['items']:
            if item['disposition']=='ready':
                item.pop('case_id'); item.update(disposition='blocked',reason='Synthetic unresolved expected behavior.')
        self.manifest.update(cases=[],runtime_requirements=[])
        write_json(self.path,self.manifest)
        self.output.unlink()
        profile=build_profile(self.manifest,self.path,self.profile_path,'full',['web-chrome'])
        write_json(self.profile_path,profile)
        _,view,_=aggregate(self.path,self.profile_path)
        self.assertEqual(view['results'],[])
        self.assertEqual(automatic_gate(view,self.manifest),'INCOMPLETE')
        book=load_workbook(io.BytesIO(render_report(view,self.manifest)))
        try:
            self.assertEqual(book['用例结果'].max_row,4)
            self.assertEqual(book['断言结果'].max_row,1)
            self.assertEqual(book['执行汇总']['B3'].value,'INCOMPLETE')
        finally: book.close()

    def test_generated_template_cannot_bypass_designer_review(self):
        from artifact_factory import artifact_set
        from prepare_execution_profile import validate_input_files
        _,_,_,path=artifact_set(self.root/'designer')
        source=path.with_name('test-cases.smoke.xlsx')
        candidate=copy.deepcopy(self.manifest)
        candidate['intake']['workbooks'][0].update(path=str(source),sha256=sha256_file(source))
        candidate['sources'][0]['sha256']=sha256_file(source)
        with self.assertRaisesRegex(ValidationFailure,'generated Designer workbook'):
            validate_input_files(candidate,self.path)

    def test_report_cannot_overwrite_original_workbook(self):
        from render_execution_report import main
        original=self.source.read_bytes()
        with patch.object(sys,'argv',['render-execution-report',str(self.output),str(self.path),'--output',str(self.source)]):
            with patch('sys.stdout',new=io.StringIO()):
                self.assertEqual(main(),1)
        self.assertEqual(original,self.source.read_bytes())

    def test_external_report_labels_follow_english(self):
        _,view,_=aggregate(self.path,self.profile_path)
        self.manifest['project']['output_language']='en'
        book=load_workbook(io.BytesIO(render_report(view,self.manifest)))
        try:
            self.assertIn('Case Sources',book.sheetnames)
            for sheet in book:
                for cell in sheet[1]:
                    self.assertFalse(any('\u3400'<=c<='\u9fff' for c in str(cell.value)))
        finally: book.close()


if __name__ == "__main__":
    unittest.main()
