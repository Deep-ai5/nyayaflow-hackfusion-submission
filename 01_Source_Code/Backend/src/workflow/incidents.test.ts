import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import express from 'express';
import type { AuditLog, Grievance, IncidentView, NyayaRole } from '../../../Other_Files/shared/types';
import type { LinkDecision } from './incidents.ts';
import { caseHistory, type CaseChange } from '../../../Other_Files/shared/caseHistory.ts';

type Options = { bearer?: string; status?: number };
type TimelineEntry = Pick<AuditLog, 'actor' | 'operation' | 'reasoning_summary'>;
const privateIds = /citizen_session_id|synthetic-reporter-/;

// Each test uses a different taluka in the router's process-local store.
async function fixture(t: TestContext, taluka: string) {
  // Load the server singletons without any inherited service or signing credentials.
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    NYAYAFLOW_PERSISTENCE: 'memory',
    NYAYAFLOW_AUTH_REQUIRED: 'true',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  t.after(() => { process.env = env; });
  const loopback = globalThis.fetch;
  const outbound = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected outbound request'));
  t.after(() => assert.equal(outbound.mock.callCount(), 0));
  const { runGrievancePipeline } = await import('../agents/pipeline.ts');
  const { globalStore: store } = await import('../db/store.ts');
  const { createApiRouter } = await import('../routes.ts');
  const { signLocalJwt } = await import('../security/auth.ts');

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}/api/v1`;
  const token = (role: NyayaRole, id: string, scope: string | null = null) => signLocalJwt({
    user_id: id, role, full_name: 'Test user', email: `${id}@example.invalid`,
    auth_provider: 'local', taluka_id: scope, created_at: new Date().toISOString(),
  });
  const officerId = `officer-${taluka}`;
  const officer = token('OFFICER', officerId, taluka);
  const citizen = (g: Grievance) => token('CITIZEN', g.citizen_session_id);
  async function api<T = unknown>(path: string, { bearer = officer, status = 200, body }: Options & { body?: object } = {}) {
    const response = await loopback(`${base}/${path}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(bearer && { authorization: `Bearer ${bearer}` }) },
    });
    const text = await response.text();
    assert.equal(response.status, status, `${path}: ${text.slice(0, 180)}`);
    if (path.includes('incidents')) assert.doesNotMatch(text, privateIds);
    return (response.ok ? JSON.parse(text) : undefined) as T;
  }

  const file = (name: string, note = '', place = taluka) => runGrievancePipeline(store, {
    citizen_session_id: `synthetic-reporter-${place}-${name}`, language: 'en', category_id: 'C001',
    original_text: `Potholes on Market Road near the clock tower. ${note}`.trim(),
    normalized_english_query: 'Potholes on Market Road near the clock tower',
    taluka: place, locality: 'Market Road', landmark: 'Clock tower',
    urgency: 'Medium', sentiment: 'Neutral', confidence: 0.96,
  });
  const read = (g: Grievance) => store.grievances.get(g.id)!;
  const approve = (g: Grievance) => api(`approvals/${read(g).workflow!.approvalId}/approve`, { body: {} });
  const list = async (bearer = officer, path = 'incidents') =>
    (await api<{ items: IncidentView[] }>(path, { bearer })).items;
  async function view(g: Grievance) {
    const inc = (await list()).find(i => i.incident_id === read(g).incident_id);
    assert.ok(inc?.case_version, `Expected a versioned incident for ${g.id}`);
    return inc;
  }
  async function detail(g: Grievance, bearer = officer) {
    const result = await api<{ grievance: Grievance; incident: IncidentView | null }>(`grievances/${g.id}`, { bearer });
    assert.doesNotMatch(JSON.stringify(result.incident), privateIds);
    return result;
  }
  async function review(inc: IncidentView, action: LinkDecision, { member, ...options }: Options & { member?: string } = {}) {
    const repairs = () => inc.members.map(({ grievance_id }) => {
      const g = store.grievances.get(grievance_id)!;
      const { id, citizen_session_id, original_text, status, department_id, due_at, resolution_notes } = g;
      const { deadline, assignment, confirmation, repairedAt } = g.workflow!;
      return { id, citizen_session_id, original_text, status, department_id, due_at, resolution_notes,
        deadline, assignment, confirmation, repairedAt };
    });
    const before = repairs();
    const result = await api<IncidentView>(`officer/incidents/${inc.incident_id}/${action}`, {
      ...options, body: { version: inc.case_version, grievance_id: member },
    });
    assert.deepEqual(repairs(), before, `${action} must preserve each repair`);
    return result;
  }
  function notices(inc: IncidentView, confirmed: Grievance[], removed: Grievance[] = []) {
    const messages = store.outbox.filter(m => m.payload.incident_id === inc.incident_id);
    assert.equal(messages.length, confirmed.length + removed.length);
    assert.equal(new Set(messages.map(m => m.idempotency_key)).size, messages.length);
    for (const [event, cases] of [['INCIDENT_LINK_CONFIRMED', confirmed], ['INCIDENT_LINK_REMOVED', removed]] as const) {
      const ids = messages.filter(m => m.payload.event === event).map(m => m.grievance_id);
      assert.deepEqual(ids.sort(), cases.map(g => g.id).sort());
    }
    for (const m of messages) {
      assert.equal(m.delivery_status, 'RECORDED');
      assert.equal(m.channel, 'CITIZEN_NOTICE');
      assert.equal(m.recipient, `Reporter of ${m.grievance_id}`);
      assert.equal(m.payload.grievance_id, m.grievance_id);
      const events = store.grievances.get(m.grievance_id)!.workflow!.events;
      assert.ok(events.some(e => e.actor === 'Incident review' && e.reason === m.payload.message));
      assert.doesNotMatch(JSON.stringify(m.payload), privateIds);
    }
  }
  async function timeline(g: Grievance, operations: string[]) {
    const bearer = citizen(g);
    const { grievance, incident } = await detail(g, bearer);
    assert.equal(grievance.id, g.id);
    assert.equal(incident, null);
    const data = await api<{ grievance_id: string; timeline: TimelineEntry[] }>(`grievances/${g.id}/timeline`, { bearer });
    assert.equal(data.grievance_id, g.id);
    const logs = data.timeline.filter(e => e.operation.includes('incident'));
    assert.deepEqual(logs.map(e => e.operation), operations);
    assert.ok(logs.every(e => e.actor === officerId));
    const events = grievance.workflow!.events.filter(e => e.actor === 'Incident review');
    assert.deepEqual(events.map(e => e.reason), logs.map(e => e.reasoning_summary));
  }
  return { store, api, token, citizen, officer, file, read, approve, list, view, detail, review, notices, timeline };
}

test('Scoped officer review preserves both references and repair decisions across retries', async t => {
  const { store, api, token, citizen, officer, file, read, approve, list, view, detail, review, notices, timeline } =
    await fixture(t, 'Nanded');
  const a = await file('A', 'The surface is breaking up.');
  await approve(a);
  const b = await file('B', 'Please repair the crossing.');
  const other = await file('C', '', 'Mahur');
  assert.equal(other.incident_id, null);
  const proposal = await view(a);
  assert.notEqual(a.id, b.id);
  assert.equal(proposal.incident_id, b.incident_id);
  assert.equal(proposal.status, 'AI_PROPOSED');
  assert.equal(proposal.distinct_citizen_count, 2);
  assert.deepEqual(proposal.members.map(m => m.grievance_id).sort(), [a.id, b.id].sort());
  assert.ok(proposal.members.every(m => m.link_state === 'AI_PROPOSED'));
  assert.deepEqual((await detail(a)).incident, proposal);
  const outsider = token('OFFICER', 'other-officer', 'Mahur');
  await api('incidents', { bearer: '', status: 401 });
  for (const path of ['incidents', 'officer/incidents', 'intelligence/incidents']) {
    await api(path, { bearer: citizen(a), status: 403 });
    assert.deepEqual(await list(outsider, path), []);
    assert.deepEqual(await list(officer, path), [proposal]);
  }
  await api(`grievances/${b.id}/timeline`, { bearer: citizen(a), status: 403 });
  await review(proposal, 'confirm', { bearer: citizen(a), status: 403 });
  await review(proposal, 'confirm', { bearer: outsider, status: 403 });
  await api(`officer/incidents/${proposal.incident_id}/confirm`, { body: {}, status: 409 });
  const mode = store.autonomyMode;
  try {
    store.autonomyMode = 'READ_ONLY';
    await review(proposal, 'confirm', { status: 403 });
  } finally {
    store.autonomyMode = mode;
  }
  assert.deepEqual(await view(a), proposal);
  notices(proposal, []);

  const versions = [a, b].map(g => read(g).case_version);
  const confirmed = await review(proposal, 'confirm');
  assert.equal(confirmed.case_version, proposal.case_version! + 1);
  assert.equal(confirmed.status, 'CONFIRMED');
  assert.ok(confirmed.members.every(m => m.link_state === 'CONFIRMED'));
  await review(proposal, 'confirm', { status: 409 });
  assert.deepEqual(await review(confirmed, 'confirm'), confirmed);
  assert.deepEqual([a, b].map(g => read(g).case_version), versions.map(v => v + 1));
  assert.deepEqual([read(a).status, read(b).status], ['WORK_ORDER_DISPATCHED', 'PENDING_HUMAN_REVIEW']);
  const orders = store.outbox.filter(m => m.channel === 'WORK_ORDER' && [a.id, b.id].includes(m.grievance_id));
  assert.deepEqual(orders.map(m => m.grievance_id), [a.id]);
  notices(confirmed, [a, b]);
  for (const g of [a, b]) await timeline(g, ['confirm_incident']);
});

test('A third proposal requires fresh review; unlinking preserves the pair until it too is split', async t => {
  const { file, read, view, review, notices, timeline } = await fixture(t, 'Bhokar');
  const a = await file('A'), b = await file('B');
  const pair = await review(await view(b), 'confirm');
  const pairVersions = [read(a).case_version, read(b).case_version];
  const pairScore = read(a).priority_score;
  assert.equal(pairScore, read(b).priority_score);
  assert.ok(pairScore > a.priority_score);
  const c = await file('C', 'The holes are getting wider.');
  const versions = [read(a).case_version, read(b).case_version];
  assert.deepEqual(versions, pairVersions.map(v => v + 1));
  for (const member of [a, b, c]) {
    assert.equal(read(member).priority_breakdown.distinct_citizens, 3);
    assert.equal(read(member).priority_score, c.priority_score);
    assert.ok(read(member).priority_score > pairScore);
  }
  assert.deepEqual(read(a).spans, a.spans);
  const proposal = await view(c);
  assert.equal(proposal.incident_id, pair.incident_id);
  assert.equal(proposal.status, 'AI_PROPOSED');
  assert.equal(proposal.case_version, pair.case_version! + 1);
  assert.equal(proposal.distinct_citizen_count, 3);
  assert.deepEqual(Object.fromEntries(proposal.members.map(m => [m.grievance_id, m.link_state])), {
    [a.id]: 'CONFIRMED', [b.id]: 'CONFIRMED', [c.id]: 'AI_PROPOSED',
  });
  await review(pair, 'reject', { status: 409 });
  notices(proposal, [a, b]);
  const all = await review(proposal, 'confirm');
  assert.equal(all.status, 'CONFIRMED');
  assert.deepEqual([read(a).case_version, read(b).case_version], versions);
  notices(all, [a, b, c]);
  await review(all, 'unlink', { status: 400 });
  await review(all, 'unlink', { member: 'not-a-member', status: 409 });
  const remaining = await review(all, 'unlink', { member: b.id });
  assert.equal(remaining.status, 'CONFIRMED');
  assert.equal(remaining.distinct_citizen_count, 2);
  assert.deepEqual(remaining.members.map(m => m.grievance_id).sort(), [a.id, c.id].sort());
  assert.deepEqual([a, b, c].map(g => read(g).incident_id), [all.incident_id, null, all.incident_id]);
  assert.deepEqual([a, b, c].map(g => read(g).priority_score), [pairScore, a.priority_score, pairScore]);
  assert.deepEqual([a, b, c].map(g => read(g).priority_breakdown.distinct_citizens), [2, 1, 2]);
  await review(all, 'unlink', { member: b.id, status: 409 });
  notices(all, [a, b, c], [b]);
  const dissolved = await review(remaining, 'unlink', { member: a.id });
  assert.equal(dissolved.status, 'REJECTED');
  assert.deepEqual(dissolved.members.map(m => [m.grievance_id, m.link_state]), [[c.id, 'REJECTED']]);
  await review(dissolved, 'confirm', { status: 409 });
  notices(all, [a, b, c], [a, b, c]);
  for (const g of [a, b, c]) {
    assert.equal(read(g).incident_id, null);
    assert.equal(read(g).priority_score, a.priority_score);
    await timeline(g, ['confirm_incident', 'unlink_incident_member']);
  }
});

test('A rejected proposal can be confirmed again only while both reports are free', async t => {
  const { file, read, view, list, review, notices, timeline } = await fixture(t, 'Kinwat');
  const a = await file('A'), b = await file('B');
  const rejected = await review(await view(a), 'reject');
  assert.equal(read(b).priority_score, a.priority_score);
  assert.equal(rejected.status, 'REJECTED');
  assert.deepEqual([read(a).incident_id, read(b).incident_id], [null, null]);
  assert.deepEqual(await review(rejected, 'reject'), rejected);
  notices(rejected, []);
  const restored = await review(rejected, 'confirm');
  assert.deepEqual([read(a).priority_score, read(b).priority_score], [b.priority_score, b.priority_score]);
  assert.equal(restored.status, 'CONFIRMED');
  assert.deepEqual([read(a).incident_id, read(b).incident_id], [restored.incident_id, restored.incident_id]);
  const old = await review(restored, 'reject');
  assert.deepEqual([read(a).incident_id, read(b).incident_id], [null, null]);
  notices(old, [a, b], [a, b]);
  const c = await file('C');
  const replacement = await review(await view(c), 'confirm');
  assert.notEqual(replacement.incident_id, old.incident_id);
  const shared = [a, b].filter(g => read(g).incident_id === replacement.incident_id);
  assert.equal(shared.length, 1);
  const state = () => [a, b, c].map(g => [read(g).incident_id, read(g).case_version]);
  const before = state();
  await review(old, 'confirm', { status: 409 });
  assert.deepEqual(state(), before);
  // Rejected proposals still display the current priority of each individual ticket.
  assert.deepEqual((await list()).find(i => i.incident_id === old.incident_id), {
    ...old, members: old.members.map(m => m.grievance_id === shared[0].id
      ? { ...m, priority_score: c.priority_score } : m),
  });
  assert.deepEqual(await view(c), replacement);
  notices(old, [a, b], [a, b]);
  notices(replacement, [...shared, c]);
  await timeline(shared[0], ['reject_incident', 'confirm_incident', 'reject_incident', 'confirm_incident']);
});

test('Verified completion closes each member and notifies the citizen; one dispute reopens only that member', async t => {
  const { store, file, read, api, citizen, officer, approve, view, detail, review, notices } = await fixture(t, 'Hadgaon');
  const a = await file('A'), b = await file('B');
  const confirm = (g: Grievance, bearer = citizen(g), status = 200) => api<Grievance>(`grievances/${g.id}/confirm-resolution`, {
    bearer, status, body: { version: read(g).case_version },
  });
  await confirm(a, citizen(a), 409);
  for (const g of [a, b]) {
    await approve(g);
    await api(`grievances/${g.id}/workflow/completion`, {
      body: { version: read(g).case_version, note: 'Potholes filled and surface inspected.' },
    });
    assert.equal(read(g).status, 'RESOLVED');
    assert.equal(read(g).workflow?.confirmation, false);
    assert.ok(read(g).workflow?.repairedAt);
  }
  const linked = await review(await view(a), 'confirm');
  assert.equal(linked.status, 'RESOLVED');
  await confirm(b, officer, 403);
  await confirm(b, citizen(a), 403);
  assert.equal((await confirm(a)).status, 'RESOLVED');
  assert.equal((await view(a)).status, 'RESOLVED');
  assert.equal((await detail(b)).incident?.status, 'RESOLVED');
  assert.equal(store.incidents.get(linked.incident_id)?.status, 'CONFIRMED');
  await api(`grievances/${a.id}/dispute`, {
    bearer: citizen(a), body: { version: read(a).case_version, reason: 'One hole remains.' },
  });
  const reopened = await view(b);
  assert.equal(reopened.status, 'CONFIRMED');
  assert.equal(reopened.case_version, linked.case_version);
  assert.deepEqual(Object.fromEntries(reopened.members.map(m => [m.grievance_id, m.case_status])), {
    [a.id]: 'REOPENED_DISPUTE', [b.id]: 'RESOLVED',
  });
  assert.equal(read(a).workflow?.repairedAt, undefined);
  assert.ok(read(b).workflow?.repairedAt);
  const trace = await api<{ decision_evidence_record: { lifecycle: CaseChange[] }; audit_records: AuditLog[] }>(
    `traces/${a.trace_id}`, { bearer: '' });
  assert.deepEqual(trace.decision_evidence_record.lifecycle.map(change => change.action), ['closed', 'reopened']);
  assert.ok(trace.audit_records.some(log => log.result === 'CLOSED_TICKET_UPDATED'));
  assert.doesNotMatch(JSON.stringify(trace), /One hole remains|Potholes filled and surface inspected|synthetic-reporter-/);
  notices(linked, [a, b]);
  const dispute = read(a);
  await review(reopened, 'unlink', { member: a.id });
  assert.equal(read(a).priority_breakdown.distinct_citizens, 1);
  assert.equal(read(a).priority_band, dispute.priority_band);
  assert.equal(read(a).priority_score, dispute.priority_score);
  assert.equal(read(a).status, 'REOPENED_DISPUTE');
  assert.equal(read(b).status, 'RESOLVED');
});

test('A protected ticket keeps its history for its reporter after reopening', async t => {
  const { file, api, approve, citizen, read, detail } = await fixture(t, 'Kandhar');
  const g = await file('owner', 'Keep my name private.');
  assert.ok(g.sensitive);
  await approve(g);
  await api(`grievances/${g.id}/workflow/completion`, {
    body: { version: read(g).case_version, note: 'Private completion note' },
  });
  assert.equal(read(g).status, 'RESOLVED');
  const body = { version: read(g).case_version, reason: 'Private dispute details' };
  await api(`grievances/${g.id}/dispute`, { bearer: '', body, status: 401 });
  await api(`grievances/${g.id}/dispute`, { bearer: citizen(g), body });
  const owner = (await detail(g, citizen(g))).grievance;
  assert.equal(owner.status, 'REOPENED_DISPUTE');
  assert.deepEqual(caseHistory(owner).map(change => change.action), ['closed', 'reopened']);
  const trace = await api(`traces/${g.trace_id}`, { bearer: '' });
  assert.doesNotMatch(JSON.stringify(trace), /Private completion|Private dispute|synthetic-reporter-|lifecycle/);
  const found = await api<{ items: { trace_id: string }[] }>(`traces?q=${g.trace_id.toLowerCase()}`, { bearer: '' });
  assert.deepEqual(found.items.map(item => item.trace_id), [g.trace_id]);
  const hidden = await api<{ items: { trace_id: string }[] }>('traces?q=potholes', { bearer: '' });
  assert.ok(!hidden.items.some(item => item.trace_id === g.trace_id));
});

test('Protected reports cannot join or seed a group; every member must remain visible to the reviewer', async t => {
  const { store, file, read, view, list, detail, review, notices } = await fixture(t, 'Mudkhed');
  const hidden = await file('private', 'Keep my name private.');
  assert.ok(hidden.sensitive);
  const a = await file('A');
  assert.equal(a.incident_id, null);
  const danger = await file('danger', 'There is a live wire.');
  assert.ok(danger.is_danger_case);
  const b = await file('B');
  const proposal = await view(a);
  assert.deepEqual(proposal.members.map(m => m.grievance_id).sort(), [a.id, b.id].sort());
  for (const g of [hidden, danger]) {
    assert.equal(read(g).incident_id, null);
    assert.equal((await detail(g)).grievance.citizen_session_id, 'Withheld');
  }
  // A later policy or jurisdiction change must hide the whole proposal, including on the other ticket.
  const member = read(b);
  t.after(() => store.upsertGrievance(member));
  for (const change of [{ sensitive: true }, { identity_hiding: true }, { is_danger_case: true }, { taluka: 'Mahur' }]) {
    store.upsertGrievance({ ...member, ...change });
    assert.deepEqual(await list(), []);
    assert.equal((await detail(a)).incident, null);
    await review(proposal, 'confirm', { status: 403 });
  }
  assert.equal(store.incidents.get(proposal.incident_id)?.status, 'AI_PROPOSED');
  notices(proposal, []);
});
