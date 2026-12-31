import test from 'node:test';
import assert from 'node:assert/strict';
import { NyayaFlowStore } from '../db/store.ts';
import { disputeAndReopenGrievance, runGrievancePipeline } from '../agents/pipeline.ts';
import { computeDisputeLearningSignal } from '../agents/disputeMemory.ts';
import { runCounterfactualReplay } from './counterfactualReplay.ts';
import { computePriority } from './priorityEngine.ts';

test('Policy Time-Machine replays routine ticket under Monsoon v2.1 & Election MCC v2.1 with 0 LLM calls and new SHA-256 hash', async () => {
  const store = new NyayaFlowStore();
  const routine = await runGrievancePipeline(store, {
    citizen_session_id: 'CIT-CF-01',
    citizen_name: 'Prakash Shinde',
    citizen_contact: '9822110099',
    original_text: 'वजीराबाद मध्ये पथदिवे बंद आहेत.',
    normalized_english_query: 'Streetlights not working in Vazirabad Nanded',
    ai_summary: 'Streetlight outage in Vazirabad, Nanded.',
    language: 'mr',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Frustrated',
    confidence: 0.94,
  });

  const cat = store.categories.get('C009') ?? null;
  assert.ok(cat);

  const monsoon = runCounterfactualReplay({
    grievance: routine,
    category: cat,
    currentAutonomyMode: 'GUARDED',
    profileId: 'MONSOON_EMERGENCY_V2',
  });

  assert.equal(monsoon.llm_calls, 0);
  assert.equal(monsoon.baseline.policy_decision, 'ALLOW');
  assert.equal(monsoon.counterfactual.policy_decision, 'ASK');
  assert.equal(monsoon.counterfactual.sensitive, true);
  assert.equal(monsoon.counterfactual.sla_days, 1);
  assert.equal(monsoon.counterfactual.priority_band, 'P1');
  assert.equal(monsoon.verdict_changed, true);
  assert.equal(monsoon.hash_changed, true);
  assert.notEqual(monsoon.baseline.payload_hash, monsoon.counterfactual.payload_hash);

  const election = runCounterfactualReplay({
    grievance: routine,
    category: cat,
    currentAutonomyMode: 'GUARDED',
    profileId: 'ELECTION_MCC_V2',
  });

  assert.equal(election.llm_calls, 0);
  assert.equal(election.counterfactual.policy_decision, 'ASK');
  assert.equal(election.counterfactual.identity_hiding, true);
  assert.equal(election.counterfactual.autonomy_mode, 'ASK_ALWAYS');
  assert.equal(election.hash_changed, true);
});

test('Closed-Loop Citizen Dispute elevates priority and immediately warns officers on sibling tickets in same taluka/category', async () => {
  const store = new NyayaFlowStore();
  const g1 = await runGrievancePipeline(store, {
    citizen_session_id: 'CIT-LOOP-A',
    citizen_name: 'Sunita Deshmukh',
    citizen_contact: '9822334455',
    original_text: 'वजीराबाद मध्ये पथदिवे बंद आहेत.',
    normalized_english_query: 'Streetlight not working near Vazirabad bus stop Nanded',
    ai_summary: 'Streetlight outage near Vazirabad bus stop.',
    language: 'mr',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Low',
    sentiment: 'Neutral',
    confidence: 0.93,
  });
  const g2 = await runGrievancePipeline(store, {
    citizen_session_id: 'CIT-LOOP-B',
    citizen_name: 'Ajay Pawar',
    citizen_contact: '9822334466',
    original_text: 'वजीराबाद मुख्य चौकात लाईट बंद आहे.',
    normalized_english_query: 'Streetlight outage at Vazirabad main square Nanded',
    ai_summary: 'Second streetlight outage in Vazirabad, Nanded.',
    language: 'mr',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Frustrated',
    confidence: 0.91,
  });

  // This unit test starts at the dispute boundary. Independent confirmation is exercised via HTTP.
  for (const g of [g1,g2]) {g.status='RESOLVED';g.resolution_actor='OFFICER';g.ai_auto_closed=false;}
  assert.equal(g1.status, 'RESOLVED');
  assert.equal(g1.priority_band, 'P3');

  const reopened = disputeAndReopenGrievance(store, g1.id, 'Light is still off tonight');
  assert.ok(reopened);
  assert.equal(reopened.status, 'REOPENED_DISPUTE');
  assert.equal(reopened.ai_auto_closed, false);
  // Priority elevated from P3 -> P2
  assert.equal(reopened.priority_band, 'P2');

  // Sibling ticket g2 immediately carries the closed-loop dispute learning caution
  const refreshedSibling = store.grievances.get(g2.id);
  assert.ok(refreshedSibling?.copilot_draft?.dispute_learning);
  assert.equal(refreshedSibling.copilot_draft.dispute_learning.should_warn, true);
  assert.equal(refreshedSibling.copilot_draft.dispute_learning.live_disputes_count, 1);
  assert.equal(refreshedSibling.copilot_draft.dispute_learning.live_dispute_rate_pct, 50);

  const signal = computeDisputeLearningSignal({
    categoryId: 'C009',
    taluka: 'Nanded',
    grievances: Array.from(store.grievances.values()),
    caseHistory: store.caseHistory,
  });
  assert.ok(signal && signal.should_warn);
});

test('Holistic Severity & Impact Prioritization ranks a single critical live-wire school hazard above multiple minor cosmetic tickets', () => {
  const store = new NyayaFlowStore();
  const wireCat = store.categories.get('C010') ?? null;
  const minorCat = store.categories.get('C002') ?? null;

  const singleHazard = computePriority({
    text: 'Exposed live wire sparking right outside Zilla Parishad school gate',
    urgency: 'Immediate',
    category: wireCat,
    distinctCitizensInIncident: 1,
  });

  const manyMinor = computePriority({
    text: 'Minor uneven paver tiles on footpath',
    urgency: 'Low',
    category: minorCat,
    distinctCitizensInIncident: 10,
  });

  assert.equal(singleHazard.band, 'P1');
  assert.ok(singleHazard.hazard_cues.length >= 2);
  assert.ok(singleHazard.total_score > manyMinor.total_score);
});
