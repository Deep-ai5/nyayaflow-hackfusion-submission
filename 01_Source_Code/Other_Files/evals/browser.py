"""Optional production UI check: npm run smoke -- --browser (Playwright Python)."""
import os
from pathlib import Path
import sys
from time import sleep
from uuid import uuid4
sys.stdout.reconfigure(encoding='utf8')
from playwright.sync_api import sync_playwright, expect
from demo_images import capture_demo

base = os.environ['SMOKE_BASE']
assert base.startswith('http://127.0.0.1:')
origin = base.removesuffix('/api/v1')
root = Path('Database/fixtures/policy')
errors = []
refresh_failures = []


def record_refresh(response):
    if response.request.method == 'GET' and response.status >= 400 and response.url.startswith(base + '/'):
        refresh_failures.append(f"{response.status} {response.url.removeprefix(base)}")


def new_page(width=1366):
    page = browser.new_page(viewport={'width': width, 'height': 900}, reduced_motion='reduce', service_workers='block',
                            device_scale_factor=2 if os.environ.get('SMOKE_SCREENSHOTS') else 1)
    page.set_default_timeout(9000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('response', record_refresh)
    page.route(lambda url: not url.startswith(origin + '/'), lambda route: route.abort())
    return page


def sign_in(role, email, width=1366):
    page = new_page(width)
    page.goto(origin + '/login')
    page.get_by_label('Email Address').fill(email + '@example.invalid')
    page.locator('input[type=password]').fill(os.environ['SMOKE_' + role])
    page.locator('form').get_by_role('button', name='Sign In').click()
    page.wait_for_url('**/' + {'ADMIN':'dev','SUPERVISOR':'officer','CITIZEN':'citizen'}[role])
    return page


def button(page, name):
    return page.get_by_role('button', name=name, exact=True).first


def saved(page, path, control):
    with page.expect_response(base + path) as pending:
        control.click()
    response = pending.value
    assert response.ok, f'{path}: HTTP {response.status} {response.text()[:300]}'
    result = response.json()
    return result.get('grievance', result)


def journey(case, step, *pages):
    # Follow the same case without reloading any of the three browser contexts.
    stage = next(s for s in case['expected_pipeline'] if s['stage_key'] == 'decision')
    assert stage['outputs_preview']['workflow_step'] == step, stage
    assert stage['outputs_preview']['case_version'] == case['case_version']
    for page in pages:
        if '/traces/' in page.url:
            public = page.get_by_role('region', name='Public case details')
            expect(public.get_by_role('heading', name=case['id'])).to_be_visible()
            expect(public.get_by_role('status')).to_have_attribute('data-version', str(case['case_version']), timeout=16000)
            expect(public.get_by_role('status')).to_have_attribute('data-step', step)
            continue
        track = page.get_by_role('region', name=f"Grievance journey timeline for {case['id']}").first
        expect(track, f'{page.url} must show the committed case').to_contain_text(f"{case['status']} · v{case['case_version']}", timeout=12000)
        expect(track.locator('[aria-current=step]')).to_have_attribute('data-step', step)
    print(f"PASS: {case['id']} v{case['case_version']} · {step} in {len(pages)} live views", flush=True)


def check_recurrence(desk):
    def api(path, body=None, token=None):
        response = desk.request.fetch(
            base + path, method='GET' if body is None else 'POST', data=body,
            headers={'Authorization': f'Bearer {token}'} if token else {},
        )
        assert response.ok, f'{path}: HTTP {response.status} {response.text()}'
        # The UI, REST setup and subsequent integration smoke share one IP quota.
        if path == '/auth/register' and int(response.headers['ratelimit-remaining']) < 60:
            seconds = int(response.headers['ratelimit-reset'])
            print(f'Waiting {seconds}s for the production API rate limit to reset', flush=True)
            sleep(seconds)
        return response.json()

    # Keep the original citizen's report count unchanged for the integration smoke.
    citizen = api('/auth/register', {
        'email': 'recurrence@example.invalid', 'full_name': 'Test Resident', 'password': str(uuid4()),
    })['token']
    officer = api('/auth/login', {
        'email': 'supervisor@example.invalid', 'password': os.environ['SMOKE_SUPERVISOR'],
    })['token']
    report = {
        'citizen_confirmed': True, 'language': 'en', 'category_id': 'C004',
        'original_text': 'Irregular water supply near the library in Nanded',
        'normalized_english_query': 'Irregular water supply', 'taluka': 'Nanded',
        'locality': 'Library Road', 'landmark': 'Library', 'answers': {'impact': 'street'},
    }
    repaired = []
    for _ in range(2):
        case = api('/grievances', report, citizen)
        path = '/grievances/' + case['id']
        if case['workflow'].get('approvalId'):
            case = api(f"/approvals/{case['workflow']['approvalId']}/approve", {}, officer)['grievance']
        completion = api(path + '/workflow/completion', {
            'version': case['case_version'], 'note': 'Repaired the valve and verified water flow.',
        }, officer)
        closed = completion
        assert closed['status'] == 'RESOLVED' and closed['workflow']['repairedAt']
        repaired.append(closed['id'])

    place = 'nanded / library road / c004'
    history = next(x for x in api('/officer/recurrence', token=officer) if x['place'] == place)
    assert not history['recurring'] and [e['id'] for e in history['episodes']] == repaired
    third = api('/grievances', report, citizen)['id']
    assert len(set([*repaired, third])) == 3

    desk.get_by_text('Grouped Issues', exact=True).first.click()
    group = desk.get_by_text(f'{place} · 3 reports · 3 incidents', exact=True).locator('..')
    for case_id in repaired:
        expect(group.locator('p').filter(has_text=case_id)).to_contain_text('repaired')
    expect(group.locator('p').filter(has_text=third)).to_be_visible()
    approve = button(group, 'Approve inspection')
    approve.click()
    expect(group).to_contain_text('Accepted')
    expect(approve).to_have_count(0)
    latest = api('/grievances/' + third, token=officer)['grievance']
    assert latest['workflow']['inspection'] == 'Accepted'
    print('PASS: two confirmed repairs, recurrence on third report and officer inspection approval')
    desk.set_viewport_size({'width': 390, 'height': 844})
    desk.get_by_role('tab', name='Extensions', exact=True).click()
    desk.get_by_role('tab', name='Linked Tasks', exact=True).click()
    choose = desk.get_by_label('Select grievance in Extensions Workbench')
    choose.select_option(third)
    work = desk.locator('#work-' + third)
    work.get_by_label('Task title').fill('Check valve')
    choose.select_option(repaired[0])
    expect(desk.locator('#work-' + repaired[0])).to_be_visible()
    choose.select_option(third)
    expect(work.get_by_label('Task title')).to_have_value('')
    work.get_by_label('Task title').fill('Check valve')
    saved(desk, f'/grievances/{third}/workflow/add', button(work, 'Add task'))
    work.get_by_text('Transfer T1', exact=True).click()
    work.get_by_label('New department for T1').select_option(index=1)
    work.get_by_label('Reason for transferring T1').fill('Check pipe first')
    saved(desk, f'/grievances/{third}/workflow/transfer', button(work, 'Confirm transfer'))
    expect(work).to_contain_text('Check pipe first')
    desk.get_by_role('tab', name='Evidence Check').click()
    expect(work.get_by_label('Before photo', exact=True)).to_be_visible()
    desk.get_by_role('tab', name='Escalation & Clock').click()
    expect(button(desk, 'Set clock')).to_have_count(0)
    desk.get_by_label('Reason for escalation').fill('Second repair failed')
    result = saved(desk, f'/officer/grievances/{third}/escalate', button(desk, 'Escalate one level'))
    assert result['workflow']['level'] == 'Supervisor'
    expect(desk.get_by_text('Responsibility · Supervisor', exact=True)).to_be_visible()
    assert desk.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Mobile extensions overflow'
    button(desk, 'Review & Act').click()
    expect(work).to_contain_text('Check pipe first')
    with desk.expect_response(base + '/intelligence/duplicates') as duplicates:
        button(desk, 'Check for duplicates').click()
    assert duplicates.value.ok
    print('PASS: mobile case switching, transfer, evidence, escalation, clock permissions and duplicate lookup')


def run():
    admin = sign_in('ADMIN', 'qa')
    admin.get_by_role('link', name='Officer Desk').first.click()
    admin.get_by_role('tab', name='Extensions', exact=True).click()
    admin.get_by_text('Activation history', exact=True).click()
    expect(admin.get_by_text('1 cases updated', exact=False)).to_be_visible()
    admin.get_by_text('Check invalid CSV examples', exact=True).click()
    button(admin, 'Unsafe closure').click()
    admin.get_by_text('row 18:', exact=False).first.wait_for()
    admin.get_by_text('Rules & SLA', exact=True).first.click()
    for version in (3, 4):
        files = sorted((root / f'V{version}').glob('*.csv'))
        if version == 3:
            invalid = [{'name': f.name, 'mimeType': 'text/csv', 'buffer': ((root / 'invalid_V3/unsafe_closure.csv') if f.name.startswith('grievance') else f).read_bytes()} for f in files]
            admin.get_by_label('Policy files').set_input_files(invalid)
            button(admin, 'Preview changes').click()
            admin.get_by_text('row 18:', exact=False).first.wait_for()
        if version == 4:
            admin.get_by_role('tab', name='Extensions', exact=True).click()
            button(admin, 'Preview V4').click()
        else:
            admin.get_by_label('Policy files').set_input_files(files)
            button(admin, 'Preview changes').click()
        button(admin, f'Activate V{version}').click()
        admin.get_by_text(f'V{version} active', exact=True).first.wait_for()
    print('PASS: policy history, rejected unsafe V3, activated uploaded V3 and bundled V4')
    # Close idle desks so they don't refresh every feed on each case change.
    admin.close()
    citizen = sign_in('CITIZEN', 'citizen', 390)
    tracker = citizen.get_by_role('button', name='My Complaints')
    # The new portal offers Simple and Advanced with localized tab labels.
    advanced = citizen.get_by_role('tablist', name='Citizen portal mode').get_by_role('tab').nth(1)
    advanced.or_(tracker).first.wait_for()
    if advanced.is_visible():
        advanced.click()
        expect(advanced).to_have_attribute('aria-selected', 'true')
        citizen.get_by_role('tab', name='EN', exact=True).click()
    if tracker.get_attribute('aria-expanded') == 'false':
        tracker.click()
    panel = citizen.locator('[id^=work-GRV]').first
    panel.wait_for()
    panel.locator('input[type=number]').first.wait_for()
    assert citizen.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Mobile page overflow'
    for item in panel.locator('input').all():
        item.fill('3' if item.get_attribute('type') == 'number' else 'Station entrance')
    for item in panel.locator('select').all():
        item.select_option(index=1)
    case = saved(citizen, '/grievances/*/workflow/answers', button(citizen, 'Send details'))
    expect(button(citizen, 'Send details')).to_have_count(0)
    path = '/grievances/' + case['id']
    guest = new_page(390)
    guest.goto(origin + '/traces/' + case['trace_id'])
    supervisor = sign_in('SUPERVISOR', 'supervisor')
    supervisor.get_by_text('Review & Act', exact=True).first.click()
    journey(case, 'assignment', supervisor, citizen, guest)
    work = supervisor.locator('#work-' + case['id'])
    before = work.get_by_label('Before photo', exact=True)
    after = work.get_by_label('After photo', exact=True)
    photo = Path('Database/fixtures/repeated-photo.png')
    before.set_input_files(photo)
    approved = saved(supervisor, '/approvals/*/approve', button(supervisor, 'Approve & Dispatch Work Order'))
    assert approved['status'] == 'WORK_ORDER_DISPATCHED'
    journey(approved, 'field', supervisor, citizen, guest)
    expect(button(supervisor, 'Approve & Dispatch Work Order')).to_have_count(0)
    work.get_by_text('Linked tasks', exact=False).first.click()
    button(supervisor, 'Plan pipe, light & road work').click()
    supervisor.get_by_text('T3 · Restore road · Blocked', exact=True).wait_for()
    for n in (1, 2, 3):
        control=button(supervisor, f'Complete T{n}')
        finished = saved(supervisor, path + '/workflow/done', control)
        expect(control).to_have_count(0)
    journey(finished, 'evidence', supervisor, citizen, guest)
    assert before.evaluate('(input) => input.files[0]?.name') == photo.name, 'Live update discarded the field draft'
    # A deliberately repeated test image must require a different reviewer.
    after.set_input_files(photo)
    evidence = saved(supervisor, path + '/workflow/evidence', button(work, 'Compare & save photos'))
    journey(evidence, 'review', supervisor, citizen, guest)
    expect(work).to_contain_text('Identical before and after images')
    expect(work).to_contain_text('You submitted these photos')
    expect(button(work, 'Accept after review')).to_have_count(0)
    expect(button(work, 'Close case & notify citizen')).to_be_disabled()
    capture_demo(supervisor, '15_Evidence_review', work.get_by_text('Identical before and after images', exact=False).first)
    admin = sign_in('ADMIN', 'qa')
    admin.get_by_role('link', name='Officer Desk').first.click()
    admin.get_by_text('Review & Act', exact=True).first.click()
    admin.get_by_label('Supervisor’s assessment').fill('Test fixture: independent site inspection recorded')
    note = work.get_by_label('Completion note')
    note.fill('Inspected repaired surface')
    reviewed = saved(admin, path + '/workflow/review', button(admin, 'Accept after review'))
    journey(reviewed, 'verification', admin, supervisor, citizen, guest)
    expect(work.get_by_text('Independent review complete')).to_be_visible()
    expect(note).to_have_value('Inspected repaired surface')
    work.get_by_label('Photo for the citizen (optional)').set_input_files(photo)
    expect(work.get_by_alt_text('Citizen photo preview')).to_be_visible()
    completed = saved(supervisor, path + '/workflow/completion', button(work, 'Close case & notify citizen'))
    assert completed['status'] == 'RESOLVED' and completed['workflow']['proof']['mimeType'] == 'image/jpeg'
    journey(completed, 'resolved', citizen, guest)
    expect(guest.get_by_text('Ticket closed', exact=True)).to_be_visible()
    supervisor.close()
    preview = citizen.locator('figure img[src^="data:image/jpeg;base64,"]').first
    expect(preview).to_be_visible()
    capture_demo(citizen, '16_Citizen_proof', preview)
    assert 'Inspected repaired surface' not in guest.locator('body').inner_text()
    expect(guest.locator('img[src^="data:image/jpeg;base64,"]')).to_have_count(0)
    disputed = saved(citizen, path + '/dispute', button(citizen, 'Reopen & Continue Ticket'))
    assert disputed['status'] == 'REOPENED_DISPUTE' and not disputed['workflow'].get('proof')
    journey(disputed, 'field', citizen, admin, guest)
    expect(guest.get_by_text('Ticket reopened', exact=True)).to_be_visible()
    capture_demo(guest, '17_Reopened_ticket', guest.get_by_text('Ticket reopened', exact=True))
    expect(preview).to_have_count(0)
    expect(panel.locator('header b')).to_contain_text('· Supervisor')
    for page in (citizen, guest):
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'Mobile overflow: {page.url}'
    print('PASS: mobile answers, linked tasks, approval, independent review, citizen proof, closure and reopening')
    citizen.close()
    guest.close()
    check_recurrence(admin)
    assert not errors, errors
    assert not refresh_failures, refresh_failures


with sync_playwright() as p:
    edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    browser = p.chromium.launch(channel='msedge' if edge.exists() else None)
    try:
        run()
    except Exception:
        print('Failed reads:', refresh_failures[-24:])
        for ctx in browser.contexts:
            for page in ctx.pages:
                print(page.url, [s[-700:] for s in page.locator('[id^=work-GRV]').all_inner_texts()], page.locator('body').inner_text()[:210])
        raise
    finally:
        browser.close()
