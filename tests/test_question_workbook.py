"""Clarification edits stay literal and require authored reconciliation."""
import copy,hashlib
from pathlib import Path
import sys,tempfile,unittest
ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT/p) for p in ('tooling/runtime','skills/wewo-qa-case-designer/scripts','skills/wewo-qa-case-executor/scripts','tests')]
from artifact_factory import initial_context,draft_set,write_json
from artifact_tools import ValidationFailure,sha256_file,load_json
from design_state import apply_design
from question_workbook import render_workbook,validate_workbook,read_workbook,import_answers,HEADERS,ANSWER,HEADER_ROW,LEGACY_HEADERS,canonical
from artifact_language import ArtifactText
from xlsx_support import text_cell
from openpyxl import Workbook
from design_pipeline import build_delivery
from openpyxl import load_workbook

class QuestionWorkbookTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.state=Path(self.temp.name)/'.qa-state';self.state.mkdir()
        self.design,self.path=initial_context(self.state)
        self.book_path=render_workbook(self.path)
    def edit(self,value,column=ANSWER+1):
        book=load_workbook(self.book_path);book['需求澄清'].cell(HEADER_ROW+1,column,value);book.save(self.book_path);book.close()
    def test_first_clarification_needs_no_cases_tree_or_confirmation(self):
        validate_workbook(self.path)
        self.assertNotIn('tree',self.design);self.assertNotIn('confirmation',self.design)
        self.assertEqual(self.design['cases'],[])
    def test_literal_reply_is_imported_without_closing_question_or_overwriting_edit(self):
        self.edit('尚未决定，保留待确认😀')
        packet=import_answers(self.path)
        self.assertEqual(packet['responses'],[{'question_id':'Q2.1','text':'尚未决定，保留待确认😀'}])
        self.assertEqual(load_json(self.path)['questions'][0]['answers'],[])
        before=self.book_path.read_bytes()
        with self.assertRaisesRegex(ValidationFailure,'unreviewed clarification answer'):render_workbook(self.path)
        self.assertEqual(self.book_path.read_bytes(),before)
    def test_actual_partial_answer_can_be_retained_without_resolution(self):
        self.edit('局部答复，显示规则仍待定')
        q=self.design['questions'][0]
        q['answers'].append({'text':'局部答复，显示规则仍待定','evidence_ref':'synthetic://cell/1','recorded_at':'2026-11-30T10:00:00Z'})
        result=apply_design(self.path,self.design,base_sha256=sha256_file(self.path))
        render_workbook(self.path);validate_workbook(self.path)
        self.assertEqual(result['questions'][0]['status'],'open')
    def test_resolved_question_retains_reply_and_resolution(self):
        q=self.design['questions'][0]
        q.update(status='resolved',resolution='Synthetic approved member name')
        q['answers'].append({'text':'Synthetic reply: use nickname','evidence_ref':'synthetic://reply/3','recorded_at':'2026-11-30T10:00:00Z'})
        apply_design(self.path,self.design,base_sha256=sha256_file(self.path))
        render_workbook(self.path)
        _,rows=read_workbook(self.book_path)
        row=next(r for r in rows if r[0]=='Q2.1')
        self.assertEqual(row[HEADERS.index('状态')],'已确认')
        self.assertEqual(row[ANSWER],'Synthetic reply: use nickname')
    def test_reply_to_changed_question_requires_reconciliation(self):
        self.edit('Old question reply')
        self.design['questions'][0]['description']='A materially different question'
        write_json(self.path,self.design)
        with self.assertRaisesRegex(ValidationFailure,'changed or missing question'):import_answers(self.path)
    def test_apply_cannot_assign_a_cell_reply_to_reworded_question(self):
        self.edit('Answer to the original question')
        self.design['questions'][0]['description']='A different business question'
        self.design['questions'][0]['answers'].append({'text':'Answer to the original question',
            'evidence_ref':'synthetic://cell/1','recorded_at':'2026-11-30T10:00:00Z'})
        before=self.path.read_bytes()
        with self.assertRaisesRegex(ValidationFailure,'changed question'):
            apply_design(self.path,self.design,base_sha256=sha256_file(self.path))
        self.assertEqual(self.path.read_bytes(),before)
    def test_formula_and_readonly_column_changes_are_rejected(self):
        self.edit('=1+1')
        with self.assertRaises(ValidationFailure):read_workbook(self.book_path)
        self.edit('Question text replaced',2)
        with self.assertRaises(ValidationFailure):read_workbook(self.book_path)
    def test_row_sort_allowed_but_deletion_is_not(self):
        book=load_workbook(self.book_path);sheet=book['需求澄清']
        a=[c.value for c in sheet[3]];b=[c.value for c in sheet[4]]
        for j,(x,y) in enumerate(zip(a,b),1):sheet.cell(3,j).value=y;sheet.cell(4,j).value=x
        book.save(self.book_path);book.close();validate_workbook(self.path)
        book=load_workbook(self.book_path);book['需求澄清'].delete_rows(3);book.save(self.book_path);book.close()
        with self.assertRaisesRegex(ValidationFailure,'IDs/rows'):read_workbook(self.book_path)
    def test_same_workbook_gains_actual_case_links_and_keeps_question_ids(self):
        draft_set(self.state);build_delivery(self.state.parent,'draft')
        baseline,rows=read_workbook(self.book_path)
        row=next(r for r in rows if r[0]=='Q2.1')
        self.assertIn('QA-LOGIN-001',baseline['links'][row[0]]['case_refs'])
        self.assertIn('TP-LOGIN-NICKNAME',baseline['links'][row[0]]['point_refs'])
    def test_empty_inventory_and_english_labels_preserve_literal_unicode(self):
        self.design['project']['output_language']='en'
        self.design['questions'][0]['description']='原始中文问题😀'
        write_json(self.path,self.design)
        render_workbook(self.path)
        book=load_workbook(self.book_path)
        self.assertIn('Requirement Clarification',book.sheetnames)
        self.assertEqual(book['Requirement Clarification'].cell(3,2).value,'原始中文问题😀');book.close()

    def test_compact_view_keeps_questions_replies_options_and_internal_evidence(self):
        q=self.design['questions'][0]
        q['options']=['显示昵称', '显示真实姓名']
        write_json(self.path,self.design);render_workbook(self.path)
        book=load_workbook(self.book_path);sheet=book['需求澄清']
        self.assertEqual([c.value for c in sheet[2]],HEADERS)
        self.assertEqual(sheet.max_column,5)
        self.assertEqual(sheet.freeze_panes,'B3')
        self.assertEqual(sheet.auto_filter.ref,f'A2:E{sheet.max_row}')
        self.assertIn('显示昵称',sheet['B3'].value)
        self.assertEqual(sheet['C3'].fill.fgColor.rgb,'00FFF2CC')
        self.assertEqual(book['_baseline'].sheet_state,'veryHidden')
        self.assertIn('范围说明',book.sheetnames);book.close()
        baseline,_=read_workbook(self.book_path)
        self.assertEqual(baseline['questions'][q['id']],q)
        self.assertEqual(import_answers(self.path)['responses'],[])

    def test_open_partial_and_blocking_questions_stay_visible_before_history(self):
        q=copy.deepcopy(self.design['questions'][0])
        q.update(id='Q-URGENT',blocking=True)
        self.design['questions'].append(q)
        partial=self.design['questions'][0]
        partial['answers']=[{'text':'待定','evidence_ref':'synthetic://reply','recorded_at':'2026-12-01T01:00:00Z'}]
        write_json(self.path,self.design);render_workbook(self.path)
        baseline,rows=read_workbook(self.book_path)
        self.assertEqual(rows[0][0],'Q-URGENT')
        self.assertEqual(rows[1][3],'待补充')
        self.assertEqual(baseline['questions'][partial['id']]['status'],'open')
        book=load_workbook(self.book_path);sheet=book['需求澄清']
        self.assertFalse(sheet.row_dimensions[3].hidden)
        self.assertFalse(sheet.row_dimensions[4].hidden)
        self.assertTrue(sheet.row_dimensions[5].hidden)
        book.close()

    def test_no_open_questions_shows_history_and_no_questions_still_imports(self):
        self.design['questions']=[q for q in self.design['questions'] if q['status']!='open']
        write_json(self.path,self.design)
        # Retiring questions is prohibited; use a new workbook to test this state.
        self.book_path.unlink();render_workbook(self.path)
        book=load_workbook(self.book_path)
        self.assertIn('当前没有待确认问题',book['需求澄清']['A1'].value)
        self.assertFalse(book['需求澄清'].row_dimensions[3].hidden);book.close()
        self.design['questions']=[];self.design['decisions']=[];write_json(self.path,self.design)
        self.book_path.unlink();render_workbook(self.path);validate_workbook(self.path)
        self.assertEqual(import_answers(self.path)['responses'],[])

    def legacy_book(self,language='zh-CN'):
        self.design['project']['output_language']=language;write_json(self.path,self.design)
        tr=ArtifactText(language);book=Workbook();book.remove(book.active)
        rows=[]
        for q in self.design['questions']:
            rows.append([q['id'],'\n'.join(q['source_refs']),q['description'],q['impact'],'','',
                '\n'.join(q.get('options',[])),tr({'open':'待确认','resolved':'已解决','excluded':'已排除'}[q['status']]),
                q['answers'][-1]['text'] if q['answers'] else '',q.get('resolution',''),
                '\n'.join(a['evidence_ref'] for a in q['answers']),tr('否')])
        tr.add_table(book,'需求澄清',LEGACY_HEADERS,rows)
        tr.add_table(book,'使用说明',['项目','说明'],[])
        metadata=book.create_sheet('_baseline');metadata.sheet_state='veryHidden'
        payload=canonical({'language':language,'rows':rows,'questions':{q['id']:q for q in self.design['questions']}})
        for i,(key,value) in enumerate([('format','2.0'),('sha256',hashlib.sha256(payload.encode()).hexdigest()),('payload',payload)],1):
            text_cell(metadata.cell(i,1),key);text_cell(metadata.cell(i,2),value)
        book.save(self.book_path);book.close()

    def test_legacy_reply_requires_reconciliation_before_five_column_migration(self):
        for language in ('zh-CN','en'):
            with self.subTest(language=language):
                self.legacy_book(language);tr=ArtifactText(language)
                book=load_workbook(self.book_path);book[tr('需求澄清')]['I2']='待定😀\n需负责人确认';book.save(self.book_path);book.close()
                before=self.book_path.read_bytes()
                packet=import_answers(self.path)
                self.assertEqual(packet['responses'],[{'question_id':'Q2.1','text':'待定😀\n需负责人确认'}])
                with self.assertRaisesRegex(ValidationFailure,'unreviewed clarification answer'):render_workbook(self.path)
                self.assertEqual(before,self.book_path.read_bytes())
                self.design['questions'][0]['answers'].append({'text':packet['responses'][0]['text'],
                    'evidence_ref':'synthetic://legacy-reply','recorded_at':'2026-12-01T01:00:00Z'})
                write_json(self.path,self.design);render_workbook(self.path);validate_workbook(self.path)
                baseline,rows=read_workbook(self.book_path)
                self.assertEqual(baseline['_format'],'3.0')
                self.assertEqual(rows[0][ANSWER],'待定😀\n需负责人确认')
                self.assertEqual(baseline['questions']['Q2.1']['status'],'open')
                # Reset for the next locale's independent legacy edit.
                self.design['questions'][0]['answers']=[]

    def test_legacy_non_reply_edit_and_reply_to_reworded_question_are_rejected(self):
        self.legacy_book()
        book=load_workbook(self.book_path);book['需求澄清']['F2']='QA-WRONG';book.save(self.book_path);book.close()
        with self.assertRaisesRegex(ValidationFailure,'only the clarification answer'):import_answers(self.path)
        self.legacy_book()
        book=load_workbook(self.book_path);book['需求澄清']['I2']='Old answer';book.save(self.book_path);book.close()
        self.design['questions'][0]['description']='Changed question';write_json(self.path,self.design)
        with self.assertRaisesRegex(ValidationFailure,'changed or missing question'):import_answers(self.path)

    def test_hidden_history_change_requires_regeneration(self):
        self.design['questions'][1]['answers'][0]['evidence_ref']='synthetic://different-evidence'
        write_json(self.path,self.design)
        with self.assertRaisesRegex(ValidationFailure,'stale question'):validate_workbook(self.path)

    def test_reply_after_sorting_maps_to_id_and_cannot_change_confirmed_rule(self):
        book=load_workbook(self.book_path);sheet=book['需求澄清']
        first=[c.value for c in sheet[3]];second=[c.value for c in sheet[4]]
        for j,(a,b) in enumerate(zip(first,second),1):sheet.cell(3,j).value=b;sheet.cell(4,j).value=a
        sheet['C4']='排序后的原始答复'
        book.save(self.book_path);book.close()
        self.assertEqual(import_answers(self.path)['responses'],[{'question_id':first[0],'text':'排序后的原始答复'}])
        book=load_workbook(self.book_path);book['需求澄清']['E4']='自行修改结论';book.save(self.book_path);book.close()
        with self.assertRaisesRegex(ValidationFailure,'only the clarification answer'):import_answers(self.path)

if __name__=='__main__':unittest.main()
