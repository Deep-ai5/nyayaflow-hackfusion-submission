import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import type { Grievance, NyayaRole } from '../../Other_Files/shared/types.ts';

test('Canonical public trace links, trace anonymization vs My Complaints login visibility, and same-ticket follow-up loop', async (t) => {
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    NYAYAFLOW_PERSISTENCE: 'memory',
    NYAYAFLOW_AUTH_REQUIRED: 'true',
    PUBLIC_APP_URL: 'https://ais-dev-demo-example.run.app',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  t.after(() => {
    process.env = env;
  });

  const { globalStore: store } = await import('./db/store.ts');
  const { createApiRouter } = await import('./routes.ts');
  const { signLocalJwt } = await import('./security/auth.ts');

  const token = (role: NyayaRole, id: string, fullName: string, email: string, taluka: string | null = null) =>
    signLocalJwt({
      user_id: id,
      role,
      full_name: fullName,
      email,
      auth_provider: 'local',
      taluka_id: taluka,
      created_at: new Date().toISOString(),
    });

  const citizenA = token('CITIZEN', 'cit-a', 'Asha Deshmukh', 'asha.deshmukh@example.invalid');
  const citizenB = token('CITIZEN', 'cit-b', 'Rohan Kulkarni', 'rohan@example.invalid');
  const officer = token('OFFICER', 'off-1', 'Officer Deshpande', 'officer@nanded.gov.in', 'Nanded');
  const devAdmin = token('ADMIN', 'adm-1', 'Dev Lead', 'dev@nanded.gov.in', null);

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  async function reqJson<T>(
    path: string,
    opts: { method?: string; bearer?: string; body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : {}) as T };
  }

  // 1. My Complaints requires login (401 without token)
  const unauthList = await reqJson<{ error: string }>('/grievances');
  assert.equal(unauthList.status, 401);

  // 2. Citizen A submits a grievance (defaults name/contact from logged-in principal if omitted)
  const createRes = await reqJson<Grievance>('/grievances', {
    method: 'POST',
    bearer: citizenA,
    headers: { 'x-idempotency-key': 'followup-privacy-case-1' },
    body: {
      citizen_confirmed: true,
      original_text: 'Drainage water overflowing near Station Road, Nanded for 3 days.',
      normalized_english_query: 'Drainage overflow near Station Road, Nanded',
      category_id: 'C006',
      taluka: 'Nanded',
      locality: 'Station Road',
      language: 'en',
      citizen_contact: '+91-9822099887',
    },
  });
  assert.equal(createRes.status, 201);
  const ticket = createRes.data;

  // Canonical public link rewrites ais-dev-* -> ais-pre-*
  assert.equal(
    ticket.external_traces?.public_portal_url,
    `https://ais-pre-demo-example.run.app/traces/${encodeURIComponent(ticket.trace_id)}`
  );

  // 3. Public trace directory & detail are completely open and anonymized (zero reporter identity)
  const pubDir = await reqJson<{
    citizen_identity_status: string;
    items: { trace_id: string; grievance_id: string; public_trace_url: string; citizen_identity_status: string }[];
  }>('/traces');
  assert.equal(pubDir.status, 200);
  assert.equal(pubDir.data.citizen_identity_status, 'ANONYMIZED');
  const dirEntry = pubDir.data.items.find((i) => i.grievance_id === ticket.id);
  assert.ok(dirEntry);
  assert.equal(dirEntry.citizen_identity_status, 'ANONYMIZED');
  assert.equal(
    dirEntry.public_trace_url,
    `https://ais-pre-demo-example.run.app/traces/${encodeURIComponent(ticket.trace_id)}`
  );

  const pubDetail = await reqJson<{
    trace_id: string;
    privacy_mode: string;
    citizen_identity_status: string;
    decision_evidence_record: Record<string, unknown> & { spans: Grievance['spans'] };
  }>(`/traces/${encodeURIComponent(ticket.trace_id)}`);
  assert.equal(pubDetail.status, 200);
  assert.equal(pubDetail.data.citizen_identity_status, 'ANONYMIZED');
  const serializedPublic = JSON.stringify(pubDetail.data);
  assert.doesNotMatch(serializedPublic, /Asha|Deshmukh|9822099887|cit-a|Station Road/);
  assert.equal(pubDetail.data.decision_evidence_record.citizen_name_masked, undefined);
  assert.equal(pubDetail.data.decision_evidence_record.citizen_contact_masked, undefined);
  assert.equal(pubDetail.data.decision_evidence_record.coarse_location, 'Nanded taluka, Nanded district');
  const tools = pubDetail.data.decision_evidence_record.spans.flatMap(span => span.tool_calls ?? []);
  assert.equal(tools.find(tool => tool.tool_name === 'get_category_rules')?.args.category_id, 'C006');
  assert.equal(tools.find(tool => tool.tool_name === 'evaluate_policy_gate')?.result_payload?.decision, ticket.policy_decision);
  assert.doesNotMatch(serializedPublic, /idempotency_key|payload_hash|approval_id/);

  // 4. Logged-in Citizen A ("My Complaints"), Officer, and Dev/Admin can see reporter identity; Citizen B cannot see Citizen A's case
  const citizenBList = await reqJson<{ items: Grievance[] }>('/grievances', { bearer: citizenB });
  assert.equal(citizenBList.status, 200);
  assert.ok(!citizenBList.data.items.some((g) => g.id === ticket.id));

  for (const roleBearer of [citizenA, officer, devAdmin]) {
    const viewList = await reqJson<{ items: Grievance[] }>('/grievances', { bearer: roleBearer });
    assert.equal(viewList.status, 200);
    const seen = viewList.data.items.find((g) => g.id === ticket.id);
    assert.ok(seen);
    assert.ok(seen.citizen_name_masked.startsWith('A***'));
    assert.notEqual(seen.citizen_name_masked, 'Withheld');
  }

  // 5. Same-ticket follow-up loop: Citizen A asks officer for follow-up under the same ticket ID
  const followupPost = await reqJson<{
    grievance: Grievance;
    message: { kind: string; body: string };
  }>(`/grievances/${encodeURIComponent(ticket.id)}/messages`, {
    method: 'POST',
    bearer: citizenA,
    body: {
      kind: 'FOLLOWUP',
      body: 'Please share when the cleaning team will arrive at Station Road.',
      version: ticket.case_version,
    },
  });
  assert.equal(followupPost.status, 201);
  assert.equal(followupPost.data.message.kind, 'FOLLOWUP');
  assert.equal(followupPost.data.grievance.id, ticket.id);
  assert.equal(followupPost.data.grievance.followup_count, 1);

  // Officer filters queue by ?followup=true and sees ticket flagged + followup_requested count
  const followupQueue = await reqJson<{ items: Grievance[]; followup_requested: number }>(
    '/grievances?followup=true',
    { bearer: officer }
  );
  assert.equal(followupQueue.status, 200);
  assert.ok(followupQueue.data.followup_requested >= 1);
  assert.ok(followupQueue.data.items.some((g) => g.id === ticket.id));

  // Officer replies under the SAME ticket ID
  const officerReply = await reqJson<{
    grievance: Grievance;
    message: { kind: string; sender_role: string; body: string };
  }>(`/grievances/${encodeURIComponent(ticket.id)}/messages`, {
    method: 'POST',
    bearer: officer,
    body: {
      kind: 'OFFICER_REPLY',
      body: 'Cleaning van assigned and scheduled for 3:00 PM today.',
      version: followupPost.data.grievance.case_version,
    },
  });
  assert.equal(officerReply.status, 201);
  assert.equal(officerReply.data.message.kind, 'OFFICER_REPLY');
  assert.equal(officerReply.data.message.sender_role, 'OFFICER');
  assert.equal(officerReply.data.grievance.id, ticket.id);
  assert.equal(
    officerReply.data.grievance.messages?.some((m) => m.body.includes('Cleaning van assigned')),
    true
  );

  // Ensure no duplicate ticket was created in the store for citizenA during follow-up
  const citizenTicketsInStore = store
    .getGrievancesNewestFirst()
    .filter((g) => g.citizen_session_id === 'cit-a');
  assert.equal(citizenTicketsInStore.length, 1);

  // Simulate completed exports. Signed-out requests may read the public runs but never write to either provider.
  const current = citizenTicketsInStore[0];
  const exported = { configured: true, status: 'EXPORTED', error: 'private diagnostic' } as const;
  const projectId = 'route-proof';
  const id = 'a'.repeat(32);
  const langsmith = 'https://smith.langchain.com/public/route-proof/r';
  const langfuse = `https://cloud.langfuse.com/project/${projectId}/traces/${id}`;
  current.external_traces = {
    public_portal_url: 'https://private.invalid',
    langsmith: { ...exported, trace_url: langsmith }, langfuse: { ...exported, trace_url: langfuse },
  };
  const localFetch = fetch;
  const reads: string[] = [];
  const input = { grievance_id: ticket.id };
  const metadata = { nyayaflow_trace_id: ticket.trace_id, privacy_mode: pubDetail.data.privacy_mode };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(baseUrl)) return localFetch(url, init);
    reads.push(url);
    assert.equal(init.credentials, 'omit');
    if (url === dirEntry.public_trace_url) return new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html' } });
    if (url === `https://ais-pre-demo-example.run.app/api/v1/traces/${ticket.trace_id}`) return Response.json(pubDetail.data);
    assert.equal(init.method, 'GET');
    if (new URL(url).hostname === 'api.smith.langchain.com') return Response.json({ inputs: input, extra: { metadata } });
    return Response.json({ result: { data: { json: { public: true, id, projectId, input, metadata } } } });
  });
  const path = `/traces/${ticket.trace_id}`;
  await reqJson('/traces');
  assert.equal(reads.length, 0);
  const proof = await reqJson<{ external_traces: NonNullable<Grievance['external_traces']> }>(path);
  assert.equal(proof.data.external_traces.langsmith.trace_url, langsmith);
  assert.equal(proof.data.external_traces.langfuse.trace_url, langfuse);
  assert.equal(proof.data.external_traces.public_portal_url, dirEntry.public_trace_url);
  assert.doesNotMatch(JSON.stringify(proof), /private diagnostic|private.invalid|Cleaning van|Station Road/);
  const sharePath = `${path}/public-link`;
  assert.deepEqual((await reqJson(sharePath)).data, { url: dirEntry.public_trace_url, langsmith, langfuse });
  current.external_traces.langsmith.trace_url = 'https://smith.langchain.com/public/blocked/r';
  current.injection_blocked = true;
  assert.deepEqual((await reqJson(sharePath)).data, { url: null });
  assert.equal((await reqJson<Grievance>(path)).data.external_traces, null);
  current.injection_blocked = false;
  current.identity_hiding = true;
  assert.deepEqual((await reqJson(sharePath)).data, { url: null });
  const hidden = await reqJson<{ privacy_mode: string }>(path);
  assert.equal(hidden.data.privacy_mode, 'PROTECTED');
  assert.doesNotMatch(JSON.stringify(hidden), /langsmith|langfuse|Nanded|IntakeAgent/);
  assert.equal(reads.length, 4);
});
