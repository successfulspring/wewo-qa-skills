"""One authored design, mechanical validation, and atomic revision updates."""
from __future__ import annotations

import argparse
import copy
from datetime import datetime, timezone
import json
from pathlib import Path

from artifact_tools import (ValidationFailure, DESIGNER_SCHEMA_ROOT, load_json, schema_errors,
                            sha256_file, walk_test_points, _duplicates, review_errors)
from state_transaction import publish_batch
from validation_session import operation

SCHEMA = DESIGNER_SCHEMA_ROOT / 'design.schema.json'


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def validate_structure(design, *, final=False, require_tree=False):
    if not isinstance(design, dict) or design.get('schema_version') != '3.0':
        raise ValidationFailure(['design schema 3.0 required; preserve earlier directories and migrate their reviewed content and edits explicitly'])
    errors = schema_errors(design, SCHEMA)
    if errors:
        raise ValidationFailure(errors)
    sources = {s['id']: s for s in design['sources']}
    decisions = {d['id']: d for d in design['decisions']}
    questions = {q['id']: q for q in design['questions']}
    for field in ('sources', 'decisions', 'questions', 'exclusions'):
        errors.extend('duplicate ' + field + ' id: ' + key for key in _duplicates(x['id'] for x in design[field]))

    def trace(ref, label, included=False):
        ident, sep, anchor = ref.partition('#')
        if ident in sources:
            source = sources[ident]
            if sep and anchor not in {x['anchor'] for x in source['excerpts']}:
                errors.append(label + ': unknown source anchor ' + ref)
            if included and (source['scope'] != 'included' or source['read_status'] != 'read'):
                errors.append(label + ': excluded/unread source cannot establish a test expectation')
            if included and any(ref in x['source_refs'] or ident in x['source_refs'] for x in design['exclusions']):
                errors.append(label + ': excluded business source is human-owned')
        elif ident in decisions and not sep:
            if included and decisions[ident]['status'] != 'confirmed':
                errors.append(label + ': test expectation requires a confirmed decision')
        else:
            errors.append(label + ': unknown source or decision ' + ref)

    for source in sources.values():
        errors.extend(source['id'] + ': duplicate source anchor ' + key for key in _duplicates(x['anchor'] for x in source['excerpts']))
        if source['scope'] == 'included' and source['read_status'] != 'read':
            errors.append(source['id'] + ': included material must be read')
        if source['scope'] == 'excluded' and not source.get('exclusion_reason', '').strip():
            errors.append(source['id'] + ': excluded material needs a reason')
    for item in [*design['questions'], *design['exclusions'], *design['decisions']]:
        for ref in item.get('source_refs', []):
            trace(ref, item['id'])
    for decision in decisions.values():
        if decision.get('question_id') and decision['question_id'] not in questions:
            errors.append(decision['id'] + ': unknown question')
        if decision['status'] == 'superseded':
            seen, node = {decision['id']}, decision
            while node.get('status') == 'superseded':
                ref = node.get('superseded_by')
                if ref not in decisions or ref in seen:
                    errors.append(decision['id'] + ': missing or cyclic replacement decision')
                    break
                seen.add(ref)
                node = decisions[ref]
        elif final and decision['status'] != 'confirmed':
            errors.append(decision['id'] + ': unconfirmed business decision')
    for question in questions.values():
        if question['status'] != 'open' and (not question['answers'] or not question.get('resolution', '').strip()):
            errors.append(question['id'] + ': resolution needs an actual reply and a conclusion')
        if question['status'] == 'open' and (final or (question.get('blocking') and design['stage'] != 'clarification')):
            errors.append(question['id'] + ': unresolved business question')
    if design['stage'] != 'clarification' and not design.get('confirmation'):
        errors.append('record actual overall scope confirmation before case design')
    if final:
        if design['stage'] != 'final':
            errors.append('draft design cannot enter execution')
        if design['review']['status'] != 'confirmed' or not design['review'].get('reviewed_at'):
            errors.append('design review is pending')
        errors.extend(review_errors(design['review'], final=True))
    tree = design.get('tree')
    if require_tree and not tree:
        errors.append('authored business tree is required')
    if tree:
        nodes = list(walk_test_points(tree))
        ids = {n['id'] for n in nodes}
        errors.extend('duplicate test point id: ' + key for key in _duplicates(n['id'] for n in nodes))
        if tree['id'] != 'TP-ROOT' or tree['kind'] != 'root' or not tree['children']:
            errors.append('business tree requires TP-ROOT and meaningful child branches')
        for node in nodes:
            if node is not tree and (node['id'] == 'TP-ROOT' or node['kind'] == 'root'):
                errors.append(node['id'] + ': invalid nested root')
            if not node['children'] and (not node['trace_refs'] or not node.get('verification')):
                errors.append(node['id'] + ': leaf needs source-backed verification')
            for ref in node['trace_refs']:
                trace(ref, node['id'], included=True)
            if node['status'] == 'pending':
                if final:
                    errors.append(node['id'] + ': pending expectation cannot be finalized')
                for ref in node.get('question_refs', []):
                    if questions.get(ref, {}).get('status') != 'open':
                        errors.append(node['id'] + ': pending expectation requires an open question')
            elif final and node['status'] != 'confirmed':
                errors.append(node['id'] + ': unconfirmed test point')
        for question in questions.values():
            if set(question.get('point_refs', [])) - ids:
                errors.append(question['id'] + ': unknown linked test point')
    elif design['cases']:
        errors.append('cases require an authored business tree')
    if errors:
        raise ValidationFailure(errors)


def normalize(design):
    """Fill structural defaults and redundant references; never author business behavior."""
    result = copy.deepcopy(design)
    result.setdefault('schema_version', '3.0')
    for key in ('decisions', 'questions', 'exclusions', 'cases', 'runtime_requirements'):
        result.setdefault(key, [])
    result.setdefault('review', {'status': 'pending'})
    def tree(node, root=False):
        node.setdefault('children', [])
        node.setdefault('kind', 'root' if root else 'feature' if node['children'] else 'oracle')
        node.setdefault('status', 'confirmed')
        for child in node['children']:
            tree(child)
        if node['children']:
            node['trace_refs'] = sorted({ref for c in node['children'] for ref in c['trace_refs']})
    if result.get('tree'):
        tree(result['tree'], True)
        leaves = {n['id']: n for n in walk_test_points(result['tree']) if not n['children']}
        for case in result['cases']:
            refs = list(dict.fromkeys(ref for a in case['assertions'] for ref in a['test_point_refs']))
            if set(case.get('test_point_refs', [])) != set(refs):
                case['test_point_refs'] = refs
            sources = list(dict.fromkeys(ref for pid in refs if pid in leaves for ref in leaves[pid]['trace_refs']))
            if set(case.get('source_refs', [])) != set(sources):
                case['source_refs'] = sources
    return result


def protect_edits(path, candidate):
    from case_workbook import read_case_workbook, _edits_preserved
    from artifact_layout import SUITES, case_workbook_path
    for suite in SUITES:
        book = case_workbook_path(path, suite)
        if not book.exists():
            continue
        edited, original, _ = read_case_workbook(book)
        for field in ('cases', 'runtime_requirements'):
            before, after, reviewed = ({x['id']: x for x in data[field]} for data in (original, edited, candidate))
            if not _edits_preserved(before, after, reviewed):
                raise ValidationFailure([book.name + ': unreviewed edits; import and reconcile before applying'])
    from question_workbook import protect_answers
    protect_answers(path, candidate)


@operation
def apply_design(path, candidate, *, base_sha256=None, review_notes=None, change_note=None):
    from artifact_tools import validate_manifest_data
    path = Path(path).resolve()
    if path.name != 'design.json':
        raise ValidationFailure(['the canonical file must be named design.json'])
    if any((path.parent / name).exists() for name in ('design-context.json', 'test-points.json', 'test-manifest.json')):
        raise ValidationFailure(['preserve the old delivery directory; migrate to a separate directory'])
    digest = sha256_file(path) if path.exists() else None
    if digest != base_sha256:
        raise ValidationFailure(['stale design revision; reread before applying'])
    original = load_json(path) if path.exists() else None
    try:
        candidate = normalize(candidate)
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValidationFailure(['invalid authored design structure: ' + str(exc)]) from exc
    business = lambda data: {k: v for k, v in data.items() if k not in {'review', 'stage', 'generated_at'}}
    changed = original is None or business(original) != business(candidate)
    if changed:
        findings = copy.deepcopy(candidate.get('review', {}).get('findings', []))
        candidate['review'] = {'status': 'pending', **({'findings': findings} if findings else {})}
    if review_notes is not None:
        if not review_notes.strip():
            raise ValidationFailure(['review requires an authored conclusion'])
        candidate['review'] = {**candidate['review'], 'status': 'confirmed', 'notes': review_notes,
                               'reviewed_at': datetime.now(timezone.utc).isoformat()}
    if original and {k: v for k, v in original.items() if k != 'generated_at'} == {k: v for k, v in candidate.items() if k != 'generated_at'}:
        validate_manifest_data(original, final=original['stage'] == 'final')
        protect_edits(path, original)
        return original
    candidate['generated_at'] = datetime.now(timezone.utc).isoformat()
    validate_manifest_data(candidate, final=candidate['stage'] == 'final')
    if original:
        current_questions = {q['id']: q for q in candidate['questions']}
        for old in original['questions']:
            new = current_questions.get(old['id'])
            if new is None or new['answers'][:len(old['answers'])] != old['answers']:
                raise ValidationFailure([old['id'] + ': retain question and actual reply history'])
        if {c['id'] for c in original['cases']} - {c['id'] for c in candidate['cases']} and not (change_note or '').strip():
            raise ValidationFailure(['retiring cases requires a change note; the prior design is retained automatically'])
        protect_edits(path, candidate)
    raw = (json.dumps(candidate, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    files = {path: raw}
    if original:
        archive = path.parent / 'history' / (digest + '.json')
        if not archive.exists():
            files[archive] = (json.dumps({'design': original, 'change_note': change_note or ''}, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    publish_batch(files, path.parent / 'work' / 'transactions', {str(path): digest})
    return candidate


def main():
    parser = argparse.ArgumentParser(description='Apply one authored design, preserving edits and the prior revision.')
    parser.add_argument('design', type=Path)
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--base-sha256')
    parser.add_argument('--review-notes')
    parser.add_argument('--change-note')
    args = parser.parse_args()
    apply_design(args.design, load_json(args.input), base_sha256=args.base_sha256,
                 review_notes=args.review_notes, change_note=args.change_note)
    print('WROTE: ' + str(args.design) + '; sha256=' + sha256_file(args.design))
    return 0


def inspect_main():
    parser = argparse.ArgumentParser(description='Inspect the single design schema or current summary.')
    parser.add_argument('design', type=Path, nargs='?')
    parser.add_argument('--schema', nargs='?', const='design')
    args = parser.parse_args()
    if args.schema:
        schema = load_json(SCHEMA)
        if args.schema == 'list':
            value = ['design', *schema['$defs']]
        elif args.schema == 'design':
            value = {k: v for k, v in schema.items() if k != '$defs'}
        elif args.schema in schema['$defs']:
            value = schema['$defs'][args.schema]
        else:
            raise ValidationFailure(['unknown schema definition; use --schema list'])
    elif args.design:
        data = load_json(args.design)
        validate_structure(data)
        value = {'stage': data['stage'], 'project': data['project'], 'cases': len(data['cases']),
                 'questions': data['questions'], 'sha256': sha256_file(args.design)}
    else:
        parser.error('supply design.json or --schema')
    print(json.dumps(value, ensure_ascii=False, indent=2))
    return 0


def validate_main():
    from artifact_tools import validate_manifest_file
    parser = argparse.ArgumentParser(description='Validate the single design; drafts are not executable.')
    parser.add_argument('design', type=Path)
    parser.add_argument('--draft', action='store_true')
    args = parser.parse_args()
    design = validate_manifest_file(args.design, final=not args.draft)
    print(f"OK: {args.design} ({len(design['cases'])} cases)")
    return 0
