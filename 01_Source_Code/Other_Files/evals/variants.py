"""Mobile citizen smoke: npm run smoke -- --variants, or supply SMOKE_BASE and SMOKE_CITIZEN."""
import os
from pathlib import Path
import re
import sys

from playwright.sync_api import expect, sync_playwright


# Doot Chat renders its greeting inside a chat bubble.
VARIANTS = (
    ('a', 'Sorted Civic', 'What is troubling you? Just speak.'),
    ('b', 'Rangoli Utsav', 'Your complaint, straight to the government.'),
    ('c', 'Doot Chat', 'Hello! I am your Nyaya Mitra.'),
    ('d', 'Nagar Poster', 'Say it. We fix it.'),
    ('e', 'Ratri Deep', 'Even in the dark, your voice reaches us.'),
)

# Start by switching away from the Marathi default, then explicitly switch back.
LANGUAGES = (
    ('hi', 'हिंदी', 'पानी', 'गंदा पानी', 'पीछे', 'सुनें'),
    ('mr', 'मराठी', 'पाणी', 'गढूळ पाणी', 'मागे', 'ऐका'),
    ('en', 'English', 'Water', 'Turbid water', 'Back', 'Listen'),
)


def button(scope, name):
    return scope.get_by_role('button', name=name, exact=True)


def check_width(page, screen):
    # The phone frame and Advanced scroller can clip controls even when the app fits.
    viewport = page.viewport_size['width']
    widths, failures = page.evaluate('''viewport => {
        const app = document.querySelector('[data-variant]');
        const failures = [];
        for (const el of app.querySelectorAll('main :is(button, a[href], input, textarea, select, summary)')) {
            if (!el.getClientRects().length) continue; // e.g. hidden file inputs
            const box = el.getBoundingClientRect();
            let left = 0, right = viewport;
            for (let p = el.parentElement; p; p = p.parentElement) {
                if (getComputedStyle(p).overflowX === 'visible') continue;
                const start = p.getBoundingClientRect().left + p.clientLeft;
                left = Math.max(left, start);
                right = Math.min(right, start + p.clientWidth);
            }
            const name = el.getAttribute('aria-label') || el.id || el.innerText.slice(0, 60) || el.tagName;
            if (!box.width || !box.height || !el.checkVisibility({visibilityProperty: true, opacityProperty: true})) {
                failures.push(`${name} is hidden`);
            } else if (box.left < left - 1 || box.right > right + 1) {
                failures.push(`${name} spans ${Math.round(box.left)}..${Math.round(box.right)}px, ` +
                              `visible range ${Math.round(left)}..${Math.round(right)}px`);
            } else if (el.matches('button:not(.nf-mic-btn)') && el.scrollWidth > el.clientWidth + 1) {
                // The microphone halo intentionally extends beyond its button.
                failures.push(`${name} content ${el.scrollWidth}px exceeds ${el.clientWidth}px`);
            }
        }
        return [[document.documentElement.scrollWidth, app.scrollWidth], failures];
    }''', viewport)
    if max(widths) > viewport:
        print(page.evaluate('''() => [...document.querySelectorAll('[data-variant] *')]
            .filter(el => el.getBoundingClientRect().right > innerWidth + 0.5)
            .slice(0, 12).map(el => [el.tagName, el.className, el.getBoundingClientRect().right])'''))
    assert max(widths) <= viewport, f'{screen}: mobile overflow (document/app {widths}, viewport {viewport})'
    assert not failures, f'{screen}: mobile controls at {viewport}px: {"; ".join(failures)}'


def check_large_text(page, screen, *actions):
    original = page.viewport_size
    page.set_viewport_size({**original, 'width': 320})
    toggle = button(page, 'Toggle larger text for easier reading')
    enlarged = page.locator('html.nf-large-text')
    toggle.click()
    expect(enlarged).to_have_count(1)
    # A breakpoint must not make a clipped action disappear from the geometry check.
    for action in actions:
        expect(action).to_be_visible()
    check_width(page, f'{screen} with larger text')
    toggle.click()
    expect(enlarged).to_have_count(0)
    page.set_viewport_size(original)


def check_simple(page, portal, name, greeting):
    choices = portal.get_by_role('group', name='Choose language')
    text = portal.locator('#nf-complaint')
    for code, language, issue, sample, back, listen in LANGUAGES:
        choice = button(choices, language)
        choice.click()
        expect(choice).to_have_attribute('aria-pressed', 'true')
        expect(portal).to_have_attribute('lang', code)
        expect(button(portal, listen)).to_be_visible()
        if code == 'en':
            expect(portal.get_by_text(greeting)).to_be_visible()
        check_width(page, f'{name} {code} home')

        portal.get_by_role('button', name=f'{issue} —').click()
        expect(text).to_have_value(re.compile(sample))
        expect(button(portal, listen)).to_be_visible()
        check_width(page, f'{name} {code} description')
        button(portal, back).first.click()

    complaints = button(portal, 'My complaints')
    check_large_text(page, f'{name} en home', button(portal, 'Speak now'), complaints)
    complaints.click()
    filters = portal.get_by_role('group', name='Filter complaints')
    expect(filters.get_by_role('button', name='All')).to_have_attribute('aria-pressed', 'true')
    listen = button(portal, 'Listen')
    expect(listen).to_be_visible()
    check_width(page, f'{name} tracker')
    check_large_text(page, f'{name} tracker', listen)
    done = filters.get_by_role('button', name='Done')
    done.click()
    expect(done).to_have_attribute('aria-pressed', 'true')
    check_width(page, f'{name} filtered tracker')
    button(portal, 'Back').first.click()

    button(portal, 'Type instead').click()
    draft = f'Leaking tap near Nanded station. Draft for {name}.'
    text.fill(draft)
    save = button(portal, 'Save draft')
    save.click()
    resume = button(portal, 'Resume saved draft')
    expect(resume).to_be_visible()
    text.clear()
    expect(save).to_be_disabled()
    resume.click()
    expect(text).to_have_value(draft)
    check_width(page, f'{name} saved draft')
    return draft


def check_advanced(page, name, draft):
    portal = page.get_by_role('region', name='Citizen Portal', exact=True)
    tabs = portal.get_by_role('tablist', name='Language selector')
    text = portal.get_by_label('Describe grievance', exact=False)
    # Switching modes unmounts Simple. Advanced must recover both fields from device storage.
    resume = button(portal, 'Resume saved draft')
    resume.click()
    expect(text).to_have_value(draft)
    expect(tabs.get_by_role('tab', name='EN', exact=True)).to_have_attribute('aria-selected', 'true')
    preview = button(portal, 'Step 2: Preview AI Summary & Department')
    tracker = portal.get_by_role('button', name='My Complaints · Track & Follow-Up')
    expect(tracker).to_be_visible()
    expect(tracker).to_have_attribute('aria-expanded', 'true')
    recorder = button(portal, 'Record voice grievance')
    history = {'hi': 'टिकट का इतिहास', 'mr': 'तिकिटाचा इतिहास', 'en': 'Ticket history'}
    for code, language, *_ in LANGUAGES:
        tab = tabs.get_by_role('tab', name='EN' if code == 'en' else language, exact=True)
        tab.click()
        expect(tab).to_have_attribute('aria-selected', 'true')
        expect(portal.get_by_role('heading', name=history[code], exact=True)).to_be_visible()
        expect(recorder).to_be_visible()
        expect(text).to_have_value(draft)
        expect(preview).to_be_visible()
        check_width(page, f'{name} {code} advanced')
    check_large_text(page, f'{name} en advanced', preview, button(portal, 'Track'))

    filters = portal.get_by_role('group', name='Filter by grievance status')
    resolved = filters.get_by_role('button', name='Resolved')
    resolved.click()
    expect(resolved).to_have_attribute('aria-pressed', 'true')
    check_width(page, f'{name} advanced filtered tracker')
    button(portal, 'Clear filters').click()
    expect(resolved).to_have_attribute('aria-pressed', 'false')
    button(portal, 'Delete draft').click()
    expect(resume).to_have_count(0)


def run(page, base, password):
    origin = base.removesuffix('/api/v1')
    errors = []

    def local_only(route):
        request = route.request
        if not request.url.startswith(origin + '/'):
            route.abort()
        elif request.method == 'GET' or (request.method == 'POST' and request.url == base + '/auth/login'):
            route.fallback()
        else:
            # Preserve the seeded complaint count for Other_Files/integrations/smoke.py.
            errors.append(f'Unexpected {request.method} {request.url}')
            route.abort()

    page.route('**/*', local_only)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(6000)
    page.goto(origin + '/login?variant=e')
    app = page.locator('[data-variant]')
    expect(app).to_have_attribute('data-variant', 'e')
    page.get_by_label('Email Address').fill('citizen@example.invalid')
    page.locator('input[type=password]').fill(password)
    button(page.locator('form'), 'Sign In').click()
    page.wait_for_url('**/citizen')

    modes = page.get_by_role('tablist', name='Citizen portal mode').get_by_role('tab')
    simple = page.get_by_role('region', name='Simple citizen complaint portal')
    expect(modes.first).to_have_attribute('aria-selected', 'true')
    # Marathi is the fresh-profile default. Each pass below finishes in English.
    expect(simple).to_have_attribute('lang', 'mr')
    for index, (variant, name, greeting) in enumerate(VARIANTS):
        button(page, 'Open theme switcher').click()
        lab = page.get_by_role('dialog', name='NyayaFlow themes')
        card = lab.get_by_role('button', name=f'{variant.upper()} · {name}')
        card.click()
        expect(card).to_have_attribute('aria-pressed', 'true')
        expect(app).to_have_attribute('data-variant', variant)
        button(lab, 'Close theme switcher').click()

        expect(simple).to_have_attribute('lang', 'en' if index else 'mr')
        draft = check_simple(page, simple, name, greeting)
        modes.nth(1).click()
        expect(modes.nth(1)).to_have_attribute('aria-selected', 'true')
        check_advanced(page, name, draft)
        modes.first.click()
        expect(modes.first).to_have_attribute('aria-selected', 'true')
        expect(simple).to_be_visible()
        expect(simple).to_have_attribute('lang', 'en')
        assert not errors, f'{name}: {errors}'
        print(f'PASS: {name} · mobile Marathi/Hindi/English, tracker, Simple and Advanced drafts', flush=True)

    page.reload()
    # Only the preference survives reload. A fresh document has no bearer token.
    expect(simple).to_have_count(0)
    page.get_by_label('Email Address').fill('citizen@example.invalid')
    page.locator('input[type=password]').fill(password)
    button(page.locator('form'), 'Sign In').click()
    expect(simple).to_have_attribute('lang', 'en')
    assert not errors, errors
    print('PASS: Marathi by default, English retained across modes, themes and reload')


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
