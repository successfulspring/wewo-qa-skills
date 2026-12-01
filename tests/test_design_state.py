"""Observable single-state authoring, edit protection and handoff regressions."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from io import BytesIO

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / p) for p in ('tooling/runtime', 'skills/wewo-qa-case-designer/scripts', 'skills/wewo-qa-case-executor/scripts', 'tests')]
from artifact_tools import ValidationFailure, load_json, sha256_file, validate_manifest_file, validate_manifest_data
from artifact_factory import draft_set, initial_context
from design_state import apply_design
from design_pipeline import build_delivery
from case_workbook import read_case_workbook, import_case_workbooks, validate_case_workbooks
from prepare_execution_profile import build_profile
from render_test_points_xmind import render_xmind_bytes
from openpyxl import load_workbook


class DesignStateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.state = self.root / '.qa-state'; self.state.mkdir()
        self.design, _, _, self.path = draft_set(self.state)

    def apply(self, design=None, **kwargs):
        return apply_design(self.path, design or self.design, base_sha256=sha256_file(self.path), **kwargs)

    def test_one_design_produces_all_five_views_without_other_baselines(self):
        build_delivery(self.root, 'draft')
        self.assertEqual({p.name for p in self.state.glob('*.json')}, {'design.json'})
        for suite in ('smoke','regression','full'):
            candidate, original, digest = read_case_workbook(self.root / f'test-cases.{suite}.xlsx')
            self.assertEqual(candidate, self.design)
            self.assertEqual(original, self.design)
            self.assertEqual(digest, sha256_file(self.path))

    def test_first_publication_preserves_any_valid_suite_order(self):
        for case in self.design['cases']: case['suite_membership'].reverse()
        self.apply()
        build_delivery(self.root, 'draft')
        self.assertEqual(import_case_workbooks(self.path), load_json(self.path))

    def test_authored_grouping_order_and_stable_ids_survive_export(self):
        branch = self.design['tree']['children'][0]
        children = branch['children']
        branch['children'] = [{'id':'TP-VALID', 'title':'有效凭据', 'children':[
            {'id':'TP-IDENTITY','title':'进入后的身份展示','children':children[:2]}]},
            {'id':'TP-REJECTION','title':'拒绝与状态保护','children':children[2:]}]
        original_ids = [c['id'] for c in self.design['cases']]
        result = self.apply()
        self.assertEqual([c['id'] for c in result['cases']], original_ids)
        for fmt, entry in [('zen','content.json'),('legacy','content.xml')]:
            with zipfile.ZipFile(BytesIO(render_xmind_bytes(result,fmt,draft=True))) as archive:
                content = archive.read(entry).decode('utf-8')
                self.assertIn('进入后的身份展示',content)
                self.assertLess(content.index('有效凭据'),content.index('拒绝与状态保护'))

    def test_unknown_source_duplicate_point_or_uncovered_leaf_cannot_commit(self):
        original = self.path.read_bytes()
        for kind in ('source','duplicate','uncovered'):
            design = copy.deepcopy(self.design)
            leaf = design['tree']['children'][0]['children'][0]
            if kind == 'source': leaf['trace_refs']=['SRC-NONE#missing']
            elif kind == 'duplicate': leaf['id']='TP-ROOT'
            else:
                extra=copy.deepcopy(leaf);extra['id']='TP-UNCOVERED'
                design['tree']['children'][0]['children'].append(extra)
            with self.assertRaises(ValidationFailure): self.apply(design)
            self.assertEqual(self.path.read_bytes(),original)

    def test_declared_excluded_source_cannot_generate_internal_case(self):
        ref=self.design['tree']['children'][0]['children'][0]['trace_refs'][0]
        self.design['exclusions']=[{'id':'EX-001','category':'economic','source_refs':[ref],
            'description':'Synthetic excluded clause','reason':'Human-owned'}]
        with self.assertRaisesRegex(ValidationFailure,'human-owned'): self.apply()

    def test_scope_confirmation_is_required_for_design_but_not_clarification(self):
        design, path = initial_context(self.state)
        validate_manifest_file(path, final=False)
        build_delivery(self.root, 'clarification')
        self.design.pop('confirmation')
        with self.assertRaisesRegex(ValidationFailure,'confirmation'): self.apply(self.design)

    def test_clarification_stage_cannot_hide_unconfirmed_case_design(self):
        design=load_json(ROOT/'tests/fixtures/design.json')
        design['stage']='clarification'
        design.pop('confirmation')
        with self.assertRaises(ValidationFailure):self.apply(design)

    def test_draft_cannot_enter_execution_and_pending_has_no_comparator(self):
        build_delivery(self.root,'draft')
        with self.assertRaises(ValidationFailure): validate_manifest_file(self.path)
        a=self.design['cases'][0]['assertions'][1]
        self.assertNotIn('check',a)
        a['check']={'kind':'equals','timing':'After response','expected_value':'guessed'}
        with self.assertRaises(ValidationFailure): self.apply()

    def test_pending_question_cannot_disappear_or_be_claimed_resolved_without_reply(self):
        for mode in ('remove','resolve'):
            design=copy.deepcopy(self.design)
            if mode=='remove': design['questions']=design['questions'][1:]
            else: design['questions'][0].update(status='resolved',resolution='Guess')
            with self.assertRaises(ValidationFailure): self.apply(design)

    def test_real_reply_finalizes_same_design_and_preserves_ids_and_confirmation(self):
        baseline=load_json(ROOT/'tests/fixtures/design.json')
        q=self.design['questions'][0]
        q.update(status='resolved',resolution='Display member nickname',point_refs=['TP-LOGIN-NICKNAME'])
        q['answers'].append({'text':'Synthetic owner says nickname','evidence_ref':'synthetic://reply/2','recorded_at':'2026-11-30T10:00:00Z'})
        self.design['tree']=baseline['tree'];self.design['cases']=baseline['cases'];self.design['stage']='final'
        result=self.apply(review_notes='Synthetic source and case review; all local expectations now resolved.')
        self.assertEqual(result['confirmation'],baseline['confirmation'])
        self.assertEqual([c['id'] for c in result['cases']],[c['id'] for c in baseline['cases']])
        build_delivery(self.root,'final');validate_manifest_file(self.path)
        profile=build_profile(result,self.path,self.state/'runs/run/execution-profile.json','smoke',['web-chrome'])
        self.assertEqual(profile['manifest_sha256'],sha256_file(self.path))

    def test_later_material_preserves_confirmations_and_prior_revision(self):
        before=sha256_file(self.path)
        old_confirmation=copy.deepcopy(self.design['confirmation'])
        self.design['sources'].append({'id':'SRC-002','title':'Implementation handoff','type':'other',
            'locator':'synthetic://handoff','authority':'supporting','scope':'included','read_status':'read',
            'excerpts':[{'anchor':'note','content':'Implementation is not business approval.'}]})
        result=self.apply(change_note='Added implementation evidence; accepted expectations unchanged.')
        self.assertEqual(result['confirmation'],old_confirmation)
        self.assertEqual(result['cases'],self.design['cases'])
        self.assertEqual(result['review']['status'],'pending')
        self.assertEqual(load_json(self.state/'history'/f'{before}.json')['design']['sources'],self.design['sources'][:-1])

    def test_stale_write_cannot_replace_current_design(self):
        before=self.path.read_bytes()
        with self.assertRaisesRegex(ValidationFailure,'stale design'):
            apply_design(self.path,self.design,base_sha256='0'*64)
        self.assertEqual(self.path.read_bytes(),before)

    def test_unchanged_apply_does_not_create_another_revision(self):
        self.apply()
        before=self.path.read_bytes()
        history=list((self.state/'history').glob('*.json')) if (self.state/'history').exists() else []
        self.apply(load_json(self.path))
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(list((self.state/'history').glob('*.json')) if (self.state/'history').exists() else [],history)

    def test_review_notes_do_not_erase_an_open_finding(self):
        design=load_json(ROOT/'tests/fixtures/design.json')
        design['review']['findings']=[{'id':'F-001','category':'coverage','scope_refs':[design['cases'][0]['id']],
            'description':'Synthetic unresolved review finding','status':'open'}]
        with self.assertRaisesRegex(ValidationFailure,'unresolved review finding'):
            self.apply(design,review_notes='A summary cannot silently resolve the finding.')

    def test_malformed_candidate_is_rejected_without_partial_write(self):
        before=self.path.read_bytes()
        del self.design['cases'][0]['assertions']
        with self.assertRaisesRegex(ValidationFailure,'invalid authored design structure'):self.apply()
        self.assertEqual(self.path.read_bytes(),before)

    def test_no_implicit_migration_or_loss_of_old_reply_history(self):
        old=copy.deepcopy(self.design);old['schema_version']='2.0'
        with self.assertRaisesRegex(ValidationFailure,'migrate'): self.apply(old)
        self.design['questions'][1]['answers']=[]
        with self.assertRaises(ValidationFailure): self.apply()

    def test_edited_suite_content_is_imported_once_and_protected_during_apply(self):
        build_delivery(self.root,'draft')
        p=self.root/'test-cases.smoke.xlsx';book=load_workbook(p)
        case_id=book['测试用例']['A2'].value;book['测试用例']['C2']='人工修订标题'
        book.save(p);book.close()
        with self.assertRaisesRegex(ValidationFailure,'unreviewed edits'):self.apply()
        pending=import_case_workbooks(self.path)
        result=self.apply(pending,review_notes='Synthetic review retained the human title and source meaning.')
        build_delivery(self.root,'draft')
        self.assertEqual(next(c for c in result['cases'] if c['id']==case_id)['title'],'人工修订标题')
        self.assertEqual(len(result['cases']),len(self.design['cases']))

    def test_actual_suite_edit_still_requires_review(self):
        for c in self.design['cases']:c['suite_membership'].reverse()
        self.apply();build_delivery(self.root,'draft')
        p=self.root/'test-cases.full.xlsx';book=load_workbook(p);sheet=book['测试用例']
        case_id=sheet['A2'].value;col=[c.value for c in sheet[1]].index('冒烟')+1
        sheet.cell(2,col,'否');book.save(p);book.close()
        with self.assertRaisesRegex(ValidationFailure,'unreviewed edits'):validate_case_workbooks(self.path,draft=True)
        pending=import_case_workbooks(self.path)
        self.assertEqual(set(next(c for c in pending['cases'] if c['id']==case_id)['suite_membership']),{'regression','full'})
        self.assertEqual(pending['review']['status'],'pending')

    def test_one_assertion_cannot_hide_multiple_independent_outcomes(self):
        a=self.design['cases'][0]['assertions'][0]
        a['test_point_refs']=self.design['cases'][0]['test_point_refs']
        with self.assertRaises(ValidationFailure):validate_manifest_data(self.design,final=False)

    def test_suite_rationale_required_and_priority_does_not_select_suites(self):
        self.design['cases'][0]['priority']='P3'
        validate_manifest_data(self.design,final=False)
        del self.design['cases'][0]['suite_rationale']
        with self.assertRaisesRegex(ValidationFailure,'suite_rationale'):self.apply()


if __name__=='__main__':unittest.main()
