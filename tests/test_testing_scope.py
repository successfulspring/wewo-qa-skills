"""Synthetic behavioral obligations; no company requirements or production data."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / p) for p in ('tooling/runtime', 'skills/wewo-qa-case-designer/scripts', 'skills/wewo-qa-case-executor/scripts', 'tests')]
from testing_scope import case_scope_errors


class CoverageDiscoveryTests(unittest.TestCase):





    def test_final_manifest_rejects_excluded_and_legacy_cases_before_execution(self):
        from artifact_tools import load_json, validate_manifest_data, ValidationFailure
        m = load_json(ROOT/'tests/fixtures/design.json')
        m['cases'][0]['scope_review']['category'] = 'sage'
        with self.assertRaisesRegex(ValidationFailure, 'human-owned'):
            validate_manifest_data(m)
        del m['cases'][0]['scope_review']
        with self.assertRaisesRegex(ValidationFailure, 'company scope review'):
            validate_manifest_data(m)

    def test_human_dependency_cannot_be_replaced_by_environment_discovery(self):
        from artifact_tools import load_json, validate_manifest_data, ValidationFailure
        m = load_json(ROOT/'tests/fixtures/design.json')
        case = m['cases'][0]
        ref = case['runtime_requirement_refs'][0]
        case['scope_review']['human_prerequisites'] = [{'category':'customer','state':'Human-prepared internal fixture',
            'verification':'Internal fixture identifier only','runtime_requirement_ref':ref}]
        req = next(r for r in m['runtime_requirements'] if r['id'] == ref)
        req.update(sensitive=False, collection='environment-discovery', kind='test-data')
        with self.assertRaisesRegex(ValidationFailure, 'human-supplied'):
            validate_manifest_data(m, final=False)
        req['collection'] = 'user-input'
        validate_manifest_data(m, final=False)

    def test_execution_requires_human_origin_for_excluded_business_preparation(self):
        import tempfile
        from artifact_factory import execution_set, write_json
        from artifact_tools import validate_execution_profile_data, sha256_file, ValidationFailure
        with tempfile.TemporaryDirectory() as temp:
            m, path, profile, _, _, _ = execution_set(Path(temp))
            case = m['cases'][0]
            ref = case['runtime_requirement_refs'][0]
            need = next(r for r in m['runtime_requirements'] if r['id'] == ref)
            need.update(collection='user-input', sensitive=False, kind='test-data')
            case['scope_review']['human_prerequisites'] = [{'category':'sage',
                'state':'Human-prepared internal fixture', 'verification':'Internal fixture identity',
                'runtime_requirement_ref':ref}]
            write_json(path, m); profile['manifest_sha256'] = sha256_file(path)
            binding = next(b for b in profile['bindings'] if b['requirement_id'] == ref)
            binding.update(source='environment-discovery', value='synthetic-record')
            with self.assertRaisesRegex(ValidationFailure, 'human-supplied preparation'):
                validate_execution_profile_data(profile, m, path)
            binding['source'] = 'user-input'
            validate_execution_profile_data(profile, m, path)



    def test_manual_automation_label_does_not_allow_excluded_case(self):
        case = {'id':'QA-AUTO-A', 'scope_review':{'policy':'company-v1', 'category':'economic',
            'reason':'Price check', 'human_prerequisites':[]}, 'automation':[{'feasibility':'manual'}]}
        self.assertTrue(case_scope_errors(case))
        case['scope_review']['category'] = 'internal'
        self.assertEqual(case_scope_errors(case), [])
        del case['scope_review']
        self.assertTrue(case_scope_errors(case))


if __name__ == '__main__': unittest.main()
