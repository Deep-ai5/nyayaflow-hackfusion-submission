import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CitizenRepairDraft, repairDraftFor, submitRepairDecision } from './CitizenRepairDraft';

const first = {
  id: 'GRV-2026-101', case_version: 4, status: 'IN_PROGRESS', sensitive: false, identity_hiding: false,
  workflow: { confirmation: true, note: 'Valve replaced' }, resolution_notes: 'Legacy note',
} as const;
const edited = { ...repairDraftFor(first, null)!, reason: 'Valve still leaks' };
const replacement = { ...first, case_version: 7, workflow: { confirmation: true, note: 'New seal fitted' } };

test('only the same case and version keep the reason across refreshes and target changes', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Stale decision sent'));
  assert.equal(repairDraftFor({ ...first }, edited), edited);
  const other = { ...first, id: 'GRV-2026-102' };
  const switched = repairDraftFor(other, edited)!;
  assert.equal(switched.reason, '');
  assert.equal(repairDraftFor(first, switched)?.reason, '');
  assert.equal(await submitRepairDecision(other, edited, 'dispute'), null);
  assert.equal(await submitRepairDecision(replacement, edited, 'dispute'), null);
});

test('a replacement requires review even when the previous completion was withdrawn in between', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unreviewed decision sent'));
  const withdrawn = { ...first, case_version: 5, workflow: { confirmation: false } };
  assert.equal(repairDraftFor(withdrawn, null), null);
  assert.equal(repairDraftFor(replacement, null)?.phase, 'ready');
  for (const previous of [edited, repairDraftFor(withdrawn, edited), repairDraftFor(first, edited, 7)]) {
    const current = repairDraftFor(replacement, previous)!;
    assert.deepEqual(current, { id: first.id, version: 7, reason: '', phase: 'review' });
    assert.equal(await submitRepairDecision(replacement, current, 'dispute'), null);
    assert.equal(await submitRepairDecision(replacement, current, 'confirm'), null);
  }
});

test('a late older feed cannot roll back the version or restore a reason when the feed catches up', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Outdated repair decision sent'));
  const freshEdit = { ...repairDraftFor(replacement, null)!, reason: 'The new seal leaks' };
  const late = repairDraftFor(first, freshEdit)!;
  assert.deepEqual(late, { id: first.id, version: 7, reason: '', phase: 'review' });
  assert.equal(await submitRepairDecision(first, late, 'confirm'), null);
  const caughtUp = repairDraftFor(replacement, late)!;
  assert.equal(caughtUp, late);
  assert.equal(await submitRepairDecision(replacement, caughtUp, 'dispute'), null);
});

test('409 clears the draft, blocks the rejected version and never replays either decision', async (t) => {
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Changed' }, { status: 409 }));
  for (const action of ['dispute', 'confirm'] as const) {
    const result = await submitRepairDecision(first, edited, action);
    assert.equal(result?.updated, null);
    const rejected = repairDraftFor(first, result!.draft)!;
    assert.equal(rejected.reason, '');
    assert.equal(rejected.phase, 'refresh');
    assert.equal(await submitRepairDecision(first, rejected, action), null);
    assert.equal(repairDraftFor(replacement, rejected)?.phase, 'review');
  }
  assert.equal(post.mock.callCount(), 2);
  assert.deepEqual(post.mock.calls.map(({ arguments: [url, init] }) => [url, JSON.parse(String(init?.body))]), [
    [`/api/v1/grievances/${first.id}/dispute`, { reason: edited.reason, version: 4 }],
    [`/api/v1/grievances/${first.id}/confirm-resolution`, { version: 4 }],
  ]);
});

test('confirmation clears typed text and a resolved case still accepts only a separate dispute', async (t) => {
  const closed = { ...replacement, case_version: 8, status: 'RESOLVED', workflow: { confirmation: false } } as const;
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json(closed));
  const reviewed = { ...repairDraftFor(replacement, null)!, reason: 'Fresh text' };
  const result = await submitRepairDecision(replacement, reviewed, 'confirm');
  assert.equal(result?.draft.reason, '');
  assert.equal(result?.draft.version, 8);
  assert.equal(await submitRepairDecision(closed, result!.draft, 'confirm'), null);
  await submitRepairDecision(closed, result!.draft, 'dispute');
  assert.deepEqual(post.mock.calls.map(({ arguments: [, init] }) => JSON.parse(String(init?.body))), [
    { version: 7 }, { version: 8, reason: 'Citizen reported issue remains unresolved' },
  ]);
});

function render(props: Partial<ComponentProps<typeof CitizenRepairDraft>>) {
  return renderToStaticMarkup(createElement(CitizenRepairDraft, {
    g: first, lang: 'en', onRefreshAll: async () => {}, timelineView: null,
    setTimelineView: () => {}, onRecorded: () => {}, ...props,
  }));
}

test('both trackers show the permitted completion and localized warning when the timeline is ahead', () => {
  const timelineView = { grievance_id: first.id, case_version: 7, status: first.status, department_name: '', timeline: [] };
  for (const detailed of [false, true]) {
    assert.match(render({ detailed, g: { ...first, workflow: { confirmation: true } } }), /Legacy note/);
    assert.doesNotMatch(render({ detailed }), /Legacy note/);
    for (const [lang, warning] of [['mr', 'दुरुस्तीची माहिती बदलली'], ['hi', 'मरम्मत का विवरण बदल गया'], ['en', 'This repair changed']] as const) {
      assert.match(render({ lang, detailed }), /Valve replaced/);
      const stale = render({ lang, detailed, timelineView });
      assert.ok(stale.includes(warning));
      assert.match(stale, /<fieldset disabled/);
      assert.doesNotMatch(stale, /Valve replaced/);
    }
  }
  for (const flag of ['sensitive', 'identity_hiding', 'is_danger_case']) {
    assert.doesNotMatch(render({ g: { ...first, [flag]: true } }), /Valve replaced|Legacy note/);
  }
});

test('closed tickets render an accessible multilingual reopen region with explicit label and button', () => {
  const closed = { ...first, status: 'RESOLVED', workflow: { confirmation: false, note: 'Pipe replaced' } } as const;
  for (const [lang, heading, btn] of [
    ['en', 'This ticket is closed', 'Reopen &amp; Continue Ticket'],
    ['mr', 'हे तिकीट बंद केले आहे', 'तिकीट पुन्हा उघडून पुढे न्या'],
    ['hi', 'यह टिकट बंद कर दिया गया है', 'टिकट फिर से खोलकर जारी रखें'],
  ] as const) {
    const html = render({ g: closed, lang, detailed: lang === 'en' });
    assert.match(html, /role="region"/);
    assert.match(html, /id="reopen-GRV-2026-101"/);
    assert.match(html, /for="reopen-reason-GRV-2026-101"/);
    assert.match(html, /id="reopen-reason-GRV-2026-101"/);
    assert.ok(html.includes(heading));
    assert.ok(html.includes(btn));
  }
});
