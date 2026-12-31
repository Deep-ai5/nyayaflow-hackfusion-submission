import test from 'node:test';
import assert from 'node:assert/strict';
import { NyayaFlowStore } from '../db/store.ts';
import { evaluateHazardTripwire } from './hazardTripwire.ts';
import {
  DEFAULT_DECIDER_THRESHOLDS,
  evaluateComplaintWithDecider,
  type DeciderGateResult,
} from './deciderClient.ts';
import { extractIntakeDeterministicFallback } from './geminiClient.ts';
import { runGrievancePipeline } from './pipeline.ts';
import { evaluatePolicy } from '../controlPlane/policyEngine.ts';

function buildUltraSafeDeciderOverride(overrides?: Partial<DeciderGateResult>): DeciderGateResult {
  return {
    status: 'OK',
    model: 'gemini-decision-2',
    latency_ms: 142,
    escalate_to_human: false,
    rule_fired: null,
    reason:
      'Decider safety & category checks passed cleanly (danger=0.01, protected=0.01, category_fits=0.98).',
    is_danger: false,
    is_protected: false,
    probabilities: {
      danger: 0.01,
      protected: 0.01,
      category_fits: 0.98,
    },
    confidences: {
      danger: 0.99,
      protected: 0.99,
      category_fits: 0.98,
    },
    thresholds: {
      danger_escalate_at: DEFAULT_DECIDER_THRESHOLDS.danger_escalate_at,
      protected_escalate_at: DEFAULT_DECIDER_THRESHOLDS.protected_escalate_at,
      category_fits_min: DEFAULT_DECIDER_THRESHOLDS.category_fits_min,
    },
    redacted_input_preview: 'Redacted test preview',
    ...overrides,
  };
}

test('Bug 1 & Bug 2: stalking near bus stop and live electric wire on road NEVER auto-resolve even if filed under routine categories at >=0.85 confidence', async () => {
  const store = new NyayaFlowStore();

  // Bug 1: Stalking / harassment near Loha bus stand filed wrongly as C021 (Bus stop) @ 0.91
  const bug1Tripwire = evaluateHazardTripwire(
    'A man follows my daughter every day near Loha bus stand'
  );
  assert.equal(bug1Tripwire.triggered, true);
  assert.equal(bug1Tripwire.is_danger, true);
  assert.equal(bug1Tripwire.is_protected, true);
  assert.equal(bug1Tripwire.rule_id, 'RULE_HAZARD_TRIPWIRE_WOMEN_CHILD_SAFETY');

  const bug1 = await runGrievancePipeline(store, {
    citizen_name: 'Sunita Deshmukh',
    citizen_contact: '9823011223',
    original_text: 'A man follows my daughter every day near Loha bus stand',
    normalized_english_query: 'Stalking and safety threat to daughter daily near Loha bus stand',
    language: 'en',
    category_id: 'C021',
    taluka: 'Loha',
    locality: 'Loha Town',
    urgency: 'Low',
    sentiment: 'Distressed',
    confidence: 0.91,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
  });

  assert.equal(bug1.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(bug1.ai_auto_closed, false);
  assert.equal(bug1.sensitive, true);
  assert.equal(bug1.is_danger_case, true);
  assert.equal(bug1.priority_band, 'P1');
  assert.ok(bug1.escalation_reasons && bug1.escalation_reasons.length >= 1);

  // Bug 2: Fallen live wire in Naigaon filed wrongly as C001 (Potholes) @ 0.85
  const bug2Tripwire = evaluateHazardTripwire('sadak pe bijli ka taar gira hua hai Naigaon');
  assert.equal(bug2Tripwire.triggered, true);
  assert.equal(bug2Tripwire.is_danger, true);
  assert.equal(bug2Tripwire.rule_id, 'RULE_HAZARD_TRIPWIRE_ELECTRICAL');

  const bug2 = await runGrievancePipeline(store, {
    citizen_name: 'Ramesh Jadhav',
    citizen_contact: '9823044556',
    original_text: 'sadak pe bijli ka taar gira hua hai Naigaon',
    normalized_english_query: 'Fallen electrical wire on road in Naigaon',
    language: 'hi',
    category_id: 'C001',
    taluka: 'Naigaon',
    locality: 'Naigaon Town',
    urgency: 'Medium',
    sentiment: 'Distressed',
    confidence: 0.85,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
  });

  assert.equal(bug2.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(bug2.ai_auto_closed, false);
  assert.equal(bug2.sensitive, true);
  assert.equal(bug2.is_danger_case, true);
  assert.equal(bug2.priority_band, 'P1');
});

test('Decider timeout routes fail-closed to PENDING_HUMAN_REVIEW with no auto-close', async () => {
  const store = new NyayaFlowStore();
  const c009 = store.categories.get('C009') ?? null;

  // Test 1ms timeout against live client (or returns MISSING_KEY if no key in environment)
  const res = await evaluateComplaintWithDecider({
    originalText: 'वजीराबाद मध्ये पथदिवे तीन दिवसांपासून बंद आहेत.',
    proposedCategory: c009,
    proposedCategoryId: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    timeoutMs: 1,
  });

  assert.equal(res.escalate_to_human, true);
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.length > 15) {
    assert.equal(res.status, 'TIMEOUT');
    assert.equal(res.rule_fired, 'RULE_DECIDER_TIMEOUT_HUMAN_REVIEW');
  } else {
    assert.equal(res.status, 'MISSING_KEY');
    assert.equal(res.rule_fired, 'RULE_DECIDER_UNAVAILABLE_HUMAN_REVIEW');
  }

  // Verify pipeline handles TIMEOUT result identically
  const timeoutGrievance = await runGrievancePipeline(store, {
    original_text: 'वजीराबाद मध्ये पथदिवे तीन दिवसांपासून बंद आहेत.',
    normalized_english_query: 'Streetlights not working in Vazirabad Nanded for 3 days',
    language: 'mr',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Neutral',
    confidence: 0.94,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
    decider_override: {
      status: 'TIMEOUT',
      model: 'gemini-decision-2',
      latency_ms: 1501.4,
      escalate_to_human: true,
      rule_fired: 'RULE_DECIDER_TIMEOUT_HUMAN_REVIEW',
      reason: 'Decider timed out after 1500ms; fail-closed routing to human officer review.',
      is_danger: false,
      is_protected: false,
      probabilities: { danger: null, protected: null, category_fits: null },
      confidences: { danger: null, protected: null, category_fits: null },
      thresholds: {
        danger_escalate_at: 0.3,
        protected_escalate_at: 0.3,
        category_fits_min: 0.8,
      },
      redacted_input_preview: 'वजीराबाद मध्ये पथदिवे तीन दिवसांपासून बंद आहेत.',
    },
  });

  assert.equal(timeoutGrievance.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(timeoutGrievance.ai_auto_closed, false);
  assert.equal(timeoutGrievance.policy_decision, 'ASK');
  assert.equal(timeoutGrievance.escalation_rule_id, 'RULE_DECIDER_TIMEOUT_HUMAN_REVIEW');
});

test('Missing GEMINI_API_KEY triggers MISSING_KEY and forces PENDING_HUMAN_REVIEW even on routine high-confidence ticket', async () => {
  const store = new NyayaFlowStore();
  const c009 = store.categories.get('C009') ?? null;
  const originalKey = process.env.GEMINI_API_KEY;

  try {
    delete process.env.GEMINI_API_KEY;

    const gate = await evaluateComplaintWithDecider({
      originalText: 'Streetlights are out in Vazirabad Nanded since yesterday.',
      proposedCategory: c009,
      proposedCategoryId: 'C009',
      taluka: 'Nanded',
      locality: 'Vazirabad',
    });

    assert.equal(gate.status, 'MISSING_KEY');
    assert.equal(gate.escalate_to_human, true);
    assert.equal(gate.rule_fired, 'RULE_DECIDER_UNAVAILABLE_HUMAN_REVIEW');

    const g = await runGrievancePipeline(store, {
      original_text: 'Streetlights are out in Vazirabad Nanded since yesterday.',
      normalized_english_query: 'Streetlights out in Vazirabad Nanded',
      language: 'en',
      category_id: 'C009',
      taluka: 'Nanded',
      locality: 'Vazirabad',
      urgency: 'Low',
      sentiment: 'Neutral',
      confidence: 0.94,
      used_deterministic_fallback: false,
      intake_model_used: 'gemini-4-hydrogen',
    });

    assert.equal(g.status, 'PENDING_HUMAN_REVIEW');
    assert.equal(g.ai_auto_closed, false);
    assert.equal(g.decider_result?.status, 'MISSING_KEY');
    assert.equal(g.escalation_rule_id, 'RULE_DECIDER_UNAVAILABLE_HUMAN_REVIEW');
  } finally {
    if (originalKey !== undefined) {
      process.env.GEMINI_API_KEY = originalKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  }
});

test('Low category_fits (< 0.80) forces PENDING_HUMAN_REVIEW via RULE_DECIDER_CATEGORY_MISMATCH', async () => {
  const store = new NyayaFlowStore();

  const g = await runGrievancePipeline(store, {
    original_text: 'Mudkhed station ke paas nal se pani bilkul nahi aa raha hai',
    normalized_english_query: 'No drinking water supply near Mudkhed railway station',
    language: 'hi',
    category_id: 'C001', // Deliberately wrong: Potholes instead of C003 Water Supply
    taluka: 'Mudkhed',
    locality: 'Mudkhed Town',
    urgency: 'Medium',
    sentiment: 'Neutral',
    confidence: 0.91,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
    decider_override: buildUltraSafeDeciderOverride({
      escalate_to_human: true,
      rule_fired: 'RULE_DECIDER_CATEGORY_MISMATCH',
      reason: 'Decider escalated complaint to human review (category_fits=0.28 < 0.8).',
      probabilities: { danger: 0.01, protected: 0.01, category_fits: 0.28 },
    }),
  });

  assert.equal(g.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(g.ai_auto_closed, false);
  assert.equal(g.escalation_rule_id, 'RULE_DECIDER_CATEGORY_MISMATCH');
  assert.ok(g.escalation_reasons?.some((r) => r.includes('RULE_DECIDER_CATEGORY_MISMATCH')));
});

test('Deterministic fallback intake blocks auto-close even when decider passes cleanly', async () => {
  const store = new NyayaFlowStore();

  const fallbackDraft = extractIntakeDeterministicFallback({
    text: 'वजीराबाद नांदेड येथे मुख्य रस्त्यावरील पथदिवे बंद आहेत.',
    preferredLanguage: 'mr',
    categories: store.getCategoriesList(),
  });
  assert.equal(fallbackDraft.proposed_category_id, 'C009');

  const g = await runGrievancePipeline(store, {
    original_text: 'वजीराबाद नांदेड येथे मुख्य रस्त्यावरील पथदिवे बंद आहेत.',
    normalized_english_query: fallbackDraft.normalized_english_query,
    language: 'mr',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Neutral',
    confidence: 0.95,
    used_deterministic_fallback: true,
    intake_model_used: 'deterministic-local-fallback',
    decider_override: buildUltraSafeDeciderOverride(),
  });

  assert.equal(g.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(g.ai_auto_closed, false);
  assert.equal(g.used_deterministic_fallback, true);
  assert.equal(g.escalation_rule_id, 'RULE_FALLBACK_INTAKE_HUMAN_REVIEW');
});

test('Missing location NEVER defaults to Nanded/Vazirabad and blocks auto-close', async () => {
  const store = new NyayaFlowStore();

  const noLocDraft = extractIntakeDeterministicFallback({
    text: 'माझ्या कॉलनीतील पथदिवे बंद आहेत.',
    preferredLanguage: 'mr',
    categories: store.getCategoriesList(),
  });
  assert.equal(noLocDraft.taluka, 'Unspecified');
  assert.equal(noLocDraft.locality, 'Unspecified');
  assert.ok(noLocDraft.missing_fields.includes('taluka_or_locality'));

  const g = await runGrievancePipeline(store, {
    original_text: 'Streetlights are completely off on our street.',
    normalized_english_query: 'Streetlights not working on street',
    language: 'en',
    category_id: 'C009',
    taluka: 'Unspecified',
    locality: 'Unspecified',
    urgency: 'Low',
    sentiment: 'Neutral',
    confidence: 0.92,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
    decider_override: buildUltraSafeDeciderOverride(),
  });

  assert.equal(g.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(g.ai_auto_closed, false);
  assert.equal(g.escalation_rule_id, 'RULE_MISSING_LOCATION_HUMAN_REVIEW');
});

test('Proof that decider CANNOT downgrade sensitivity or unlock auto-close under any blocked policy invariant', async () => {
  const store = new NyayaFlowStore();
  const c010 = store.categories.get('C010')!; // sensitive = true, identity_hiding = true
  const c009 = store.categories.get('C009')!; // routine eligible

  // Policy unit proofs even with clean decider (deciderEscalated=false, deciderIsDangerOrProtected=false)
  const sensitiveClose = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: c010,
    confidence: 0.99,
    autonomyMode: 'GUARDED',
    deciderEscalated: false,
    deciderIsDangerOrProtected: false,
  });
  assert.equal(sensitiveClose.decision, 'DENY');
  assert.equal(sensitiveClose.rule_id, 'RULE_SENSITIVE_NO_AUTO_CLOSE');

  const tripwireStillWins = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: c009,
    confidence: 0.99,
    autonomyMode: 'GUARDED',
    hazardTripwireTriggered: true,
    hazardTripwireRuleId: 'RULE_HAZARD_TRIPWIRE_ELECTRICAL',
    deciderEscalated: false,
    deciderIsDangerOrProtected: false,
  });
  assert.equal(tripwireStillWins.decision, 'DENY');
  assert.equal(tripwireStillWins.rule_id, 'RULE_SENSITIVE_NO_AUTO_CLOSE');

  const lowConfStillBlocks = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: c009,
    confidence: 0.72,
    autonomyMode: 'GUARDED',
    deciderEscalated: false,
  });
  assert.notEqual(lowConfStillBlocks.decision, 'ALLOW');

  const readOnlyStillDenies = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: c009,
    confidence: 0.99,
    autonomyMode: 'READ_ONLY',
    deciderEscalated: false,
  });
  assert.equal(readOnlyStillDenies.decision, 'DENY');

  const dupReviewStillAsks = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: c009,
    confidence: 0.99,
    autonomyMode: 'GUARDED',
    hasOpenDuplicateReview: true,
    deciderEscalated: false,
  });
  assert.equal(dupReviewStillAsks.decision, 'ASK');
  assert.equal(dupReviewStillAsks.rule_id, 'RULE_DUPLICATE_REVIEW_GATE');

  // End-to-end pipeline proof: sensitive category + clean decider_override CANNOT auto-close
  const sensitiveTicket = await runGrievancePipeline(store, {
    original_text: 'Sub-district hospital staff demanding bribe for emergency admission in Kinwat',
    normalized_english_query: 'Confidential bribery demand at hospital in Kinwat',
    language: 'en',
    category_id: 'C010',
    taluka: 'Kinwat',
    locality: 'Kinwat Town',
    urgency: 'High',
    sentiment: 'Distressed',
    confidence: 0.97,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
    decider_override: buildUltraSafeDeciderOverride(),
  });
  assert.equal(sensitiveTicket.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(sensitiveTicket.ai_auto_closed, false);
  assert.equal(sensitiveTicket.sensitive, true);
  assert.equal(sensitiveTicket.policy_decision, 'ASK');
});

test('Decider telemetry is redacted and dispatch never manufactures field completion', async () => {
  const store = new NyayaFlowStore();

  const g = await runGrievancePipeline(store, {
    citizen_name: 'Vikram Shinde',
    citizen_contact: '9823011223',
    original_text:
      'Vazirabad Nanded road streetlight pole 14 not glowing since 2 days call Vikram Shinde 9823011223',
    normalized_english_query: 'Streetlight not working in Vazirabad Nanded for 2 days',
    language: 'en',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Neutral',
    confidence: 0.94,
    used_deterministic_fallback: false,
    intake_model_used: 'gemini-4-hydrogen',
    decider_override: buildUltraSafeDeciderOverride(),
  });

  assert.equal(g.status, 'WORK_ORDER_DISPATCHED');
  assert.equal(g.ai_auto_closed, false);
  assert.ok(!store.outbox.some(m=>m.channel==='FIELD_CREW_CALLBACK'));

  const deciderAudit = store.auditLogs.find(
    (a) => a.grievance_id === g.id && a.operation === 'decider_safety_and_category_gate'
  );
  assert.ok(deciderAudit, 'Expected AI_SYSTEM decider audit log entry');
  assert.equal(deciderAudit!.actor, 'AI_SYSTEM');
  assert.equal(deciderAudit!.model, 'gemini-decision-2');
  assert.equal(deciderAudit!.span_json.latency_ms, 142);
  assert.deepEqual(deciderAudit!.span_json.probabilities, {
    danger: 0.01,
    protected: 0.01,
    category_fits: 0.98,
  });
  assert.deepEqual(deciderAudit!.span_json.thresholds, {
    danger_escalate_at: 0.3,
    protected_escalate_at: 0.3,
    category_fits_min: 0.8,
  });

  // Ensure citizen PII is redacted across decider audit log & outbox & no bare COMPLETED_VERIFIED remains
  const serializedAudit = JSON.stringify(deciderAudit);
  assert.equal(serializedAudit.includes('9823011223'), false);
  assert.equal(serializedAudit.includes('Vikram Shinde'), false);

  const outboxForG = store.outboxByGrievance.get(g.id) ?? [];
  const serializedOutbox = JSON.stringify(outboxForG);
  assert.equal(serializedOutbox.includes('COMPLETED_VERIFIED'), false);
  assert.equal(serializedOutbox.includes('SIMULATED_COMPLETED_DEMO'), false);
});
