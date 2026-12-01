"""Shared enforcement of the explicitly confirmed company testing boundary.

Classification is authored and semantically reviewed, never guessed from keywords.
"""
EXCLUDED = {'economic', 'sage', 'customer'}
POLICY = 'company-v1'


def case_scope_errors(case):
    review = case.get('scope_review', {})
    if review.get('policy') != POLICY:
        return [case['id'] + ': missing current company scope review; reconcile legacy cases before design/execution']
    if review.get('category') != 'internal':
        return [case['id'] + ': economic, Sage and customer cases are human-owned, including manual-labeled cases']
    if not review.get('reason', '').strip():
        return [case['id'] + ': company scope review needs a substantive reason']
    return []


def scope_rows(context, language):
    """Read-only handoff summary, not human test cases or excluded-business steps."""
    zh = language == 'zh-CN'
    names = {'economic':'金额/经济规则', 'sage':'Sage', 'customer':'商城终端客户'} if zh else {
        'economic':'Economic rules', 'sage':'Sage', 'customer':'Commerce end customers'}
    rows = [[('AI 测试范围' if zh else 'AI testing scope'),
             ('金额/经济规则、Sage、商城终端客户的用例编写和执行由人工负责；相关内部流程只覆盖范围内的行为。' if zh else
              'Economic rules, Sage and commerce end-customer case design and execution are human-owned; related internal flows cover only in-scope behavior.')]]
    for item in context.get('exclusions', []):
        if item['category'] in EXCLUDED:
            rows.append([('人工接手范围' if zh else 'Human handoff scope'),
                         f"{item['id']} [{names[item['category']]}] {item['description']} — {item['reason']}"])
    return rows
