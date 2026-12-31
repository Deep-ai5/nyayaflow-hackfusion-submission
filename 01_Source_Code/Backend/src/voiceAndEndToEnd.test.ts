import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { Modality } from '@google/genai';
import { WebSocket } from 'ws';
import { normalizeAudioMimeType } from './agents/geminiClient.ts';
import { attachLiveVoiceWebSocket, buildLiveSessionSetup, executeLiveToolCall, getLiveVoiceProvider } from './live/liveVoiceBridge.ts';
import { routeIntakeExtraction } from './llm/dualEngineRouter.ts';
import { globalStore } from './db/store.ts';
import { createApiRouter } from './routes.ts';
import { signLocalJwt } from './security/auth.ts';
import type { Grievance, IntakeDraftResponse } from '../../Other_Files/shared/types.ts';

test('Audio MIME normalization and Live API dual-mode setups cover mr, hi, and en cleanly', () => {
  assert.equal(normalizeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(normalizeAudioMimeType('audio/ogg;codecs=opus'), 'audio/ogg');
  assert.equal(normalizeAudioMimeType('audio/x-wav'), 'audio/wav');
  assert.equal(normalizeAudioMimeType('audio/mpeg'), 'audio/mp3');
  assert.equal(normalizeAudioMimeType(undefined), 'audio/webm');

  for (const lang of ['mr', 'hi', 'en'] as const) {
    const transcribeSetup = buildLiveSessionSetup(lang, 'transcribe');
    assert.equal(transcribeSetup.model, 'gemini-3.5-transcribe-live');
    assert.deepEqual(transcribeSetup.config.responseModalities, [Modality.TEXT]);
    assert.deepEqual(transcribeSetup.config.inputAudioTranscription?.languageCodes, []);

    const convoSetup = buildLiveSessionSetup(lang, 'conversation');
    assert.equal(convoSetup.model, 'gemini-4-live');
    assert.deepEqual(convoSetup.config.responseModalities, [Modality.AUDIO]);
    assert.ok(convoSetup.config.systemInstruction?.includes('NyayaFlow'));
  }
});

test('End-to-end 3-language (Marathi, Hindi, English) voice intake, submission, officer action, dispute, and trace verification', async () => {
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/v1', createApiRouter());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const savedGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

    const citizenEmail = `e2e-citizen-${Date.now()}@example.com`;
    const regResp = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: citizenEmail,
        full_name: 'Ananya Deshmukh',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regResp.status, 201);
    const regJson = (await regResp.json()) as { token: string; user: { user_id: string } };
    assert.ok(regJson.token);

    const citizenHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${regJson.token}`,
    };

    // A final voice tool result may arrive after the browser switches to HTTP.
    const voiceKey = `voice-${crypto.randomUUID()}`;
    const spoken = { citizen_confirmed: true, complaint_text: 'Water leak near the library in Kinwat',
      taluka: 'Kinwat', category_id: 'C004' };
    const reporter = { userId: regJson.user.user_id, role: 'CITIZEN' } as const;
    const voice = await executeLiveToolCall('submit_grievance', spoken, 'en', reporter, voiceKey);
    assert.ok(voice.ok);
    const duplicate = await executeLiveToolCall('submit_grievance', spoken, 'en', reporter, voiceKey);
    assert.equal(duplicate.response.grievance_id, voice.response.grievance_id);
    const fallback = await fetch(`${baseUrl}/grievances`, {
      method: 'POST', headers: { ...citizenHeaders, 'X-Idempotency-Key': voiceKey },
      body: JSON.stringify({ citizen_confirmed: true, original_text: 'The library pipe is leaking in Kinwat.',
        normalized_english_query: 'Library pipe leak' }),
    });
    assert.equal(fallback.status, 200);
    assert.equal((await fallback.json() as Grievance).id, voice.response.grievance_id);

    const officerToken = signLocalJwt({
      user_id: 'OFF-E2E-TEST',
      email: 'officer-e2e@nanded.gov.in',
      full_name: 'Nanded District Officer',
      role: 'ADMIN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
    });
    const officerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${officerToken}`,
    };

    const trilingualCases = [
      {
        language: 'mr' as const,
        spokenText:
          'अर्धापूर बाजारपेठेत गेल्या चार दिवसांपासून कचरा उचलला गेला नाही आणि दुर्गंधी पसरली आहे',
        expectedTaluka: 'Ardhapur',
      },
      {
        language: 'hi' as const,
        spokenText:
          'बिलोली बस स्टैंड के पास मुख्य सड़क पर बड़े गड्ढे हो गए हैं और रात में दुर्घटना का खतरा है',
        expectedTaluka: 'Biloli',
      },
      {
        language: 'en' as const,
        spokenText:
          'Broken drinking water pipeline flooding Bhokar Market Road since morning causing severe wastage',
        expectedTaluka: 'Bhokar',
      },
    ];

    const createdTickets: Grievance[] = [];

    for (const tc of trilingualCases) {
      // 1. Voice audio intake (with codecs parameter MIME + transcript capture)
      const audioResp = await fetch(`${baseUrl}/intake/audio`, {
        method: 'POST',
        headers: citizenHeaders,
        body: JSON.stringify({
          base64Audio: Buffer.from(`synthetic-pcm-webm-${tc.language}`).toString('base64'),
          mimeType: 'audio/webm;codecs=opus',
          language: tc.language,
          fallbackTranscript: tc.spokenText,
        }),
      });
      assert.equal(audioResp.status, 200);
      const audioData = (await audioResp.json()) as {
        transcript: string;
        draft: IntakeDraftResponse;
      };
      assert.equal(audioData.transcript, tc.spokenText);
      assert.equal(audioData.draft.language, tc.language);
      assert.equal(audioData.draft.taluka, tc.expectedTaluka);
      assert.ok(audioData.draft.proposed_category_id, `Expected category for ${tc.language}`);
      assert.ok(audioData.draft.readback_mr.length > 10);
      assert.ok(audioData.draft.readback_hi.length > 10);
      assert.ok(audioData.draft.readback_en.length > 10);

      // 2. Submit confirmed grievance through Policy Engine + Control Plane
      const submitResp = await fetch(`${baseUrl}/grievances`, {
        method: 'POST',
        headers: {
          ...citizenHeaders,
          'X-Idempotency-Key': `e2e-${tc.language}-${Date.now()}`,
        },
        body: JSON.stringify({
          citizen_name: 'Ananya Deshmukh',
          citizen_contact: '9823099887',
          original_text: audioData.draft.original_text,
          citizen_confirmed:true,
          normalized_english_query: audioData.draft.normalized_english_query,
          ai_summary: audioData.draft.ai_summary,
          language: audioData.draft.language,
          category_id: audioData.draft.proposed_category_id,
          taluka: audioData.draft.taluka,
          locality: audioData.draft.locality,
          landmark: audioData.draft.landmark,
          urgency: audioData.draft.urgency,
          sentiment: audioData.draft.sentiment,
          confidence: audioData.draft.confidence,
        }),
      });
      assert.equal(submitResp.status, 201);
      const created = (await submitResp.json()) as Grievance;
      assert.ok(created.id.startsWith('GRV-'));
      assert.equal(created.taluka, tc.expectedTaluka);
      assert.equal(created.language, tc.language);
      createdTickets.push(created);

      // 3. Citizen timeline + public trace verification
      const timelineResp = await fetch(`${baseUrl}/grievances/${created.id}/timeline`, {
        headers: citizenHeaders,
      });
      assert.equal(timelineResp.status, 200);
      const timelineJson = (await timelineResp.json()) as {
        grievance_id: string;
        timeline: unknown[];
      };
      assert.equal(timelineJson.grievance_id, created.id);
      assert.ok(timelineJson.timeline.length >= 1);

      const traceResp = await fetch(`${baseUrl}/traces/${created.trace_id}`);
      assert.equal(traceResp.status, 200);
      const traceJson = (await traceResp.json()) as {
        trace_id: string;
        decision_evidence_record?: { grievance_id: string } | null;
      };
      assert.equal(traceJson.decision_evidence_record?.grievance_id, created.id);
    }

    // 4. Full lifecycle on the English ticket: Officer resolves -> Citizen disputes -> Officer re-resolves -> Citizen confirms
    const target = createdTickets[2];
    const resolveResp = await fetch(`${baseUrl}/grievances/${target.id}/status`, {
      method: 'PATCH',
      headers: officerHeaders,
      body: JSON.stringify({
        status: 'RESOLVED',
        resolution_notes: 'Field crew repaired Bhokar Market Road water main.',
      }),
    });
    assert.equal(resolveResp.status, 409);
    const complete=(version:number,note:string)=>fetch(`${baseUrl}/grievances/${target.id}/workflow/completion`,{method:'POST',headers:officerHeaders,body:JSON.stringify({version,note})});
    assert.equal((await complete(target.case_version,'Unapproved field note')).status,422);
    const approval=await fetch(`${baseUrl}/approvals/${target.workflow?.approvalId}/approve`,{method:'POST',headers:officerHeaders,body:'{}'});
    assert.equal(approval.status,200);
    const completedResp = await complete(target.case_version+1,'Field crew repaired the water main');
    assert.equal(completedResp.status,200);
    const completed = (await completedResp.json()) as Grievance;
    const completedVersion = completed.case_version;
    // Stale/mismatched version on dispute must be rejected with 409
    const staleDisputeResp = await fetch(`${baseUrl}/grievances/${target.id}/dispute`, {
      method: 'POST',
      headers: citizenHeaders,
      body: JSON.stringify({ reason: 'Stale tab dispute', version: target.case_version }),
    });
    assert.equal(staleDisputeResp.status, 409);

    const disputeResp = await fetch(`${baseUrl}/grievances/${target.id}/dispute`, {
      method: 'POST',
      headers: citizenHeaders,
      body: JSON.stringify({ reason: 'Water still leaking near corner valve', version: completedVersion }),
    });
    assert.equal(disputeResp.status, 200);
    const disputed = (await disputeResp.json()) as Grievance;
    assert.equal(disputed.status, 'REOPENED_DISPUTE');
    assert.equal(disputed.workflow?.level,'Supervisor');

    const reResolveResp = await complete(disputed.case_version,'Valve replaced and pressure tested.');
    assert.equal(reResolveResp.status, 200);
    const reResolved = (await reResolveResp.json()) as Grievance;
    assert.equal(reResolved.status, 'RESOLVED');
    assert.ok(reResolved.workflow?.repairedAt);

    // Stale/mismatched version on confirm-resolution must still be rejected with 409
    const staleConfirmResp = await fetch(`${baseUrl}/grievances/${target.id}/confirm-resolution`, {
      method: 'POST',
      headers: citizenHeaders,
      body: JSON.stringify({ version: disputed.case_version }),
    });
    assert.equal(staleConfirmResp.status, 409);

    // Calling confirm-resolution on an already-closed case is idempotent (backwards-compat)
    const confirmResp = await fetch(`${baseUrl}/grievances/${target.id}/confirm-resolution`, {
      method: 'POST',
      headers: citizenHeaders,
      body: JSON.stringify({ version: reResolved.case_version }),
    });
    assert.equal(confirmResp.status, 200);
    const confirmed = (await confirmResp.json()) as Grievance;
    assert.equal(confirmed.status,'RESOLVED');
    assert.ok(confirmed.resolution_notes?.includes('Valve replaced and pressure tested.'));
  } finally {
    if (savedGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = savedGeminiKey;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Live voice WS enforces auth on upgrade, never passes INCEPTION_API_KEY to Google, and dual-engine rescue preserves fallback provenance', async () => {
  const savedAuth = process.env.NYAYAFLOW_AUTH_REQUIRED;
  const savedGemini = process.env.GEMINI_API_KEY;
  const savedInception = process.env.INCEPTION_API_KEY;
  const savedDeepseek = process.env.DEEPSEEK_API_KEY;
  const savedFetch = globalThis.fetch;

  delete process.env.NYAYAFLOW_AUTH_REQUIRED;
  delete process.env.GEMINI_API_KEY;
  process.env.INCEPTION_API_KEY = 'inception-test-key-1234567890';
  process.env.DEEPSEEK_API_KEY = 'deepseek-test-key-1234567890';

  const srv = http.createServer();
  const ctrl = attachLiveVoiceWebSocket(srv);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));

  try {
    // 1. Provider selection never falls back to INCEPTION_API_KEY for Google Live client
    assert.deepEqual(getLiveVoiceProvider('conversation'), {
      provider: 'gemini-4-live',
      apiKey: null,
    });

    // 2. Unauthenticated WS upgrade must be rejected when auth is required
    const addr = srv.address();
    assert.ok(addr && typeof addr === 'object');
    const wsUrl = `ws://127.0.0.1:${addr.port}/api/v1/live-voice?lang=mr`;

    const unauthStatus = await new Promise<number | null>((resolve) => {
      const ws = new WebSocket(wsUrl);
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? null));
      ws.once('error', () => resolve(401));
    });
    assert.equal(unauthStatus, 401);

    // 3. Authenticated WS upgrade with subprotocol bearer token is accepted and reports missing GEMINI_API_KEY cleanly
    const token = signLocalJwt({
      user_id: 'CIT-WS-01',
      email: 'ws-citizen@example.com',
      full_name: 'WS Citizen',
      role: 'CITIZEN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
    });
    const firstMsg = await new Promise<{ type?: string; message?: string }>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, ['nyayaflow', `bearer.${token}`]);
      ws.once('message', (data) => {
        try {
          resolve(JSON.parse(data.toString()) as { type?: string; message?: string });
        } catch (err) {
          reject(err);
        } finally {
          ws.close();
        }
      });
      ws.once('error', reject);
    });
    assert.equal(firstMsg.type, 'error');
    assert.ok(firstMsg.message?.includes('GEMINI_API_KEY'));

    // 4. Dual-engine partial rescue must mark used_deterministic_fallback=true and provenance in model_used
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  language: 'mr',
                  normalized_english_query: 'Broken streetlight in Vazirabad Nanded',
                  ai_summary: 'Streetlight outage in Vazirabad',
                  proposed_category_id: 'INVALID_CAT',
                  taluka: 'UnknownTaluka',
                  locality: 'Vazirabad',
                  urgency: 'Medium',
                  sentiment: 'Frustrated',
                  missing_fields: [],
                  readback_mr: 'वजीराबाद तक्रार नोंद.',
                  readback_hi: 'वजीराबाद शिकायत दर्ज।',
                  readback_en: 'Vazirabad complaint logged.',
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const rescued = await routeIntakeExtraction({
      text: 'वजीराबाद नांदेड भागात तीन दिवसांपासून स्ट्रीट लाईट बंद आहेत.',
      preferredLanguage: 'mr',
      categories: globalStore.getCategoriesList(),
    });
    assert.equal(rescued.used_deterministic_fallback, true);
    assert.ok(rescued.model_used?.includes('deterministic-rescue'));

    // 5. Sensitive hazard text is always kept local with deterministic-local-fallback
    const localOnly = await routeIntakeExtraction({
      text: 'Live electric wire fallen near school gate in Hadgaon',
      preferredLanguage: 'en',
      categories: globalStore.getCategoriesList(),
    });
    assert.equal(localOnly.used_deterministic_fallback, true);
    assert.equal(localOnly.model_used, 'deterministic-local-fallback');
  } finally {
    ctrl.closeAll();
    globalThis.fetch = savedFetch;
    if (savedAuth !== undefined) process.env.NYAYAFLOW_AUTH_REQUIRED = savedAuth;
    else delete process.env.NYAYAFLOW_AUTH_REQUIRED;
    if (savedGemini !== undefined) process.env.GEMINI_API_KEY = savedGemini;
    else delete process.env.GEMINI_API_KEY;
    if (savedInception !== undefined) process.env.INCEPTION_API_KEY = savedInception;
    else delete process.env.INCEPTION_API_KEY;
    if (savedDeepseek !== undefined) process.env.DEEPSEEK_API_KEY = savedDeepseek;
    else delete process.env.DEEPSEEK_API_KEY;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
