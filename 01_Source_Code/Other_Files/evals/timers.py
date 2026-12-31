"""Disposable V2 server only: npm run smoke -- --timers"""
import os
from pathlib import Path
import re
import sys
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

base, email, password = os.environ['SMOKE_BASE'], 'qa@example.invalid', os.environ['SMOKE_ADMIN']
if not re.fullmatch(r'http://127\.0\.0\.1:\d+/api/v1', base):
    sys.exit('Expected http://127.0.0.1:PORT/api/v1 on a disposable server')


def check_timers(request):
    def api(path, body=None, token=None):
        response = request.fetch(
            base + path, method='GET' if body is None else 'POST', data=body,
            headers={'Authorization': f'Bearer {token}'} if token else {},
        )
        assert response.ok, f'{path}: HTTP {response.status} {response.text()}'
        return response.json()

    admin = api('/auth/login', {'email': email, 'password': password})['token']
    citizen = api('/auth/register', {
        'email': f'timers-{uuid4()}@example.invalid', 'full_name': 'Timer Resident', 'password': str(uuid4()),
    })['token']
    case = api('/grievances', {
        'citizen_confirmed': True, 'language': 'en', 'category_id': 'C004',
        'original_text': 'Irregular water supply on Market Road in Nanded',
        'normalized_english_query': 'Irregular water supply', 'taluka': 'Nanded', 'locality': 'Market Road',
    }, citizen)
    assert case['workflow']['version'] == 2 and case['workflow']['missing'] == ['impact']

    # Absolute clock offsets. V2 Nanded C004: four days, then 24h and 12h.
    levels = ['Duty', 'Supervisor', 'Senior', 'Human intervention']
    for hour in (23, 24, 47, 48, 71, 72, 95, 96, 119, 120, 131, 132, 132):
        api('/admin/demo/clock', {'advance_hours': hour}, admin)
        current = api('/grievances/' + case['id'], token=citizen)['grievance']
        w = current['workflow']
        reasons = [event['reason'] for event in w['events']]
        missed = sum(hour >= deadline for deadline in (96, 120, 132))
        assert current['status'] != 'RESOLVED' and w['missing'] == ['impact'], (hour, w)
        assert w['reminders'] == reasons.count('Reminder posted · awaiting reply') == min(hour // 24, 2), (hour, w)
        assert bool(w.get('attention')) == (hour >= 72), (hour, w)
        assert reasons.count('Human attention requested') == int(hour >= 72), (hour, w)
        assert w['level'] == levels[missed] and sum(r.startswith('Missed ') for r in reasons) == missed, (hour, w)
    return case['id']


def check_desk(page, case_id):
    page.set_default_timeout(6000)
    page.goto(base.removesuffix('/api/v1') + '/login')
    page.get_by_label('Email Address').fill(email)
    page.locator('input[type=password]').fill(password)
    page.locator('form').get_by_role('button', name='Sign In').click()
    page.get_by_role('link', name='Officer Desk').first.click()
    page.get_by_text('All Cases', exact=True).first.click()
    page.get_by_role('button').filter(has_text=case_id).first.click()
    panel = page.locator(f'#work-{case_id}')
    expect(panel.get_by_text('Waiting for: impact · 2 reminders', exact=True)).to_be_visible()
    expect(panel.locator('header b')).to_contain_text('Human intervention')
    expect(panel.locator('header strong')).to_contain_text('Human attention')
    page.get_by_role('tab', name='Extensions', exact=True).click()
    page.get_by_role('tab', name='Escalation & Clock', exact=True).click()
    expect(page.get_by_label('Offset in hours')).to_have_value('132')
    page.get_by_role('button', name='Check deadlines now').click()
    expect(page.get_by_text('0 escalations · 0 interventions', exact=False)).to_be_visible()


with sync_playwright() as p:
    case_id = check_timers(p.request.new_context())
    edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    with p.chromium.launch(channel='msedge' if edge.exists() else None) as browser:
        check_desk(browser.new_page(), case_id)
    print('PASS: 24/48h reminders, 72h attention and three missed deadlines through Officer Desk')
