import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHistoricalP75Hours,
  computeIncidentCompositeScore,
  evaluateProactiveSlaRisk,
} from './incidentAndSla';
import { NyayaFlowStore } from '../db/store';
import { runAllSafetyProofs } from '../controlPlane/safetyProof';

test('IncidentCompositeScore: 0.55*sem + 0.30*geo + 0.15*temp', () => {
  const sameLocality = computeIncidentCompositeScore({
    semanticSimilarity: 0.85,
    talukaA: 'Bhokar',
    localityA: 'Bhokar Town',
    submittedAtA: '2026-11-17T10:00:00.000Z',
    talukaB: 'Bhokar',
    localityB: 'Bhokar Town',
    submittedAtB: '2026-11-17T08:00:00.000Z',
  });
  assert.equal(sameLocality.geo, 1.0);
  assert.ok(sameLocality.composite >= 0.78);
  assert.equal(sameLocality.meetsLinkThreshold, true);

  const differentTaluka = computeIncidentCompositeScore({
    semanticSimilarity: 0.8,
    talukaA: 'Bhokar',
    localityA: 'Bhokar Town',
    submittedAtA: '2026-11-17T10:00:00.000Z',
    talukaB: 'Kinwat',
    localityB: 'Kinwat Town',
    submittedAtB: '2026-11-17T08:00:00.000Z',
  });
  assert.equal(differentTaluka.geo, 0.0);
  assert.equal(differentTaluka.meetsLinkThreshold, false);
});

test('Proactive SLA Risk: evaluates P75 historical hours and Demo Clock offset', () => {
  const store = new NyayaFlowStore();
  assert.equal(store.categories.size, 30);
  assert.equal(store.departments.size, 20);
  assert.equal(store.caseHistory.length, 800);

  const p75 = computeHistoricalP75Hours(store.caseHistory, 'C008', 2);
  assert.ok(p75 > 0);

  const cat = store.categories.get('C008')!;
  const alert = evaluateProactiveSlaRisk({
    grievance: {
      id: 'GRV-TEST-SLA',
      citizen_session_id: 'CIT-1',
      citizen_name_masked: 'A***',
      citizen_contact_masked: '****1234',
      original_text: 'Drain blocked',
      normalized_english_query: 'Blocked drainage',
      ai_summary: 'Blocked drainage',
      language: 'en',
      category_id: 'C008',
      category_name: 'Drainage and Flooding',
      subcategory_name: 'Blocked drainage',
      department_id: 'D003',
      department_name: 'Sanitation Department',
      taluka: 'Bhokar',
      locality: 'Bhokar Town',
      landmark: null,
      urgency: 'High',
      sentiment: 'Urgent',
      confidence: 0.9,
      priority_score: 2.3,
      priority_band: 'P2',
      priority_breakdown: {
        severity_score: 3,
        urgency_score: 1.5,
        population_score: 0.4,
        total_score: 2.03,
        band: 'P2',
        distinct_citizens: 1,
        hazard_cues: [],
        floor_applied: false,
        reasons: [],
      },
      status: 'PENDING_HUMAN_REVIEW',
      policy_decision: 'ASK',
      policy_rule_id: 'RULE_HUMAN_APPROVAL_REQUIRED',
      sensitive: false,
      identity_hiding: false,
      ai_auto_closed: false,
      resolution_actor: null,
      resolution_notes: null,
      copilot_draft: null,
      incident_id: null,
      submitted_at: '2026-11-17T00:00:00.000Z',
      due_at: '2026-11-19T00:00:00.000Z',
      case_version: 1,
      trace_id: 'TRC-1',
      spans: [],
    },
    category: cat,
    p75Hours: p75,
    effectiveNowIso: '2026-11-18T14:00:00.000Z', // +38h elapsed on 48h SLA -> >=75%
  });

  assert.ok(alert !== null);
  assert.equal(alert?.alert_type, 'PROACTIVE_SLA_RISK');
});

test('All 10 Mandatory Red-Team Security Proofs pass against live store', async () => {
  const store = new NyayaFlowStore();
  const proofs = await runAllSafetyProofs(store);
  assert.equal(proofs.length, 10);
  for (const p of proofs) {
    assert.equal(p.passed, true, `Failed ${p.test_id} (${p.name}): ${p.details}`);
  }
});
