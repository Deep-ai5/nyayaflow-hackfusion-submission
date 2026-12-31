"""Disposable, seeded V1 Officer Desk: npm run smoke -- --queue."""
import os
from pathlib import Path
import re
import sys
from urllib.parse import parse_qsl, urlsplit

from playwright.sync_api import expect, sync_playwright


def check_page(desk, cases, offset=0):
    rows = cases[offset:offset + 50]
    count = f'Showing {offset + 1}–{offset + len(rows)} of {len(cases)} cases' if rows else '0 cases'
    expect(desk.get_by_text(count, exact=True)).to_be_visible()
    selector = desk.get_by_label('Case page', exact=True)
    if len(cases) > 50:
        expect(selector).to_have_value(str(offset // 50 + 1))
    else:
        expect(selector).to_have_count(0)
    # Only selectable rows belong to this page. SLA alerts have their own IDs.
    ids = desk.get_by_role('button').get_by_text(re.compile(r'^GRV-\d+$'))
    if rows:
        expect(ids).to_have_text([g['id'] for g in rows])
    else:
        expect(ids).to_have_count(0)
        expect(desk.get_by_text('No grievances match the selected filters.')).to_be_visible()


def check_detail(desk, case):
    expect(desk.get_by_role('tab', name='Review & Act')).to_have_attribute('aria-selected', 'true')
    timeline = desk.get_by_label('Grievance journey timeline for ' + case['id'])
    expect(timeline).to_contain_text(f"{case['status']} · v{case['case_version']}")
    expect(desk.get_by_text(case['original_text'], exact=True)).to_be_visible()
    work = desk.locator('#work-' + case['id'])
    expect(work.locator('header b')).to_have_text(case['workflow']['owner'])
    return work


def check_filters(page, desk, cases, case):
    page.set_viewport_size({'width': 390, 'height': 900})
    desk.get_by_role('button', name='Search & Filter').click()
    pages = desk.get_by_role('navigation', name='Case pages')
    search = desk.get_by_label('Search grievances by ID, locality, or keyword')
    controls = {key: desk.get_by_label('Filter by ' + key) for key in ('status', 'priority', 'taluka')}
    tabs = desk.get_by_role('tablist', name='Officer workspace views').get_by_role('tab')
    expect(tabs).to_have_count(8)
    for name in ('All Cases', 'Review & Act', 'Grouped Issues', 'Civic Map', 'Feedback', 'Rules & SLA', 'Extensions', 'Team & Roles'):
        expect(tabs.filter(has_text=name)).to_be_visible()
    for control in [pages, search, *controls.values(), *tabs.all()]:
        expect(control).to_be_visible()
        box = control.bounding_box()
        assert 0 <= box['x'] and box['x'] + box['width'] <= 390, f'Mobile overflow: {control} {box}'
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Mobile page overflow'

    matches, filters = cases, {}
    for key, field in [('status', 'status'), ('priority', 'priority_band'), ('taluka', 'taluka')]:
        filters[key] = case[field]
        with page.expect_response('**/api/v1/grievances?*') as response:
            controls[key].select_option(case[field])
        query = dict(parse_qsl(urlsplit(response.value.url).query))
        assert response.value.ok and filters.items() <= query.items(), (filters, query)
        matches = [g for g in matches if g[field] == case[field]]
        check_page(desk, matches)
        if len(matches) > 50:
            pages.get_by_role('button', name='Next').click()
            check_page(desk, matches, 50)

    search.fill(case['id'])
    check_page(desk, [case])
    controls['status'].select_option('RESOLVED')
    check_page(desk, [])
    desk.get_by_role('button', name='Clear filters').click()
    expect(search).to_have_value('')
    for control in controls.values():
        expect(control).to_have_value('ALL')
    check_page(desk, cases)

    # A page-one search must reach a case that is only on page sixteen.
    with page.expect_response('**/api/v1/grievances?*') as response:
        search.fill(case['id'])
    assert dict(parse_qsl(urlsplit(response.value.url).query))['q'] == case['id']
    assert [g['id'] for g in response.value.json()['items']] == [case['id']]
    check_page(desk, [case])
    page.set_viewport_size({'width': 1366, 'height': 900})


def check_reassignment(page, desk, case, api):
    case_id, old = case['id'], case['department_id']
    target = next(d for d in api('/departments')['items'] if not d['is_real_contact'] and d['department_id'] != old)
    new = target['department_id']
    desk.get_by_role('button', name='Priority Math & Manual Officer Override').click()
    assign = desk.get_by_label('Reassign department')
    expect(assign).to_have_value(old)
    with page.expect_response(f'**/api/v1/officer/grievances/{case_id}/assign') as assigned:
        assign.select_option(new)
    assert assigned.value.ok, f'{case_id} reassignment: HTTP {assigned.value.status}'

    # Verify a fresh read, including the original history and the single new officer action.
    detail = api('/grievances/' + case_id)
    updated = detail['grievance']
    assert updated['id'] == case_id and updated['case_version'] == case['case_version'] + 1
    assert updated['submitted_at'] == case['submitted_at'] and updated['trace_id'] == case['trace_id']
    assert updated['department_id'] == new and updated['department_name'] == target['department_name']
    assert updated['workflow']['manualDepartment'] == new and updated['workflow']['owner'].startswith(new + ' · ')
    events = updated['workflow']['events']
    assert case['workflow']['events'] and events[:-1] == case['workflow']['events']
    assert events[-1]['reason'] == f'Reassignment {old} → {new}'
    assert sum(log['operation'] == 'officer_reassign_department' for log in detail['audit_logs']) == 1

    work = check_detail(desk, updated)
    expect(assign).to_have_value(new)
    work.get_by_text('Case history ·').click()
    expect(work.locator('ol li p')).to_have_text([event['reason'] for event in events])
    desk.get_by_role('tab', name='All Cases').click()
    check_page(desk, [updated])
    row = desk.get_by_role('button', name=case_id)
    expect(row).to_contain_text(f"{target['department_name']} ({updated['status']})")
    print(f'PASS: {case_id} reassigned {old} → {new} with history in the desk and API')


def run(page, base, password):
    origin = base.removesuffix('/api/v1')
    errors = []

    def console(message):
        if message.type == 'error' and message.location['url'].startswith(origin + '/'):
            errors.append(message.text)

    page.set_default_timeout(6000)
    page.on('console', console)
    page.on('pageerror', lambda error: errors.append(str(error)))
    # Keep the CDN and web fonts offline. All dashboard and API requests go to the real server.
    page.route(lambda url: not url.startswith(origin + '/'), lambda route: route.abort())
    page.goto(origin + '/login')
    page.get_by_label('Email Address').fill('qa@example.invalid')
    page.locator('input[type=password]').fill(password)
    with page.expect_response(base + '/auth/login') as login:
        page.locator('form').get_by_role('button', name='Sign In').click()
    token = login.value.json()['token']
    page.wait_for_url('**/dev')
    page.get_by_role('link', name='Officer Desk').click()

    def api(path):
        response = page.request.get(base + path, headers={'Authorization': f'Bearer {token}'})
        assert response.ok, f'{path}: HTTP {response.status}'
        return response.json()

    # Read the complete seed independently of the UI's 50-row windows and filters.
    cases = []
    for offset in range(0, 800, 200):
        batch = api(f'/grievances?limit=200&offset={offset}')
        assert batch['total'] == 800, 'Expected exactly 800 V1 demo cases'
        cases.extend(batch['items'])
    assert len(cases) == len({g['id'] for g in cases}) == 800
    case = next(g for g in cases[750:] if g['status'] in ('SUBMITTED', 'IN_PROGRESS')
                and not (g['sensitive'] or g['identity_hiding'] or g['is_danger_case']))
    case_id = case['id']
    assert case['workflow']['version'] == 1 and case['citizen_session_id'] == 'dataset:' + case_id
    desk = page.get_by_role('region', name='Officer Command Center')
    pages = desk.get_by_role('navigation', name='Case pages')
    row = desk.get_by_role('button', name=case_id)
    check_page(desk, cases)
    open_cases = [g for g in cases if g['status'] not in ('RESOLVED', 'DRAFT')]
    urgent = sum(g['priority_band'] in ('P1', 'P2') for g in open_cases)
    for label, value in [('Open cases', len(open_cases)), ('Urgent priority', urgent),
                         ('Pending approvals', api('/approvals')['pending_count'])]:
        tile = desk.get_by_role('region', name=label, exact=True)
        expect(tile.get_by_text(str(value), exact=True)).to_be_visible()
    expect(desk.get_by_role('img', name='Department P75 resolution hours')).to_be_visible()
    risk = desk.locator('section').filter(has=page.get_by_text('Live SLA risk check', exact=True))
    with page.expect_response(base + '/intelligence/sla-risk') as result:
        risk.get_by_role('button', name='Check', exact=True).click()
    assert result.value.ok, result.value.status
    alerts = result.value.json()['alerts']
    assert len(alerts) >= 4, 'Expected SLA alerts for seeded V1 cases'
    expect(risk.get_by_text(re.compile(r'^GRV-\d+$'))).to_have_text([a['grievance_id'] for a in alerts[:4]])
    expect(pages.get_by_role('button', name='Previous')).to_be_disabled()
    pages.get_by_role('button', name='Next').click()
    check_page(desk, cases, 50)
    pages.get_by_label('Case page').select_option('16')
    check_page(desk, cases, 750)
    expect(pages.get_by_role('button', name='Next')).to_be_disabled()
    row.click()
    check_detail(desk, case)

    # The admin workspace exposes the same desk with an explicit in-session refresh.
    page.get_by_role('link', name='Dev Workspace').click()
    with page.expect_response(base + '/grievances/' + case_id) as refreshed:
        page.get_by_role('button', name='Refresh workspace state').click()
    assert refreshed.value.json()['grievance']['id'] == case_id
    check_detail(desk, case)
    page.get_by_role('link', name='Officer Desk').click()
    desk.get_by_role('tab', name='All Cases').click()
    check_page(desk, cases)
    check_filters(page, desk, cases, case)
    print('PASS: 800 cases, pages 1/2/16, selected detail on refresh, mobile search and filters')

    row.click()
    check_detail(desk, case)
    check_reassignment(page, desk, case, api)
    assert not errors, errors


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf8')
    base = os.environ.get('SMOKE_BASE', '')
    if not re.fullmatch(r'http://127\.0\.0\.1:\d+/api/v1', base) or urlsplit(base).port == 3197:
        sys.exit('Expected SMOKE_BASE=http://127.0.0.1:PORT/api/v1 on a disposable server')
    with sync_playwright() as p:
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        with p.chromium.launch(channel='msedge' if edge.exists() else None) as browser:
            page = browser.new_page(viewport={'width': 1366, 'height': 900}, reduced_motion='reduce', service_workers='block')
            run(page, base, os.environ['SMOKE_ADMIN'])
