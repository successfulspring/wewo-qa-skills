"""One persistent clarification workbook, available before any case design."""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from artifact_language import ArtifactText, output_language
from artifact_layout import clarification_workbook_path
from artifact_tools import ValidationFailure, sha256_file, validate_manifest_file, write_bytes_atomic
from draft_design import question_refs
from xlsx_support import load_case_excel, text_cell, workbook_bytes
from validation_session import operation


HEADERS = ['编号', '需要你确认的问题', '你的答复', '状态', '确认结果']
LEGACY_HEADERS = ['疑问编号', '需求追溯', '待确认内容', '影响', '测试点编号', '用例编号',
                  '可选处理方式', '澄清状态', '答复内容', '处理结论', '答复依据', '阻塞整体确认']
ANSWER = HEADERS.index('你的答复')
HEADER_ROW = 2
SHEET = '需求澄清'
FORMAT = '3.0'


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def question_links(context):
    links = {}
    for question in context['questions']:
        qid = question['id']
        cases = [c for c in context['cases'] if qid in question_refs(c) or set(question.get('point_refs', [])) & set(c['test_point_refs'])]
        points = set(question.get('point_refs', [])) | {p for c in cases for a in c['assertions'] if qid in question_refs(a) for p in a['test_point_refs']}
        links[qid] = {'point_refs': sorted(points), 'case_refs': [c['id'] for c in cases]}
    return links


def question_row(question, tr):
    text = question['description']
    if question.get('options'):
        text += '\n' + tr('参考选项') + ':\n' + '\n'.join(question['options'])
    status = {'resolved':'已确认', 'excluded':'本次不涉及'}.get(question['status'])
    if status is None:
        status = '待补充' if question['answers'] else '待答复'
    return [question['id'], text, question['answers'][-1]['text'] if question['answers'] else '',
            tr(status), question.get('resolution', '')]


def clarification_rows(context):
    tr = ArtifactText(output_language(context))
    # Stable sorting preserves author order within each group and keeps urgent
    # scope questions visible without exposing internal blocking flags.
    questions = sorted(context['questions'], key=lambda q:
                       (q['status'] != 'open', not (q['status'] == 'open' and q.get('blocking'))))
    return [question_row(q, tr) for q in questions]


def render_bytes(context):
    from testing_scope import scope_rows
    tr = ArtifactText(output_language(context))
    rows = clarification_rows(context)
    workbook = Workbook()
    workbook.remove(workbook.active)
    sheet = tr.add_table(workbook, SHEET, HEADERS, rows, {
        '编号':12, '需要你确认的问题':52, '你的答复':36, '状态':16, '确认结果':40}, header_row=HEADER_ROW)
    sheet.merge_cells('A1:E1')
    instruction = tr('请填写黄色“你的答复”列；不确定可写“待定”，也可以按编号在聊天中回答。')
    open_count = sum(q['status'] == 'open' for q in context['questions'])
    if not open_count:
        instruction = tr('当前没有待确认问题。') + ' ' + instruction
    elif open_count < len(rows):
        instruction += ' ' + tr('已处理的问题保留在下方，可展开查看。')
    text_cell(sheet['A1'], instruction)
    sheet['A1'].font = Font(name='Calibri', size=11, color='444444')
    sheet['A1'].alignment = Alignment(vertical='center', wrap_text=True)
    sheet.row_dimensions[1].height = 36
    sheet.freeze_panes = 'B3'
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    for row in sheet.iter_rows(min_row=HEADER_ROW + 1):
        row[ANSWER].fill = PatternFill('solid', fgColor='FFF2CC')
    if open_count and open_count < len(rows):
        sheet.sheet_properties.outlinePr.summaryBelow = False
        start = HEADER_ROW + 1 + open_count
        sheet.row_dimensions.group(start, HEADER_ROW + len(rows), outline_level=1, hidden=True)
        sheet.row_dimensions[start - 1].collapsed = True
    tr.add_table(workbook, '范围说明', ['项目', '说明'], [
        [tr('项目'), context['project']['name']],
    ] + scope_rows(context, output_language(context)), {'项目':24, '说明':110})
    metadata = workbook.create_sheet('_baseline')
    metadata.sheet_state = 'veryHidden'
    payload = canonical({'language':output_language(context), 'rows':rows,
                         'questions':{q['id']:q for q in context['questions']}, 'links':question_links(context)})
    meta = [('format', FORMAT), ('sha256', hashlib.sha256(payload.encode()).hexdigest())]
    meta += [('payload', payload[i:i + 30000]) for i in range(0, len(payload), 30000)]
    for i, values in enumerate(meta, 1):
        for j, value in enumerate(values, 1):
            text_cell(metadata.cell(i, j), value)
    return workbook_bytes(workbook)


def read_workbook(path):
    book = load_case_excel(path)
    try:
        metadata = list(book['_baseline'].values)
        values = {r[0]:r[1] for r in metadata if r[0] != 'payload'}
        payload = ''.join(r[1] for r in metadata if r[0] == 'payload')
        version = values.get('format')
        if version not in {FORMAT, '2.0'} or values.get('sha256') != hashlib.sha256(payload.encode()).hexdigest():
            raise ValidationFailure(['clarification workbook baseline changed or unsupported format'])
        baseline = json.loads(payload)
        tr = ArtifactText(baseline['language'])
        if set(book.sheetnames) != {tr(SHEET), tr('范围说明' if version == FORMAT else '使用说明'), '_baseline'}:
            raise ValidationFailure(['preserve the clarification workbook sheets'])
        headers = HEADERS if version == FORMAT else LEGACY_HEADERS
        answer = ANSWER if version == FORMAT else LEGACY_HEADERS.index('答复内容')
        rows = [[r[h] for h in headers] for r in tr.read_table(book, SHEET, headers,
                header_row=HEADER_ROW if version == FORMAT else 1)]
        original = {r[0]:r for r in baseline['rows']}
        if len(rows) != len(original) or {r[0] for r in rows} != set(original):
            raise ValidationFailure(['clarification question IDs/rows changed; retain every question'])
        for row in rows:
            if any(a != b for i, (a,b) in enumerate(zip(row, original[row[0]])) if i != answer):
                raise ValidationFailure([row[0] + ': only the clarification answer column is editable'])
        if version == '2.0':
            # Verify the entire old view before projecting it into the new one.
            # No old reply is guessed, approved or rewritten during migration.
            def project(row):
                result = question_row(baseline['questions'][row[0]], tr)
                result[ANSWER] = row[answer]
                return result
            rows = [project(row) for row in rows]
            baseline['rows'] = [project(row) for row in baseline['rows']]
        baseline['_format'] = version
        return baseline, rows
    except (KeyError, ValueError, TypeError, IndexError) as exc:
        raise ValidationFailure(['invalid clarification workbook: ' + str(exc)]) from exc
    finally:
        book.close()


def protect_answers(context_path, context):
    path = clarification_workbook_path(context_path)
    if not path.exists():
        return
    baseline, edited = read_workbook(path)
    before = {r[0]:r for r in baseline['rows']}
    current = {r[0]:r for r in clarification_rows(context)}
    if set(before) - set(current):
        raise ValidationFailure(['retain resolved questions before updating the clarification workbook'])
    for row in edited:
        if row[ANSWER] != before[row[0]][ANSWER]:
            prior = baseline['questions'][row[0]]
            question = next(q for q in context['questions'] if q['id'] == row[0])
            if any(question.get(k) != prior.get(k) for k in ('description', 'options', 'source_refs', 'impact')):
                raise ValidationFailure([row[0] + ': answer addresses a changed question; retain the original and reconcile its reply first'])
        if row[ANSWER] != before[row[0]][ANSWER] and row[ANSWER] != current[row[0]][ANSWER]:
            raise ValidationFailure([row[0] + ': unreviewed clarification answer; import and reconcile before exporting'])


@operation
def render_workbook(context_path, *, draft=False):
    context = validate_manifest_file(context_path, final=False)
    path = clarification_workbook_path(context_path)
    protect_answers(context_path, context)
    write_bytes_atomic(path, render_bytes(context))
    validate_workbook(context_path, draft=draft)
    return path


@operation
def validate_workbook(context_path, *, draft=False):
    context = validate_manifest_file(context_path, final=False)
    baseline, rows = read_workbook(clarification_workbook_path(context_path))
    if baseline['_format'] != FORMAT:
        raise ValidationFailure(['legacy clarification workbook: import replies and regenerate the five-column view'])
    if (baseline['language'] != output_language(context) or sorted(rows) != sorted(clarification_rows(context))
            or baseline['questions'] != {q['id']:q for q in context['questions']}
            or baseline.get('links') != question_links(context)):
        raise ValidationFailure(['clarification workbook has unreviewed answers or stale question/status/case links; reconcile and rerender'])


def import_answers(context_path):
    """Return literal cell edits as one evidence packet; do not approve or mutate state."""
    context = validate_manifest_file(context_path, final=False)
    path = clarification_workbook_path(context_path)
    baseline, rows = read_workbook(path)
    before = {r[0]:r for r in baseline['rows']}
    questions = {q['id']:q for q in context['questions']}
    responses = []
    for row in rows:
        qid = row[0]
        if row[ANSWER] == before[qid][ANSWER]:
            continue
        current = questions.get(qid, {})
        prior = baseline['questions'][qid]
        if any(current.get(k) != prior.get(k) for k in ('description', 'options', 'source_refs', 'impact')):
            raise ValidationFailure([qid + ': answer addresses a changed or missing question; reconcile its prior wording first'])
        responses.append({'question_id':qid, 'text':row[ANSWER]})
    return {'workbook':str(path), 'sha256':sha256_file(path), 'responses':responses}


def main(operation):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('context', type=Path)
    parser.add_argument('--draft', action='store_true', help='Use the current draft case manifest when present.')
    args = parser.parse_args()
    path = args.context.resolve()
    if operation == 'render':
        print('WROTE: ' + str(render_workbook(path, draft=args.draft)))
    elif operation == 'validate':
        validate_workbook(path, draft=args.draft)
        print('OK: independent clarification workbook matches questions, replies and current cases')
    else:
        sys.stdout.reconfigure(encoding='utf-8')
        print(json.dumps(import_answers(path), ensure_ascii=False, indent=2))
    return 0


def render_main():
    return main('render')


def validate_main():
    return main('validate')


def import_main():
    return main('import')
