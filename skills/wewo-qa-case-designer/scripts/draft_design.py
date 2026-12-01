"""Explicit unknown business expectations, shared by draft validation and views."""
from __future__ import annotations


def is_draft(artifact):
    return artifact.get('stage', 'final') == 'draft'


def pending_errors(value, *, final, questions=None):
    """Validate each recorded uncertainty without guessing an expected value."""
    errors = []
    if isinstance(value, dict):
        if value.get('status') == 'pending' and 'question_refs' in value:
            label = value.get('id', 'business expectation')
            if final:
                errors.append(label + ': pending business expectation cannot be finalized')
            if questions is not None:
                for qid in value['question_refs']:
                    if qid not in questions:
                        errors.append(label + ': unknown pending question ' + qid)
        for child in value.values():
            errors.extend(pending_errors(child, final=final, questions=questions))
    elif isinstance(value, list):
        for child in value:
            errors.extend(pending_errors(child, final=final, questions=questions))
    return errors


def question_refs(value):
    result = set()
    if isinstance(value, dict):
        result.update(value.get('question_refs', []))
        for key, child in value.items():
            if key != 'question_refs':
                result.update(question_refs(child))
    elif isinstance(value, list):
        for child in value:
            result.update(question_refs(child))
    return result


def pending_text(value, tr):
    return tr('待确认') + ': ' + ', '.join(sorted(question_refs(value)))
