"""Officer Desk on the disposable production server: npm run smoke -- --desk."""
import json
import os
from pathlib import Path
import re
import sys
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from demo_images import capture_demo


def checked(response):
    assert response.ok, f'{response.url}: HTTP {response.status} {response.text()[:300]}'
    return response.json()


def check_privacy(data, private):
    text = json.dumps(data).casefold()
    assert all(value.casefold() not in text for value in private), 'Reporter details exposed'


def file_report(api, entrance, phone):
    name = f'Desk Resident {entrance}'
    email = f'desk-{uuid4()}@example.invalid'
    account = api('/auth/register', {'full_name': name, 'email': email, 'password': str(uuid4())})
    # Same public issue, distinct narratives and synthetic contact details.
    issue = 'Missed tanker delivery at Cedar Square in Nanded'
    case = api('/grievances', {
        'citizen_confirmed': True, 'language': 'en', 'category_id': 'C032',
        'taluka': 'Nanded', 'locality': 'Cedar Square', 'answers': {'impact': 'street'},
        'original_text': f'{issue}. {entrance} entrance. Contact {name}: {phone} or {email}',
        'normalized_english_query': issue, 'citizen_contact': phone,
    }, account['token'])
    assert case['status'] == 'PENDING_HUMAN_REVIEW'
    check_privacy(case['original_text'], (name, email, phone))
    return case, account['token'], (name, email, phone, account['user']['user_id'])


def member_row(card, case_id):
    # Each member's reference and match scores sit beside its own unlink button.
    return card.get_by_role('button', name=case_id, exact=True).locator('xpath=../..')


def check_group(card, incident, state, ids, private):
    assert incident['status'] == state and incident['distinct_citizen_count'] == len(ids)
    assert sorted(m['grievance_id'] for m in incident['members']) == sorted(ids)
    expect(card.get_by_text(state, exact=True)).to_be_visible()
    expect(card).to_contain_text(f'Reporters: {len(ids)}')
    toggle = card.get_by_role('button', name=f'Member Tickets ({len(ids)})')
    if toggle.get_attribute('aria-expanded') == 'false':
        toggle.click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    for member in incident['members']:
        assert member['link_state'] == state
        row = member_row(card, member['grievance_id'])
        expect(row).to_contain_text(f"{member['case_status']} · {state}")
        scores = (f"Match {member['composite_score']:.2f} · text {member['similarity_score']:.2f} · "
                  f"location {member['geo_score']:.2f} · time {member['temporal_score']:.2f}")
        expect(row.get_by_text(scores, exact=True)).to_be_visible()
    check_privacy([incident, card.inner_text()], private)


def reassign(page, base, desk, case):
    case_id, old = case['id'], case['department_id']
    new = 'D022' if old == 'D002' else 'D002'  # Water Operations / Water Supply
    work = desk.locator('#work-' + case_id)
    expect(desk.get_by_role('tab', name='Review & Act')).to_have_attribute('aria-selected', 'true')
    expect(desk.get_by_text(case['original_text'], exact=True)).to_be_visible()
    expect(work.locator('header b')).to_have_text(case['workflow']['owner'])
    desk.get_by_role('button', name='Priority Math & Manual Officer Override').click()
    assign = desk.get_by_label('Reassign department', exact=True)
    expect(assign).to_have_value(old)
    with page.expect_response(f'{base}/officer/grievances/{case_id}/assign') as response:
        assign.select_option(new)
    moved = checked(response.value)
    assert moved['id'] == case_id and moved['case_version'] == case['case_version'] + 1
    assert moved['department_id'] == moved['workflow']['manualDepartment'] == new
    assert moved['workflow']['owner'].startswith(new + ' · ')
    assert moved['status'] == 'PENDING_HUMAN_REVIEW'
    expect(assign).to_have_value(new)
    expect(work.locator('header b')).to_have_text(moved['workflow']['owner'])
    work.locator('summary').filter(has_text='Case history').click()
    expect(work.get_by_text(f'Reassignment {old} → {new}', exact=True)).to_be_visible()
    return moved


def check_references(api, admin, reports, incident_id, private, *, removed=False):
    events = ['INCIDENT_LINK_CONFIRMED']
    if removed:
        events.append('INCIDENT_LINK_REMOVED')
    notices = [m for m in api('/outbox', token=admin)['items'] if m['payload'].get('incident_id') == incident_id]
    check_privacy(notices, private)
    assert len(notices) == len(events) * len(reports)
    for before, token in reports:
        ref = before['id']
        assert [g['id'] for g in api('/grievances', token=token)['items']] == [ref]
        detail = api('/grievances/' + ref, token=token)
        assert detail['incident'] is None, 'Citizens must not receive the member list'
        current = detail['grievance']
        assert current['incident_id'] == (None if removed else incident_id)
        assert current['case_version'] == before['case_version'] + len(events)
        for field in ('id', 'original_text', 'status', 'department_id', 'submitted_at', 'due_at'):
            assert current[field] == before[field], f'{ref}: incident review changed {field}'
        mine = [m for m in notices if m['grievance_id'] == ref]
        check_privacy([detail, mine], [other['id'] for other, _ in reports if other['id'] != ref])
        assert sorted(m['payload']['event'] for m in mine) == events
        history = [e['reason'] for e in current['workflow']['events'] if e['actor'] == 'Incident review']
        assert sorted(history) == sorted(m['payload']['message'] for m in mine)
        for message in mine:
            assert message['recipient'] == f'Reporter of {ref}' and message['payload']['grievance_id'] == ref
            assert message['channel'] == 'CITIZEN_NOTICE' and message['delivery_status'] == 'RECORDED'


def check_alerts(page, base, desk, api, admin, case):
    # Keep grievance updates and SSE real. No provider credentials or live deliveries in this trial.
    targets = {'telegram': 'chat:123***789', 'email': 'op***@example.com'}
    status = {
        'any_live_configured': True, 'manual_alerts_enabled': True,
        'channels': [{'channel': key, 'configured': True, 'target_masked': value}
                     for key, value in targets.items()],
    }
    sends = []
    share = 'https://smith.langchain.com/public/desk-trial/r'

    def capture(route):
        body = route.request.post_data_json
        sends.append(body)
        receipts = []
        for channel in body['channels']:
            ok = channel == 'telegram' or len(sends) > 1
            receipts.append({'channel': channel, 'target_masked': targets[channel], 'ok': ok,
                             'http_status': 200 if ok else 503, 'error': None if ok else 'Retry email'})
        route.fulfill(json={'notifications': status, 'receipts': receipts,
                            'outbox_message_id': f'MSG-{len(sends)}', 'public_trail_url': share})

    page.route(base + '/officer/notifications/status', lambda r: r.fulfill(json={'notifications': status}))
    page.route(base + '/officer/notifications/manual-alert', capture)
    page.set_viewport_size({'width': 390, 'height': 844})
    ref = case['id']
    row = desk.get_by_role('article').filter(has=page.get_by_text(ref, exact=True))
    row.get_by_role('button', name='Send Alert').click()
    modal = page.get_by_role('dialog', name='Send case alert')
    expect(modal).to_contain_text(ref)
    for channel, target in targets.items():
        expect(modal.get_by_role('checkbox', name=channel.title())).to_be_checked()
        expect(modal).to_contain_text(target)
    assert modal.evaluate('(el) => el.scrollWidth <= el.clientWidth && el.offsetWidth <= innerWidth')
    modal.get_by_role('button', name='Field inspection').click()
    message = modal.get_by_role('textbox', name='Message', exact=True)
    expect(message).to_have_value(re.compile('arrange a site inspection'))
    draft = 'Please verify delivery at both entrances.'
    message.fill(draft)
    send = modal.get_by_role('button', name='Send 2 alerts', exact=True)
    expect(send).to_be_enabled()
    capture_demo(page, '12_Alert_review_simulated')
    updated = api(f'/officer/grievances/{ref}/status', {
        'version': case['case_version'], 'status': 'IN_PROGRESS',
    }, admin)
    expect(modal.get_by_role('alert')).to_contain_text(f"Case updated to v{updated['case_version']}")
    expect(send).to_be_disabled()
    expect(message).to_have_value(draft)
    modal.get_by_role('button', name='Keep my draft').click()
    send.click()
    expect(modal).to_contain_text('Telegram · Accepted by provider')
    expect(modal).to_contain_text('Email · Not sent')
    expect(modal.get_by_role('link', name='Open verified public trail')).to_have_attribute('href', share)
    capture_demo(page, '13_Alert_receipts_simulated')
    modal.get_by_role('button', name='Review failed channels').click()
    expect(modal.get_by_role('checkbox', name='Telegram')).not_to_be_checked()
    expect(modal.get_by_role('checkbox', name='Email')).to_be_checked()
    expect(message).to_have_value(draft)
    assert len(sends) == 1, 'Reviewing a failed channel must never trigger a send'
    modal.get_by_role('button', name='Send Email alert').click()
    expect(modal).to_contain_text('Email · Accepted by provider')
    expect(modal.get_by_role('button', name='Review failed channels')).to_have_count(0)
    capture_demo(page, '14_Email_retry_simulated')
    assert [s['channels'] for s in sends] == [['telegram', 'email'], ['email']]
    for sent in sends:
        assert sent['grievance_id'] == ref and sent['case_version'] == updated['case_version']
        assert sent['message'] == draft and sent['subject'].startswith(f'Field inspection · {ref}')
        assert set(sent) == {'channels', 'subject', 'message', 'case_version', 'grievance_id'}
    modal.get_by_role('button', name='Done').click()
    expect(modal).to_have_count(0)
    print('PASS: mobile queue alert, masked targets, review after live update, partial receipts and email-only retry')


def check_actions(page, base, desk, api, admin, ids):
    first, second = [api('/grievances/' + ref, token=admin)['grievance'] for ref in ids]
    row = desk.get_by_role('article').filter(has=page.get_by_text(first['id'], exact=True))
    approve = row.get_by_role('button', name='Approve', exact=True)
    expect(approve).to_be_enabled()
    api('/admin/autonomy-mode', {'mode': 'READ_ONLY'}, admin)
    expect(approve).to_be_disabled()
    expect(row.get_by_role('button', name='Send Alert')).to_be_disabled()
    row.get_by_role('button').filter(has=page.get_by_text(first['id'], exact=True)).click()
    expect(desk.get_by_role('button', name='Approve & Dispatch Work Order')).to_be_disabled()
    expect(desk.get_by_role('button', name='Handle manually')).to_be_disabled()
    expect(desk.get_by_role('button', name='Request citizen confirmation')).to_have_count(0)
    desk.get_by_role('tab', name='All Cases').click()
    api('/admin/autonomy-mode', {'mode': 'GUARDED'}, admin)
    expect(approve).to_be_enabled()
    with page.expect_response(f"{base}/approvals/{first['workflow']['approvalId']}/approve") as response:
        approve.click()
    dispatched = checked(response.value)['grievance']
    assert dispatched['status'] == 'WORK_ORDER_DISPATCHED' and dispatched['id'] == first['id']
    track = desk.get_by_role('region', name=f"Grievance journey timeline for {first['id']}")
    expect(track.locator('[aria-current=step]')).to_have_attribute('data-step', 'field')
    expect(desk.get_by_role('button', name='Start field work')).to_be_enabled()
    desk.get_by_role('tab', name='All Cases').click()
    expect(approve).to_have_count(0)
    other = desk.get_by_role('button').filter(has=page.get_by_text(second['id'], exact=True))
    other.click()
    desk.get_by_role('button', name='Handle manually').click()
    desk.get_by_label('Approval rejection reason').fill('Local crew will verify the delivery in person.')
    with page.expect_response(f"{base}/approvals/{second['workflow']['approvalId']}/reject") as response:
        desk.get_by_role('button', name='Reject dispatch & take responsibility').click()
    manual = checked(response.value)['grievance']
    assert manual['status'] == 'IN_PROGRESS' and manual['id'] == second['id']
    expect(desk).to_contain_text('Manual field work · dispatch declined')
    track = desk.get_by_role('region', name=f"Grievance journey timeline for {second['id']}")
    expect(track.locator('[aria-current=step]')).to_have_attribute('data-step', 'verification')
    orders = [m['grievance_id'] for m in api('/outbox', token=admin)['items']
              if m['grievance_id'] in ids and '-WORK-ORDER' in m['idempotency_key']]
    assert orders == [first['id']]
    print('PASS: read-only controls, one-click queue approval and manual responsibility with no second order')
    desk.get_by_role('tab', name='All Cases').click()
    check_alerts(page, base, desk, api, admin, dispatched)


def run(page, base):
    origin = base.removesuffix('/api/v1')
    page.set_default_timeout(6000)
    page.route(lambda url: not url.startswith(origin + '/'), lambda route: route.abort())
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def api(path, body=None, token=None):
        return checked(page.request.fetch(
            base + path, method='GET' if body is None else 'POST', data=body, max_redirects=0,
            headers={'Authorization': f'Bearer {token}'} if token else {},
        ))

    admin = api('/auth/login', {'email': 'qa@example.invalid', 'password': os.environ['SMOKE_ADMIN']})['token']
    first, first_token, contact_a = file_report(api, 'North', '0005550101')
    second, second_token, contact_b = file_report(api, 'South', '0005550102')
    private = ('citizen_session_id', *contact_a, *contact_b)
    ids = [first['id'], second['id']]
    incident_id = second['incident_id']
    assert ids[0] != ids[1] and incident_id and not first['incident_id']
    # The proposal increments the first report's version. Read it again before editing.
    first = api('/grievances/' + first['id'], token=admin)['grievance']
    assert first['incident_id'] == incident_id

    page.goto(origin + '/login')
    form = page.locator('form')
    form.get_by_label('Email Address').fill('supervisor@example.invalid')
    form.get_by_label('Password', exact=True).fill(os.environ['SMOKE_SUPERVISOR'])
    with page.expect_response(base + '/incidents') as feed:
        form.get_by_role('button', name='Sign In').click()
    page.wait_for_url(origin + '/officer')
    proposal = next(i for i in checked(feed.value)['items'] if i['incident_id'] == incident_id)
    desk = page.get_by_role('region', name='Officer Command Center')
    grouped = desk.get_by_role('tab', name='Grouped Issues')
    grouped.click()
    card = desk.locator('.tactile-card').filter(has=page.get_by_text(incident_id, exact=True))
    check_group(card, proposal, 'AI_PROPOSED', ids, private)
    capture_demo(page, '11_Grouped_issues', card)
    card.get_by_role('button', name=first['id'], exact=True).click()
    moved = reassign(page, base, desk, first)
    check_privacy(desk.inner_text(), private)
    detail = api('/grievances/' + moved['id'], token=admin)
    pending = [a for a in detail['approvals'] if a['status'] == 'PENDING']
    assert len(pending) == 1 and pending[0]['case_version'] == moved['case_version']
    assert pending[0]['action_payload']['department_id'] == moved['department_id']
    print(f"PASS: {moved['id']} reassigned with updated owner, case history and pending approval")

    def review(action, control, previous):
        with page.expect_response(f'{base}/officer/incidents/{incident_id}/{action}') as response:
            control.click()
        updated = checked(response.value)
        assert updated['incident_id'] == incident_id and updated['case_version'] == previous['case_version'] + 1
        return updated

    grouped.click()
    reports = [(moved, first_token), (second, second_token)]
    confirmed = review('confirm', card.get_by_role('button', name='Confirm Cluster', exact=True), proposal)
    check_group(card, confirmed, 'CONFIRMED', ids, private)
    expect(card.get_by_role('button', name='Cluster Confirmed')).to_be_disabled()
    check_references(api, admin, reports, incident_id, private)

    # Removing the second member dissolves a pair. The first remains in the rejected group history.
    unlink = member_row(card, second['id']).get_by_role('button', name='Unlink Ticket')
    dissolved = review('unlink', unlink, confirmed)
    check_group(card, dissolved, 'REJECTED', [first['id']], private)
    expect(card.get_by_role('button', name=second['id'], exact=True)).to_have_count(0)
    expect(card.get_by_role('button', name='Group dissolved')).to_be_disabled()
    expect(card.get_by_role('button', name='Unlink Ticket')).to_have_count(0)
    check_references(api, admin, reports, incident_id, private, removed=True)
    desk.get_by_role('tab', name='All Cases').click()
    for case, _ in reports:
        row = desk.get_by_role('button').filter(has=page.get_by_text(case['id'], exact=True))
        expect(row).to_contain_text(f"{case['department_name']} ({case['status']})")
        expect(row).not_to_contain_text(incident_id)
    print(f'PASS: {incident_id} proposed, inspected, confirmed and unlinked with separate references and private notices')
    check_actions(page, base, desk, api, admin, ids)
    assert not errors, errors


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf8')
    base = os.environ.get('SMOKE_BASE', '')
    if not re.fullmatch(r'http://127\.0\.0\.1:\d+/api/v1', base):
        sys.exit('Expected SMOKE_BASE=http://127.0.0.1:PORT/api/v1 on a disposable server')
    with sync_playwright() as p:
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        with p.chromium.launch(channel='msedge' if edge.exists() else None) as browser:
            page = browser.new_page(viewport={'width': 1366, 'height': 900}, reduced_motion='reduce', service_workers='block',
                                    device_scale_factor=2 if os.environ.get('SMOKE_SCREENSHOTS') else 1)
            run(page, base)
