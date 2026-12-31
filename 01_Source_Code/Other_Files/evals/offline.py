"""Real SQLite filing after a network drop, public trace and admin proof suite."""
import json
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

base = os.environ['SMOKE_BASE']
assert base.startswith('http://127.0.0.1:') and base.endswith('/api/v1')
origin = base.removesuffix('/api/v1')
errors = []


def start(browser, role=None):
    page = browser.new_page(viewport={'width': 390 if role == 'citizen' else 1366, 'height': 900},
                            reduced_motion='reduce', service_workers='block')
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    if role:
        page.goto(origin + '/login')
        page.get_by_label('Email Address').fill(('qa' if role == 'admin' else role) + '@example.invalid')
        page.locator('input[type=password]').fill(os.environ['SMOKE_' + role.upper()])
        page.locator('form').get_by_role('button', name='Sign In').click()
        page.wait_for_url('**/' + ('dev' if role == 'admin' else 'citizen'))
    return page


def run(browser):
    citizen = start(browser, 'citizen')
    portal = citizen.get_by_role('region', name='Simple citizen complaint portal')
    portal.get_by_role('group', name='Choose language').get_by_role('button', name='English').click()
    portal.get_by_role('button', name='Type instead').click()
    complaint = 'Streetlight is broken near Sample Lane in Nanded'
    portal.locator('#nf-complaint').fill(complaint)
    portal.get_by_role('button', name='Next: Check').click()
    send = portal.get_by_role('button', name='Yes, send complaint')
    expect(send).to_be_enabled()
    posts = []
    citizen.on('request', lambda req: posts.append(req) if req.method == 'POST' and req.url == base + '/grievances' else None)
    citizen.context.set_offline(True)
    citizen.wait_for_function('!navigator.onLine')
    send.click()
    retry = portal.get_by_role('button', name='Send now', exact=True)
    expect(retry).to_be_enabled()
    assert not posts
    with citizen.expect_response(lambda r: r.url == base + '/grievances' and r.request.method == 'POST') as filing:
        citizen.context.set_offline(False)
    assert filing.value.status == 201, filing.value.status
    created = filing.value.json()
    expect(portal.get_by_text(created['id'], exact=False).first).to_be_visible()
    expect(retry).to_have_count(0)
    assert len(posts) == 1
    # Replay a lost acknowledgement against the same account and inspect server state.
    headers = posts[0].all_headers()
    auth = {'Authorization': headers['authorization']}
    replay = citizen.request.post(base + '/grievances', data=posts[0].post_data_json,
                                  headers={**auth, 'X-Idempotency-Key': headers['x-idempotency-key']})
    assert replay.status == 200 and replay.json()['id'] == created['id']
    feed = citizen.request.get(base + '/grievances', headers=auth).json()
    assert feed['total'] == 2 and sum(g['id'] == created['id'] for g in feed['items']) == 1
    print('PASS: offline save, automatic reconnect, one POST, lost acknowledgement replay, one reference')
    citizen.close()

    public = start(browser)
    with public.expect_response(base + '/traces/' + created['trace_id']) as loaded:
        public.goto(origin + '/traces/' + created['trace_id'])
    trace = loaded.value.json()
    expect(public.get_by_role('heading', name=created['id'])).to_be_visible()
    expect(public.get_by_role('button', name='Inspect Raw Sanitized JSON')).to_have_count(0)
    expect(public.locator('body')).not_to_contain_text('Sample Lane')
    assert trace['trace_id'] == created['trace_id'] and len(trace['expected_pipeline']) == 5
    assert trace['decision_evidence_record']['retrieval_engine'] == 'tfidf-fallback'
    assert 'Sample Lane' not in json.dumps(trace)
    expect(public.get_by_role('button', name='Sync provider links')).to_have_count(0)
    links = public.get_by_role('region', name='Public proof and live trace links')
    # This isolated case can be viewed here but has no public host or verified export.
    expect(links).to_contain_text('Public page unavailable')
    expect(links.get_by_role('link')).to_have_count(0)
    expect(public.get_by_role('button', name='Copy public link')).to_have_count(0)
    proof = public.get_by_role('region', name='AI decision proof')
    tabs = proof.get_by_role('tab')
    expect(tabs).to_have_count(5)
    tabs.first.click()
    tabs.first.press('ArrowRight')
    expect(tabs.nth(1)).to_have_attribute('aria-selected', 'true')
    for index in range(5):
        tabs.nth(index).click()
        panel = proof.get_by_role('tabpanel')
        expect(panel).to_contain_text(trace['expected_pipeline'][index]['handoff_rationale'])
        panel.get_by_role('button', name='Inspect Stage Input / Output JSON').click()
        expect(panel.locator('pre')).to_have_count(2)
    public.locator('summary', has_text='Agent hand-offs').click()
    public.locator('summary', has_text='IntakeAgent').click()
    expect(public.get_by_text('get_category_rules()', exact=True)).to_be_visible()
    public.locator('summary', has_text='Audit ledger').click()
    expect(public.get_by_text(trace['audit_records'][0]['log_id'], exact=False).first).to_be_visible()
    public.set_viewport_size({'width': 360, 'height': 800})
    expect(tabs.last).to_be_visible()
    assert public.locator('section[aria-label="Public case details"] .tactile-panel').evaluate('e => e.scrollWidth <= e.clientWidth')
    public.get_by_role('button', name='All traces').click()
    public.get_by_role('searchbox').fill(created['trace_id'])
    expect(public.get_by_role('heading', name='Public traces (1)')).to_be_visible()
    public.get_by_role('button', name=created['id']).click()
    expect(public.get_by_role('heading', name=created['id'])).to_be_visible()
    public.close()
    print('PASS: anonymous desktop and mobile trace, search, five stages, tool calls, audit ledger and withheld street')

    admin = start(browser, 'admin')
    admin.get_by_role('link', name='Safety Proof').first.click()
    with admin.expect_response('**/safety-proof/run-all') as batch:
        admin.get_by_role('button', name='Run all 10 checks').first.click()
    result = batch.value.json()
    assert result['total'] == result['passed'] == 10 and result['isolated_sandbox']
    demo = result['routine_resolution']
    assert demo['simulation'] and demo['policy_version'] == 2 and demo['auto_finalized'], demo['issues']
    assert demo['citizen_notified'] and demo['field_completed'] and not demo['ai_auto_closed']
    assert demo['citizen_confirmed'] is False and demo['status'] == 'RESOLVED'
    expect(admin.get_by_text('Closed after field verification', exact=False).first).to_be_visible()
    assert not errors, errors
    print('PASS: 10 isolated checks and separate routine simulation with verified field closure and notification')


with sync_playwright() as p:
    edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    browser = p.chromium.launch(channel='msedge' if edge.exists() else None)
    try:
        run(browser)
    finally:
        browser.close()
