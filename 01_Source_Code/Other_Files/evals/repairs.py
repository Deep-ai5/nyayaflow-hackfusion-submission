"""Mobile repair smoke (--repairs). Only static assets and disposable local auth reach SMOKE_BASE."""
import os
from pathlib import Path
import re
import sys

from playwright.sync_api import expect, sync_playwright


def button(scope, name):
    return scope.get_by_role('button', name=name, exact=True)


def repair(ref, version, note, status='IN_PROGRESS', **fields):
    return {
        'id': ref, 'case_version': version, 'status': status, 'language': 'en',
        'original_text': 'Leaking pipe by the library', 'submitted_at': '2026-01-02T12:00:00Z',
        'taluka': 'Nanded', 'category_id': 'C004', 'department_name': 'Water supply',
        'priority_band': 'P2', 'policy_decision': 'ALLOW',
        'sensitive': False, 'identity_hiding': False, 'is_danger_case': False,
        'workflow': {
            'version': 2, 'owner': 'Water team', 'deadline': '2026-01-04T12:00:00Z',
            'missing': [], 'events': [], 'tasks': [], 'reminders': 0,
            'confirmation': status == 'IN_PROGRESS', 'note': note,
        },
        **fields,
    }


# Exercise each protection with a workflow note and with only the legacy fallback.
PROTECTED = [
    repair(f'GRV-2026-81{i}{j}', 4, note, citizen_session_id='Withheld',
           resolution_notes='Private resolution note', **{flag: True})
    for i, flag in enumerate(('sensitive', 'identity_hiding', 'is_danger_case'), 1)
    for j, note in enumerate(('Private workflow note', ''))
]


class RepairFeed:
    def __init__(self, base):
        self.base = base
        self.origin = base.removesuffix('/api/v1')
        self.user_id = None
        self.current = None
        self.next_result = None
        self.streams = []
        self.posts = []
        self.errors = []

    def route(self, route):
        request = route.request
        url, method = request.url, request.method
        if not url.startswith(self.origin + '/'):
            return route.abort()
        path = url.removeprefix(self.base)
        if method == 'POST' and path == '/auth/login':
            return route.fallback()
        if method == 'GET':
            if not url.startswith(self.origin + '/api/') or path == '/auth/config':
                return route.fallback()
            if path == '/events':
                # An early EOF schedules a reconnect. Hold the request until teardown.
                self.streams.append(route)
                return
            if path == '/health':
                return route.fulfill(json={'status': 'ok', 'autonomy_mode': 'GUARDED',
                                           'demo_clock_offset_hours': 0, 'effective_now': '2026-01-03T12:00:00Z'})
            if path == '/categories':
                return route.fulfill(json={'categories': [{'category_id': 'C004'}], 'departments': []})
            items = [self.current, *PROTECTED] if self.current else PROTECTED
            if path == '/grievances':
                active = [g for g in items if g['status'] not in ('DRAFT', 'RESOLVED')]
                scope = {
                    'total': len(items), 'open': len(active),
                    'pending_review': sum(g['status'] in ('PENDING_HUMAN_REVIEW', 'REOPENED_DISPUTE') for g in active),
                    'urgent': sum(g['priority_band'] in ('P1', 'P2') for g in active),
                    'talukas': sorted({g['taluka'] for g in items}),
                }
                return route.fulfill(json={'items': items, 'total': len(items), 'scope': scope,
                                           'followup_requested': 0, 'limit': 50, 'offset': 0})
            for case in items:
                if path == f"/grievances/{case['id']}":
                    return route.fulfill(json={'grievance': case, 'approvals': [], 'audit_logs': [], 'incident': None})
                if path == f"/grievances/{case['id']}/messages":
                    return route.fulfill(json={'grievance_id': case['id'], 'case_version': case['case_version'],
                                               'messages': [], 'audit_logs': []})
                if path == f"/grievances/{case['id']}/feedback":
                    return route.fulfill(json={'items': []})

        case = self.current
        if case:
            target = '/grievances/' + case['id']
            if method == 'GET' and path == target + '/timeline':
                version = case['case_version']
                return route.fulfill(json={
                    'grievance_id': case['id'], 'case_version': version, 'status': case['status'],
                    'department_name': case['department_name'],
                    'timeline': [{'log_id': str(version), 'reasoning_summary': f'Audit entry v{version}'}],
                })
            if method == 'POST' and path in (target + '/dispute', target + '/confirm-resolution'):
                self.posts.append((path, request.post_data_json))
                if self.next_result is None:
                    return route.fulfill(status=409, json={'error': 'Case version changed'})
                self.current, self.next_result = self.next_result, None
                return route.fulfill(json=self.current)

        self.errors.append(f'Unexpected {method} {path}')
        route.abort()

    def publish(self, page, case):
        self.current = case
        # Exercise the app's debounced online listener without reloading the open editor.
        page.evaluate("window.dispatchEvent(new Event('online'))")
        page.clock.fast_forward(1000)


def open_tracker(page, advanced):
    modes = page.get_by_role('tablist', name='Citizen portal mode').get_by_role('tab')
    mode = modes.nth(1 if advanced else 0)
    mode.click()
    expect(mode).to_have_attribute('aria-selected', 'true')
    if advanced:
        portal = page.get_by_role('region', name='Citizen Portal', exact=True)
        languages = portal.get_by_role('tablist', name='Language selector')
        languages.get_by_role('tab', name='EN', exact=True).click()
        tracker = portal.get_by_role('button', name='My Complaints · Track & Follow-Up')
        if tracker.get_attribute('aria-expanded') == 'false':
            tracker.click()
    else:
        portal = page.get_by_role('region', name='Simple citizen complaint portal')
        button(portal.get_by_role('group', name='Choose language'), 'English').click()
        button(portal, 'My complaints').click()
    return portal


def check_repairs(page, feed, ref, advanced, conflict):
    portal = open_tracker(page, advanced)
    reason = portal.get_by_role('textbox', name=re.compile('^Reopen reason for GRV-') if advanced
                                else 'What is still unresolved? (optional)')
    confirm = button(portal, 'Yes, confirm & close ticket')
    dispute = button(portal, 'Reopen & Continue Ticket')
    review = button(portal, 'I reviewed the update')
    refresh = button(portal, 'Refresh details')
    target = '/grievances/' + ref
    expected = []

    def owned(version, note, status='IN_PROGRESS', **fields):
        return repair(ref, version, note, status, citizen_session_id=feed.user_id, **fields)

    def card_for(case_id):
        return portal.locator('button[aria-expanded]').filter(has_text=case_id)

    def check_decisions():
        assert not feed.errors, feed.errors
        assert feed.posts == expected, f'{ref}: expected {expected}, got {feed.posts}'

    def select(case_id):
        card = card_for(case_id)
        if card.get_attribute('aria-expanded') != 'true':
            card.click()
        expect(portal.get_by_text(f'{case_id} · v4', exact=True)).to_be_visible()
        expect(reason).to_have_value('')

    def locked():
        expect(reason).to_have_value('')
        for control in (reason, confirm, dispute):
            expect(control).to_be_disabled()

    def acknowledge(version, note):
        expect(portal.get_by_text(f'{ref} · v{version}', exact=True)).to_be_visible()
        expect(portal.get_by_text(note, exact=True)).to_be_visible()
        expect(portal.get_by_role('alert')).to_contain_text('This repair was updated.')
        expect(review).to_be_enabled()
        locked()
        check_decisions()
        review.click()
        page.clock.fast_forward(5000)
        expect(review).to_have_count(0)
        for control in (reason, confirm, dispute):
            expect(control).to_be_enabled()
        expect(reason).to_have_value('')
        check_decisions()

    # An unrelated feed change preserves an edit. Switching between equal-version cards discards it.
    select(PROTECTED[0]['id'])
    reason.fill('Draft for the first case')
    feed.publish(page, owned(4, 'Valve replaced', resolution_notes='Superseded note'))
    expect(card_for(ref)).to_be_visible()
    expect(reason).to_have_value('Draft for the first case')
    select(ref)
    expect(portal.get_by_text('Valve replaced', exact=True)).to_be_visible()
    expect(portal).not_to_contain_text('Superseded note')
    expect(confirm).to_be_enabled()
    expect(dispute).to_be_enabled()
    reason.fill('Discard when switching')
    for private in PROTECTED:
        select(private['id'])
        expect(page.locator('body')).not_to_contain_text(re.compile('Private (workflow|resolution) note'))
    select(ref)

    reason.fill('Draft about the old valve')
    feed.publish(page, owned(7, '', resolution_notes='New seal fitted'))
    acknowledge(7, 'New seal fitted')
    expect(portal).not_to_contain_text('Valve replaced')
    portal.get_by_role('button', name='View audit timeline').click()
    if advanced:
        portal.get_by_text('Audit timeline (1)', exact=True).click()
    expect(portal.get_by_text('Audit entry v7')).to_be_visible()

    # Reject one explicit decision. The automatic feed and timeline reads still return v7.
    reason.fill('  Still leaking  ')
    payload = {'version': 7}
    if conflict == 'dispute':
        payload['reason'] = 'Still leaking'
    expected.append((target + '/' + conflict, payload))
    with page.expect_response(feed.base + '/grievances'), page.expect_response(feed.base + target + '/timeline'):
        (dispute if conflict == 'dispute' else confirm).click()
    expect(refresh).to_be_enabled()
    page.clock.fast_forward(5000)
    expect(portal.get_by_role('alert')).to_contain_text('This repair changed.')
    expect(review).to_have_count(0)
    expect(portal).not_to_contain_text('New seal fitted')
    locked()
    check_decisions()

    feed.current = owned(9, 'Pipe section replaced')
    refresh.click()
    expect(portal.get_by_text('Audit entry v9')).to_be_visible()
    acknowledge(9, 'Pipe section replaced')

    # Confirmation needs its own click, carries no draft, and leaves a separate dispute available.
    reason.fill('Unsent reason')
    closed = {'at': '2026-01-03T12:00:00Z', 'actor': 'Citizen', 'reason': 'Repair confirmed', 'lifecycle': 'closed'}
    feed.next_result = owned(10, 'Pipe section replaced', 'RESOLVED')
    feed.next_result['workflow']['events'] = [closed]
    confirm.click()
    expect(portal.get_by_text(f'{ref} · v10', exact=True)).to_be_visible()
    expect(portal.get_by_text('Ticket closed', exact=True)).to_be_visible()
    expect(confirm).to_have_count(0)
    expect(reason).to_have_value('')
    expect(dispute).to_be_enabled()
    expected.append((target + '/confirm-resolution', {'version': 9}))
    check_decisions()

    feed.next_result = owned(11, '', 'REOPENED_DISPUTE')
    feed.next_result['workflow']['events'] = [closed, {
        'at': '2026-01-03T13:00:00Z', 'actor': 'Accountability', 'reason': 'Citizen dispute', 'lifecycle': 'reopened',
    }]
    dispute.click()
    expect(portal.get_by_text('Audit entry v11')).to_be_visible()
    expect(portal.get_by_text('Ticket reopened', exact=True)).to_be_visible()
    expect(portal.get_by_text('Ticket closed', exact=True)).to_be_visible()
    expect(dispute).to_have_count(0)
    expected.append((target + '/dispute', {'version': 10, 'reason': 'Citizen reported issue remains unresolved'}))
    check_decisions()
    feed.posts.clear()


def run(page, base, password):
    feed = RepairFeed(base)
    page.route('**/*', feed.route)
    page.on('pageerror', lambda error: feed.errors.append(str(error)))
    page.set_default_timeout(6000)
    page.clock.install()
    page.goto(feed.origin + '/login?variant=a')
    page.get_by_label('Email Address').fill('citizen@example.invalid')
    page.locator('input[type=password]').fill(password)
    try:
        with page.expect_response(base + '/auth/login') as login:
            button(page.locator('form'), 'Sign In').click()
        user = login.value.json()['user']
        assert user['role'] == 'CITIZEN' and user['user_id'], 'Expected a disposable citizen login'
        feed.user_id = user['user_id']
        page.wait_for_url('**/citizen')
        for index, variant in enumerate('abcde', 1):
            page.keyboard.press(f'Alt+{index}')
            expect(page.locator('[data-variant]')).to_have_attribute('data-variant', variant)
            conflict = 'dispute' if index % 2 else 'confirm-resolution'
            for advanced in (False, True):
                ref = f'GRV-2026-90{index}{int(advanced)}'
                check_repairs(page, feed, ref, advanced, conflict)
                mode = 'Advanced' if advanced else 'Simple'
                print(f'PASS: {variant.upper()} {mode} · case switch, private notes, feed change, '
                      f'{conflict} 409, review and decisions', flush=True)
    finally:
        for stream in feed.streams:
            stream.fulfill(status=204)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf8')
    base = os.environ.get('SMOKE_BASE', '')
    if not re.fullmatch(r'http://127\.0\.0\.1:\d+/api/v1', base):
        sys.exit('Expected SMOKE_BASE=http://127.0.0.1:PORT/api/v1 on a disposable server')
    if not os.environ.get('SMOKE_CITIZEN'):
        sys.exit('Expected SMOKE_CITIZEN for the disposable citizen account')
    with sync_playwright() as p:
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        with p.chromium.launch(channel='msedge' if edge.exists() else None) as browser:
            page = browser.new_page(viewport={'width': 390, 'height': 900}, is_mobile=True,
                                    has_touch=True, reduced_motion='reduce', service_workers='block')
            run(page, base, os.environ['SMOKE_CITIZEN'])
