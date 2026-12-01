"""Maintenance tests for concrete omissions and false verdicts, not prose wording."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "tooling/runtime"), str(ROOT / "skills/wewo-qa-case-designer/scripts"), str(ROOT / "skills/wewo-qa-case-executor/scripts")]

from openpyxl import load_workbook
from artifact_factory import execution_set, mutate_observation, write_json
from artifact_tools import ValidationFailure, load_json, sha256_file, validate_results_data
from case_workbook import read_case_workbook, comparison_cells, comparison_value
from judge_execution_results import judge
from observation_checks import check_errors, compare


class ObservationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.manifest, self.path, self.profile, _, self.results, self.result_path = execution_set(self.directory)
        self.result = self.results["results"][0]
        self.assertion = self.result["assertions"][0]

    def validate(self):
        validate_results_data(self.results, self.manifest, self.path, self.result_path.parent, self.profile)

    def record_path(self):
        eid = self.assertion["observations"][0]["evidence_id"]
        evidence = next(e for e in self.result["evidence"] if e["id"] == eid)
        return self.result_path.parent / evidence["path"], evidence

    def test_declared_pass_cannot_override_raw_mismatch(self):
        mutate_observation(self.result, self.assertion, self.result_path.parent, "Unexpected product state")
        self.assertion["actual"] = "Unexpected product state"
        with self.assertRaisesRegex(ValidationFailure, "declared status disagrees"):
            self.validate()
        judged = judge(self.results, self.manifest, self.result_path.parent)
        self.assertEqual(judged["results"][0]["status"], "failed")
        self.assertEqual(self.results["results"][0]["status"], "passed")
        validate_results_data(judged, self.manifest, self.path, self.result_path.parent, self.profile)

    def test_evidence_tampering_and_reused_run_rejected(self):
        path, evidence = self.record_path()
        record = load_json(path)
        record["run_id"] = "previous-run"
        write_json(path, record)
        with self.assertRaisesRegex(ValidationFailure, "hash mismatch"):
            self.validate()
        evidence["sha256"] = sha256_file(path)
        with self.assertRaisesRegex(ValidationFailure, "different run/case"):
            self.validate()

    def test_narrative_actual_cannot_substitute_original_output(self):
        self.assertion["actual"] = "Something the agent says it saw"
        with self.assertRaisesRegex(ValidationFailure, "actual text differs"):
            self.validate()

    def test_missing_pointer_and_stale_timestamp_rejected(self):
        self.assertion["observations"][0]["pointer"] = "/raw/nonexistent"
        with self.assertRaisesRegex(ValidationFailure, "pointer does not resolve"):
            self.validate()
        self.assertion["observations"][0]["pointer"] = "/raw/value"
        path, evidence = self.record_path()
        record = load_json(path)
        record["captured_at"] = "2026-09-03T10:00:30+08:00"
        write_json(path, record)
        evidence["sha256"] = sha256_file(path)
        with self.assertRaisesRegex(ValidationFailure, "outside this run"):
            self.validate()

    def test_second_passing_attempt_does_not_hide_first_failure(self):
        self.result["attempts"] = 2
        for index, assertion in enumerate(self.result["assertions"]):
            old = assertion["observations"][0]
            evidence = next(e for e in self.result["evidence"] if e["id"] == old["evidence_id"])
            record = load_json(self.result_path.parent / evidence["path"])
            second = {**evidence, "id":evidence["id"] + "-2", "path":evidence["path"].replace('.json','-2.json')}
            record["attempt"] = 2
            write_json(self.result_path.parent / second["path"], record)
            second["sha256"] = sha256_file(self.result_path.parent / second["path"])
            self.result["evidence"].append(second)
            assertion["evidence_refs"].append(second["id"])
            assertion["observations"].append({**old, "attempt":2,"evidence_id":second["id"]})
        path, evidence = self.record_path()
        first = load_json(path)
        first["raw"]["value"] = "Wrong state on first attempt"
        write_json(path, first)
        evidence["sha256"] = sha256_file(path)
        with self.assertRaisesRegex(ValidationFailure, "declared status disagrees|flaky"):
            self.validate()
        judged = judge(self.results, self.manifest, self.result_path.parent)
        self.assertEqual(judged["results"][0]["status"], "flaky")
        validate_results_data(judged, self.manifest, self.path, self.result_path.parent, self.profile)

    def test_evidence_review_requires_per_attempt_reasons(self):
        planned = self.manifest["cases"][0]["assertions"][0]
        planned["check"] = {"kind":"evidence-review","timing":"After rejection completes","criteria":"Reject with a message explaining submitted records cannot be deleted"}
        with self.assertRaisesRegex(ValidationFailure, "reasoned judgment"):
            self.validate()
        self.assertion["judgments"] = [{"attempt":1,"status":"passed","reason":"Original output states the confirmed prohibition; record remains shown."}]
        self.validate()

    def test_comparators_detect_wrong_delta_and_duplicate_loss(self):
        self.assertTrue(compare({"kind":"number-delta","expected_value":"0.10"}, "0.30", "0.20"))
        self.assertFalse(compare({"kind":"number-delta","expected_value":1}, 12, 10))
        self.assertFalse(compare({"kind":"unordered-equals","expected_value":["A","A","B"]}, ["B","A"]))
        self.assertTrue(compare({"kind":"unordered-equals","expected_value":["A","A","B"]}, ["B","A","A"]))
        self.assertFalse(compare({"kind":"equals","expected_value":True}, 1))
        self.assertFalse(compare({"kind":"unchanged"}, {"binding":"other"}, {"binding":"expected"}))
        self.assertTrue(check_errors({"kind":"number-equals","expected_value":"NaN","timing":"Ready"}))
        self.assertTrue(compare({"kind":"number-delta","expected_value":1}, "1234567890123456789012345678901", "1234567890123456789012345678900"))

    def test_before_after_must_have_same_subject_and_field(self):
        planned = self.manifest["cases"][0]["assertions"][0]
        planned["check"] = {"kind":"unchanged","timing":"After rejected change"}
        path, evidence = self.record_path()
        record = load_json(path)
        record["raw"] = {"value":"same","other":"same"}
        write_json(path,record)
        evidence["sha256"] = sha256_file(path)
        second = {**evidence,"id":"UI-BEFORE","path":"evidence/before.json"}
        record["subject"] = "another-record"
        write_json(self.result_path.parent / second["path"], record)
        second["sha256"] = sha256_file(self.result_path.parent / second["path"])
        self.result["evidence"].append(second)
        self.assertion["evidence_refs"].append(second["id"])
        self.assertion["observations"].insert(0,{"attempt":1,"phase":"before","evidence_id":second["id"],"pointer":"/raw/value"})
        self.assertion["actual"] = json.dumps({"after":"same","before":"same"},sort_keys=True)
        with self.assertRaisesRegex(ValidationFailure,"different subjects"):
            self.validate()
        record["subject"] = "synthetic-account"
        write_json(self.result_path.parent / second["path"],record)
        second["sha256"] = sha256_file(self.result_path.parent / second["path"])
        self.validate()
        self.assertion["observations"][0]["pointer"] = "/raw/other"
        with self.assertRaisesRegex(ValidationFailure,"same field pointer"):
            self.validate()

    def test_generated_excel_derivation_changes_are_not_silently_discarded(self):
        path = self.directory / "test-cases.full.xlsx"
        workbook = load_workbook(path)
        workbook["设计依据"]["F2"] = "Tester found a different expected outcome"
        workbook.save(path)
        workbook.close()
        with self.assertRaisesRegex(ValidationFailure, "generated design rows changed"):
            read_case_workbook(path)

    def test_comparison_edit_is_preserved_and_requires_review(self):
        path = self.directory / "test-cases.full.xlsx"
        workbook = load_workbook(path)
        workbook["必检断言"]["L2"] = "New source-confirmed value"
        workbook.save(path)
        workbook.close()
        candidate, original, _ = read_case_workbook(path)
        self.assertEqual(candidate["review"]["status"], "pending")
        self.assertEqual(candidate["cases"][0]["assertions"][0]["check"]["expected_value"], "New source-confirmed value")
        self.assertNotEqual(candidate, original)

    def test_tester_values_retain_empty_text_null_and_structured_types(self):
        for value in ["", "01", 'Text with "quotes"', 0, 1.25, False, None, ["A","A"], {"order":"O1","enabled":True}]:
            with self.subTest(value=value):
                cells = comparison_cells({"expected_value":value})
                self.assertEqual(comparison_value(*cells), {"expected_value":value})
        self.assertEqual(comparison_value(*comparison_cells({})), {})
        with self.assertRaises(ValidationFailure):
            comparison_value("数值", "true")


if __name__ == "__main__":
    unittest.main()
