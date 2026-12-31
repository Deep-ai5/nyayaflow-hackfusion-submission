"""Community forum smoke (--forum) against restart.mjs's disposable local server."""
import os
from pathlib import Path
import re
import sys

from playwright.sync_api import expect, sync_playwright


def button(scope, name):
    return scope.get_by_role('button', name=name, exact=True)


def run(page, base, password):
    origin = base.removesuffix('/api/v1')
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(6000)
    page.goto(origin + '/login?variant=a')
    page.get_by_label('Email Address').fill('citizen@example.invalid')
    page.locator('input[type=password]').fill(password)
    button(page.locator('form'), 'Sign In').click()
    page.wait_for_url('**/citizen')
    page.get_by_role('link', name='Forum', exact=True).click()
    page.wait_for_url('**/forum')

    title = 'Safer crossing near the library'
    body = 'Please repaint the zebra crossing by the main entrance.'
    reply = 'The markings are hardest to see after dusk.'
    button(page, 'Share thought or awareness').click()
    composer = page.locator('form').filter(has=page.get_by_label('Headline'))
    button(composer, 'Civic Idea').click()
    composer.get_by_label('Headline').fill(title)
    composer.get_by_label('Taluka', exact=True).select_option('Kinwat')
    composer.get_by_label('Your thoughts or awareness message').fill(body)
    button(composer, 'Publish to Forum').click()
    expect(page.get_by_text('Your post is live in the Community Forum.')).to_be_visible()
    post = page.get_by_role('article').filter(has=page.get_by_role('heading', name=title, exact=True))
    for text in ('Test Citizen', 'Kinwat', 'Civic Idea', body):
        expect(post.get_by_text(text, exact=True)).to_be_visible()

    # Authors automatically support their own posts. Undo, then vote again.
    supported = button(post, 'Support (1)')
    unsupported = button(post, 'Support (0)')
    expect(supported).to_have_attribute('aria-pressed', 'true')
    supported.click()
    expect(unsupported).to_have_attribute('aria-pressed', 'false')
    unsupported.click()
    expect(supported).to_have_attribute('aria-pressed', 'true')
    button(post, 'Comments (0)').click()
    draft = post.get_by_label(f'Reply to {title}')
    draft.fill(reply)
    button(post, 'Reply').click()
    expect(post.get_by_text(reply, exact=True)).to_be_visible()
    expect(draft).to_have_value('')
    button(post, 'Comments (1)').click()

    # Wait for actual empty results, since the loading state also hides posts.
    empty = page.get_by_text('No forum posts match your current filter.')
    area = page.get_by_label('Filter by taluka')
    area.select_option('Mahur')
    expect(empty).to_be_visible()
    area.select_option('Kinwat')
    expect(post).to_be_visible()
    button(page, 'Community Alert').click()
    expect(empty).to_be_visible()
    button(page, 'Civic Idea').click()
    expect(post).to_be_visible()
    search = page.get_by_label('Search forum posts')
    search.fill('missing footbridge')
    expect(empty).to_be_visible()
    search.fill('ZEBRA CROSSING')
    expect(supported).to_have_attribute('aria-pressed', 'true')
    button(post, 'Comments (1)').click()
    expect(post.get_by_text(reply, exact=True)).to_be_visible()
    assert not errors, errors
    print('PASS: forum login, publish, undo and restore support, reply, taluka, topic and search filters')


if __name__ == '__main__':
    base = os.environ.get('SMOKE_BASE', '')
    if not re.fullmatch(r'http://127\.0\.0\.1:\d+/api/v1', base):
        sys.exit('Expected SMOKE_BASE=http://127.0.0.1:PORT/api/v1 on a disposable server')
    if not os.environ.get('SMOKE_CITIZEN'):
        sys.exit('Expected SMOKE_CITIZEN for the disposable citizen account')
    with sync_playwright() as p:
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        with p.chromium.launch(channel='msedge' if edge.exists() else None) as browser:
            page = browser.new_page(reduced_motion='reduce', service_workers='block')
            run(page, base, os.environ['SMOKE_CITIZEN'])
