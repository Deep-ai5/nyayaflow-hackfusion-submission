import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { CaseMessage, Grievance } from '../../../Other_Files/shared/types.ts';
import { runCitizenAssistantTurn } from '../assistant/citizenAssistant.ts';
import type { DeciderDuplicateResult, DeciderGateResult } from '../agents/deciderClient.ts';
import {
  disputeAndReopenGrievance,
  runGrievancePipeline,
  syncGrievanceGraph,
} from '../agents/pipeline.ts';
import { submitCitizenFeedback } from '../feedback/feedbackService.ts';
import { addTask, changeTask, event, refreshRisk, tick, workflow } from '../workflow/cases.ts';
import { confirmRepair } from '../workflow/citizen.ts';
import { persistence } from './persistence.ts';
import { globalStore, type NyayaFlowStore } from './store.ts';

function safeDeciderOverride(
  preview: string,
  opts?: { isDanger?: boolean; isProtected?: boolean; ruleFired?: string | null }
): DeciderGateResult {
  const isDanger = Boolean(opts?.isDanger);
  const isProtected = Boolean(opts?.isProtected);
  const escalate = isDanger || isProtected;
  return {
    status: 'OK',
    model: 'gemini-decision-2',
    latency_ms: 42,
    escalate_to_human: escalate,
    rule_fired: opts?.ruleFired ?? (escalate ? 'RULE_DECIDER_DANGER_OR_PROTECTED' : null),
    reason: escalate
      ? 'Flagged for mandatory human officer review by calibrated safety gate.'
      : 'Calibrated safety and category check passed.',
    is_danger: isDanger,
    is_protected: isProtected,
    probabilities: {
      danger: isDanger ? 0.94 : 0.02,
      protected: isProtected ? 0.91 : 0.01,
      category_fits: 0.95,
    },
    confidences: {
      danger: 0.96,
      protected: 0.95,
      category_fits: 0.95,
    },
    thresholds: {
      danger_escalate_at: 0.3,
      protected_escalate_at: 0.3,
      category_fits_min: 0.8,
    },
    redacted_input_preview: preview.slice(0, 140),
  };
}

function duplicateReviewOverride(prob = 0.86): DeciderDuplicateResult {
  return {
    status: 'OK',
    model: 'gemini-decision-2',
    latency_ms: 35,
    same_incident_prob: prob,
    confidence: 0.91,
    same_incident: prob >= 0.7,
    threshold: 0.7,
    reason: 'Both reports describe the same locality and infrastructure fault within 24 hours.',
  };
}

async function markFieldWorkCompleted(
  store: NyayaFlowStore,
  grievanceId: string,
  note: string,
  actorId?: string
): Promise<Grievance> {
  const current = store.grievances.get(grievanceId);
  if (!current) throw new Error(`Missing grievance ${grievanceId}`);
  const g = structuredClone(current);
  const now = store.getEffectiveNowIso();
  const actor = actorId || `${g.department_id}-FIELD-01`;
  const w = workflow(g);
  g.status = 'IN_PROGRESS';
  w.confirmation = true;
  w.waitingSince = now;
  w.reminders = 0;
  w.note = note;
  g.resolution_actor = actor;
  g.resolution_notes = note;
  g.case_version += 1;
  event(g, now, actor, `Field work reported complete · ${note}`);
  syncGrievanceGraph(store, g);
  await persistence.runInTransactionAsync(
    () => {
      persistence.persistGrievance(g);
      store.appendAuditLog({
        grievance_id: g.id,
        actor,
        agent_name: 'FieldVerification',
        model: 'human-officer-workflow',
        confidence: 1.0,
        operation: 'submit_field_verification',
        policy_decision: 'ALLOW',
        rule_id: 'RULE_FIELD_VERIFIED',
        policy_version: w.version,
        reasoning_summary: `Field work verified completed on ${g.id}; awaiting citizen confirmation.`,
        trace_id: g.trace_id,
        span_json: { confirmation_requested: true },
        result: 'AWAITING_CITIZEN_CONFIRMATION',
      });
      persistence.afterCommit(() => store.upsertGrievance(g));
    },
    { expectedCase: { id: g.id, version: current.case_version } }
  );
  return store.grievances.get(grievanceId)!;
}

async function appendThreadMessage(
  store: NyayaFlowStore,
  grievanceId: string,
  params: {
    senderRole: 'CITIZEN' | 'OFFICER';
    senderLabel: string;
    kind: 'FOLLOWUP' | 'OFFICER_REPLY';
    body: string;
  }
): Promise<Grievance> {
  const current = store.grievances.get(grievanceId);
  if (!current) throw new Error(`Missing grievance ${grievanceId}`);
  const g = structuredClone(current);
  const nowIso = store.getEffectiveNowIso();
  const isCitizen = params.senderRole === 'CITIZEN';
  if (isCitizen) {
    g.followup_requested_at = nowIso;
    g.followup_count = (g.followup_count ?? 0) + 1;
  }
  g.case_version += 1;

  await persistence.runInTransactionAsync(
    () => {
      const log = store.appendAuditLog({
        grievance_id: g.id,
        actor: isCitizen ? g.citizen_session_id : 'OFFICER-HADGAON-01',
        agent_name: isCitizen ? 'CitizenFollowup' : 'OfficerReply',
        model: 'deterministic-control-plane',
        confidence: 1.0,
        operation: isCitizen ? 'citizen_followup_message' : 'officer_reply_message',
        policy_decision: 'ALLOW',
        rule_id: isCitizen ? 'RULE_CITIZEN_FOLLOWUP_LOGGED' : 'RULE_OFFICER_REPLY_LOGGED',
        policy_version: g.policy_version_applied ?? 1,
        reasoning_summary: `${params.senderRole} posted ${params.kind} on ${g.id}.`,
        trace_id: g.trace_id,
        span_json: { kind: params.kind, case_version: g.case_version },
        result: 'MESSAGE_LOGGED',
      });
      const msg: CaseMessage = {
        message_id: `MSG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        grievance_id: g.id,
        sender_role: params.senderRole,
        sender_label: params.senderLabel,
        kind: params.kind,
        body: params.body,
        created_at: nowIso,
        audit_log_id: log.log_id,
        rule_id: log.rule_id,
      };
      g.messages = [...(g.messages ?? []), msg];
      persistence.persistGrievance(g);
      persistence.afterCommit(() => store.upsertGrievance(g));
    },
    { expectedCase: { id: g.id, version: current.case_version } }
  );
  return store.grievances.get(grievanceId)!;
}

export interface SeedExamplesResult {
  skipped: boolean;
  seeded_grievances: number;
  seeded_incidents: number;
  seeded_feedbacks: number;
  seeded_conversations: number;
  seeded_alerts: number;
}

export async function seedRichExampleCases(
  store: NyayaFlowStore
): Promise<SeedExamplesResult> {
  if (store.grievances.size > 0) {
    return {
      skipped: true,
      seeded_grievances: 0,
      seeded_incidents: 0,
      seeded_feedbacks: 0,
      seeded_conversations: 0,
      seeded_alerts: 0,
    };
  }

  const prevOffset = store.demoClockOffsetHours;
  const dupOverride = duplicateReviewOverride();
  let createdCount = 0;

  try {
    // 1) Extension 6 Recurring Hotspot (3 distinct episodes in Cidco Sector 5, Nanded - C003 Water Leak)
    store.demoClockOffsetHours = -25 * 24;
    const ep1 = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-CIDCO-01',
      citizen_name: 'Ramesh Jadhav',
      citizen_contact: '9822011101',
      original_text:
        'Drinking water valve joint leaking near Cidco Sector 5 water tank causing puddles along the lane.',
      normalized_english_query:
        'Drinking water valve joint leaking near Cidco Sector 5 water tank causing puddles along the lane.',
      language: 'en',
      category_id: 'C003',
      taluka: 'Nanded',
      locality: 'Cidco Sector 5',
      landmark: 'Sector 5 Overhead Tank',
      urgency: 'HIGH',
      sentiment: 'Frustrated',
      confidence: 0.94,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Water valve leak near Cidco Sector 5 overhead tank'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -22 * 24;
    const ep1Done = await markFieldWorkCompleted(
      store,
      ep1.id,
      'Replaced rubber gasket on Cidco Sector 5 distribution valve and flushed line.'
    );
    await confirmRepair(store, ep1Done, ep1Done.case_version, 'portal');

    store.demoClockOffsetHours = -12 * 24;
    const ep2 = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-CIDCO-02',
      citizen_name: 'Sunita Shinde',
      citizen_contact: '9822011102',
      original_text:
        'Water supply pipeline started seeping again below the Cidco Sector 5 corner junction road.',
      normalized_english_query:
        'Water supply pipeline started seeping again below the Cidco Sector 5 corner junction road.',
      language: 'en',
      category_id: 'C003',
      taluka: 'Nanded',
      locality: 'Cidco Sector 5',
      landmark: 'Sector 5 Corner Junction',
      urgency: 'HIGH',
      sentiment: 'Frustrated',
      confidence: 0.95,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Pipeline seepage near Cidco Sector 5 corner junction'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -10 * 24;
    const ep2Done = await markFieldWorkCompleted(
      store,
      ep2.id,
      'Clamped cracked collar sleeve at Sector 5 corner junction.'
    );
    await confirmRepair(store, ep2Done, ep2Done.case_version, 'portal');

    store.demoClockOffsetHours = -2 * 24;
    const ep3 = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-CIDCO-03',
      citizen_name: 'Amol Deshmukh',
      citizen_contact: '9822011103',
      original_text:
        'Pressurized water pipeline burst again in Cidco Sector 5 near the primary valve chamber, flooding the road.',
      normalized_english_query:
        'Pressurized water pipeline burst again in Cidco Sector 5 near the primary valve chamber, flooding the road.',
      language: 'en',
      category_id: 'C003',
      taluka: 'Nanded',
      locality: 'Cidco Sector 5',
      landmark: 'Primary Valve Chamber',
      urgency: 'HIGH',
      sentiment: 'Distressed',
      confidence: 0.96,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Pressurized water pipeline burst in Cidco Sector 5'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    await submitCitizenFeedback({
      store,
      grievance: store.grievances.get(ep1.id)!,
      citizenId: 'CIT-EX-CIDCO-01',
      rating: 4,
      resolution_status: 'completely_resolved',
      feedback_category: 'completely_resolved',
      comments: 'Initial valve leak was stopped quickly.',
      request_further_attention: false,
      idempotency_key: 'seed-fb-ep1',
    });

    // Cross-category road surface collapse in same hotspot locality (feeds pipe hypothesis)
    store.demoClockOffsetHours = -1 * 24;
    await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-CIDCO-04',
      citizen_name: 'Kiran Suryawanshi',
      citizen_contact: '9822011104',
      original_text:
        'Road surface sinking over damp soil in Cidco Sector 5 right above the water distribution line.',
      normalized_english_query:
        'Road surface sinking over damp soil in Cidco Sector 5 right above the water distribution line.',
      language: 'en',
      category_id: 'C001',
      taluka: 'Nanded',
      locality: 'Cidco Sector 5',
      landmark: 'Sector 5 Main Lane',
      urgency: 'HIGH',
      sentiment: 'Urgent',
      confidence: 0.92,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Road surface sinking above water line in Cidco Sector 5'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;

    // 2) Duplicate Incident Cluster (Vazirabad, Nanded - 2 reports for SAME broken water pipe)
    store.demoClockOffsetHours = -18;
    const dupA = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-VAZ-01',
      citizen_name: 'Priya Kulkarni',
      citizen_contact: '9822011201',
      original_text:
        'Major drinking water pipeline leakage near Vazirabad Chowk bus shelter wasting clean water since morning.',
      normalized_english_query:
        'Major drinking water pipeline leakage near Vazirabad Chowk bus shelter wasting clean water since morning.',
      language: 'en',
      category_id: 'C003',
      taluka: 'Nanded',
      locality: 'Vazirabad',
      landmark: 'Vazirabad Chowk Bus Shelter',
      urgency: 'HIGH',
      sentiment: 'Urgent',
      confidence: 0.95,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Water pipeline leakage near Vazirabad Chowk'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;

    store.demoClockOffsetHours = -14;
    await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-VAZ-02',
      citizen_name: 'Harishchandra More',
      citizen_contact: '9822011202',
      original_text:
        'Clean drinking water pipeline leaking near Vazirabad Chowk bus shelter flooding the footpath.',
      normalized_english_query:
        'Clean drinking water pipeline leaking near Vazirabad Chowk bus shelter flooding the footpath.',
      language: 'mr',
      category_id: 'C003',
      taluka: 'Nanded',
      locality: 'Vazirabad',
      landmark: 'Vazirabad Chowk',
      urgency: 'HIGH',
      sentiment: 'Frustrated',
      confidence: 0.94,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Drinking water pipeline leaking near Vazirabad Chowk'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;

    // 3) Resolved Case + Positive 5-Star Feedback (Degloor Naka, Nanded)
    store.demoClockOffsetHours = -96;
    const roadOk = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-DEGNAKA-01',
      citizen_name: 'Meena Patwardhan',
      citizen_contact: '9822011301',
      original_text:
        'Deep rainwater pothole near Degloor Naka flyover approach causing two-wheeler skids.',
      normalized_english_query:
        'Deep rainwater pothole near Degloor Naka flyover approach causing two-wheeler skids.',
      language: 'en',
      category_id: 'C001',
      taluka: 'Nanded',
      locality: 'Degloor Naka',
      landmark: 'Flyover Approach',
      urgency: 'HIGH',
      sentiment: 'Urgent',
      confidence: 0.95,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Deep pothole near Degloor Naka flyover approach'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -48;
    const roadOkCompleted = await markFieldWorkCompleted(
      store,
      roadOk.id,
      'Compacted hot-mix asphalt patch across Degloor Naka flyover approach pothole.'
    );
    const roadOkResolved = await confirmRepair(
      store,
      roadOkCompleted,
      roadOkCompleted.case_version,
      'portal'
    );
    await submitCitizenFeedback({
      store,
      grievance: roadOkResolved!,
      citizenId: 'CIT-EX-DEGNAKA-01',
      rating: 5,
      resolution_status: 'completely_resolved',
      feedback_category: 'completely_resolved',
      comments: 'Road pothole was resurfaced cleanly within the SLA timeline.',
      request_further_attention: false,
      idempotency_key: 'seed-fb-degloor-naka',
    });

    // 4) Extension 7 Disputed Case (Kinwat Streetlight -> Resolved -> Citizen Dispute -> REOPENED_DISPUTE)
    store.demoClockOffsetHours = -120;
    const kinwatLight = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-KIN-01',
      citizen_name: 'Devidas Rathod',
      citizen_contact: '9822011401',
      original_text:
        'Four LED streetlights near Kinwat Station Road auto stand have been dark all week.',
      normalized_english_query:
        'Four LED streetlights near Kinwat Station Road auto stand have been dark all week.',
      language: 'hi',
      category_id: 'C009',
      taluka: 'Kinwat',
      locality: 'Station Road',
      landmark: 'Auto Stand',
      urgency: 'MEDIUM',
      sentiment: 'Frustrated',
      confidence: 0.93,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Four streetlights dark near Kinwat Station Road'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -72;
    const kinwatCompleted = await markFieldWorkCompleted(
      store,
      kinwatLight.id,
      'Reset feeder timer box on Station Road pole 14.'
    );
    const kinwatResolved = await confirmRepair(
      store,
      kinwatCompleted,
      kinwatCompleted.case_version,
      'portal'
    );
    store.demoClockOffsetHours = -10;
    await submitCitizenFeedback({
      store,
      grievance: kinwatResolved!,
      citizenId: 'CIT-EX-KIN-01',
      rating: 1,
      resolution_status: 'not_resolved',
      feedback_category: 'not_resolved',
      comments: 'Lights flickered off again after 2 hours; entire stretch is still pitch dark at night.',
      request_further_attention: true,
      idempotency_key: 'seed-fb-kinwat-dispute',
    });
    const kinwatReopened = disputeAndReopenGrievance(
      store,
      kinwatResolved!.id,
      'Streetlights turned off again after sunset — same fixture still dead.'
    );
    if (kinwatReopened) {
      for (const fb of store.getFeedbackForGrievance(kinwatReopened.id)) {
        store.upsertFeedback({ ...fb, dispute_triggered: true }, true);
      }
    }

    // 5) Mudkhed Service-Improvement Insight Cluster (2 low-rated Mudkhed PWD road feedbacks)
    store.demoClockOffsetHours = -140;
    const mudkhed1 = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-MUD-01',
      citizen_name: 'Suresh Pawar',
      citizen_contact: '9822011501',
      original_text:
        'Crumbled road edge near Mudkhed Bus Stand Road causing waterlogging and traffic bottlenecks.',
      normalized_english_query:
        'Crumbled road edge near Mudkhed Bus Stand Road causing waterlogging and traffic bottlenecks.',
      language: 'en',
      category_id: 'C001',
      taluka: 'Mudkhed',
      locality: 'Bus Stand Road',
      landmark: 'Mudkhed ST Stand Gate',
      urgency: 'HIGH',
      sentiment: 'Frustrated',
      confidence: 0.93,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Crumbled road near Mudkhed Bus Stand Road'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -80;
    const mudkhed1Done = await markFieldWorkCompleted(
      store,
      mudkhed1.id,
      'Filled loose gravel over shoulder patch at ST Stand Gate.'
    );
    const mudkhed1Resolved = await confirmRepair(store, mudkhed1Done, mudkhed1Done.case_version, 'portal');
    await submitCitizenFeedback({
      store,
      grievance: mudkhed1Resolved!,
      citizenId: 'CIT-EX-MUD-01',
      rating: 1,
      resolution_status: 'partially_resolved',
      feedback_category: 'poor_service_experience',
      comments: 'Loose gravel washed away after the very next rain shower; proper blacktop needed.',
      request_further_attention: true,
      idempotency_key: 'seed-fb-mudkhed-1',
    });

    store.demoClockOffsetHours = -130;
    const mudkhed2 = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-MUD-02',
      citizen_name: 'Anjali Gaikwad',
      citizen_contact: '9822011502',
      original_text:
        'Broken footpath slabs and open pothole along Mudkhed Station Bazaar Road near SBI branch.',
      normalized_english_query:
        'Broken footpath slabs and open pothole along Mudkhed Station Bazaar Road near SBI branch.',
      language: 'mr',
      category_id: 'C002',
      taluka: 'Mudkhed',
      locality: 'Station Bazaar Road',
      landmark: 'Near SBI Branch Mudkhed',
      urgency: 'MEDIUM',
      sentiment: 'Frustrated',
      confidence: 0.91,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Broken footpath near Mudkhed Station Bazaar Road'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -65;
    const mudkhed2Done = await markFieldWorkCompleted(
      store,
      mudkhed2.id,
      'Placed temporary paver blocks across broken slab section.'
    );
    const mudkhed2Resolved = await confirmRepair(store, mudkhed2Done, mudkhed2Done.case_version, 'portal');
    await submitCitizenFeedback({
      store,
      grievance: mudkhed2Resolved!,
      citizenId: 'CIT-EX-MUD-02',
      rating: 2,
      resolution_status: 'partially_resolved',
      feedback_category: 'delayed_response',
      comments: 'Took too long to respond and paver alignment is still uneven for elderly pedestrians.',
      request_further_attention: true,
      idempotency_key: 'seed-fb-mudkhed-2',
    });

    // 6) Active Multi-Dept Case with Follow-Up Thread & Awaiting Citizen Confirmation (Hadgaon)
    store.demoClockOffsetHours = -20;
    const hadgaonDrain = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-HAD-01',
      citizen_name: 'Ganesh Bhosale',
      citizen_contact: '9822011601',
      original_text:
        'Blocked stormwater drainage chamber overflowing across Subhash Nagar lane in Hadgaon.',
      normalized_english_query:
        'Blocked stormwater drainage chamber overflowing across Subhash Nagar lane in Hadgaon.',
      language: 'en',
      category_id: 'C008',
      taluka: 'Hadgaon',
      locality: 'Subhash Nagar',
      landmark: 'Lane 2 Corner',
      urgency: 'HIGH',
      sentiment: 'Urgent',
      confidence: 0.94,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Blocked stormwater drain in Subhash Nagar Hadgaon'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    // Add linked multi-dept task + follow-up thread + await citizen confirmation
    const hdClone = structuredClone(store.grievances.get(hadgaonDrain.id)!);
    addTask(hdClone, 'Desilt main stormwater chamber', 'D003', [], store.getEffectiveNowIso());
    addTask(hdClone, 'Inspect adjacent concrete curb apron', 'D001', ['T1'], store.getEffectiveNowIso());
    const t1 = hdClone.workflow!.tasks[0];
    changeTask(hdClone, t1, store.getEffectiveNowIso());
    hdClone.case_version += 1;
    await persistence.runInTransactionAsync(() => {
      persistence.persistGrievance(hdClone);
      persistence.afterCommit(() => store.upsertGrievance(hdClone));
    });
    store.demoClockOffsetHours = -12;
    await appendThreadMessage(store, hadgaonDrain.id, {
      senderRole: 'CITIZEN',
      senderLabel: 'Citizen (CIT-EX-HAD-01)',
      kind: 'FOLLOWUP',
      body: 'Could the team please clear the second silt trap near house 14 as well before evening?',
    });
    store.demoClockOffsetHours = -6;
    await appendThreadMessage(store, hadgaonDrain.id, {
      senderRole: 'OFFICER',
      senderLabel: 'D003 Sanitation Officer',
      kind: 'OFFICER_REPLY',
      body: 'Jetting crew cleared both chambers and disinfected Subhash Nagar Lane 2. Please verify and confirm.',
    });
    // Finish remaining task and move to awaiting citizen confirmation
    const hdPreClose = structuredClone(store.grievances.get(hadgaonDrain.id)!);
    const t2 = hdPreClose.workflow!.tasks[1];
    if (t2 && t2.status !== 'Done') changeTask(hdPreClose, t2, store.getEffectiveNowIso());
    hdPreClose.case_version += 1;
    await persistence.runInTransactionAsync(() => {
      persistence.persistGrievance(hdPreClose);
      persistence.afterCommit(() => store.upsertGrievance(hdPreClose));
    });
    await markFieldWorkCompleted(
      store,
      hadgaonDrain.id,
      'Desilted both chambers and restored curb apron at Subhash Nagar Lane 2.'
    );

    // 7) Danger P1 + Identity-Hiding Protected Case (Bhokar) — anonymized on public trace & public map
    store.demoClockOffsetHours = -4;
    await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-BHO-01',
      citizen_name: 'Vikram Chavan',
      citizen_contact: '9822011701',
      original_text:
        'Live exposed overhead electrical cable sparking above the wall near Z.P. High School gate in Bhokar.',
      normalized_english_query:
        'Live exposed overhead electrical cable sparking above the wall near Z.P. High School gate in Bhokar.',
      language: 'en',
      category_id: 'C010',
      taluka: 'Bhokar',
      locality: 'Z.P. School Road',
      landmark: 'High School Gate',
      urgency: 'CRITICAL',
      sentiment: 'Distressed',
      confidence: 0.97,
      use_gemini_copilot: false,
      localProtection: true,
      decider_override: safeDeciderOverride(
        'Exposed sparking electrical cable near school gate in Bhokar',
        { isDanger: true, isProtected: true, ruleFired: 'RULE_HAZARD_TRIPWIRE_DANGER' }
      ),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;

    // 8) Overdue SLA Warning Case (Degloor - C006 Missed Waste Collection, 2d SLA)
    store.demoClockOffsetHours = -60;
    await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-DEG-01',
      citizen_name: 'Farooq Shaikh',
      citizen_contact: '9822011801',
      original_text:
        'Garbage tipper van has skipped Shivaji Chowk market lane in Degloor for three consecutive days.',
      normalized_english_query:
        'Garbage tipper van has skipped Shivaji Chowk market lane in Degloor for three consecutive days.',
      language: 'en',
      category_id: 'C006',
      taluka: 'Degloor',
      locality: 'Shivaji Chowk',
      landmark: 'Market Lane',
      urgency: 'MEDIUM',
      sentiment: 'Frustrated',
      confidence: 0.92,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Garbage tipper van skipped Shivaji Chowk Degloor'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;

    // 9) Active Follow-Up Requested Case (Mukhed - C027 Storm Flooding)
    store.demoClockOffsetHours = -16;
    const mukhedFlood = await runGrievancePipeline(store, {
      citizen_session_id: 'CIT-EX-MUK-01',
      citizen_name: 'Balaji Kamble',
      citizen_contact: '9822011901',
      original_text:
        'Localized storm waterlogging near Mukhed Main Market retaining culvert blocking shop access.',
      normalized_english_query:
        'Localized storm waterlogging near Mukhed Main Market retaining culvert blocking shop access.',
      language: 'en',
      category_id: 'C027',
      taluka: 'Mukhed',
      locality: 'Main Market',
      landmark: 'Retaining Culvert',
      urgency: 'CRITICAL',
      sentiment: 'Urgent',
      confidence: 0.95,
      use_gemini_copilot: false,
      decider_override: safeDeciderOverride('Storm waterlogging near Mukhed Main Market culvert'),
      decider_duplicate_override: dupOverride,
    });
    createdCount++;
    store.demoClockOffsetHours = -5;
    await appendThreadMessage(store, mukhedFlood.id, {
      senderRole: 'CITIZEN',
      senderLabel: 'Citizen (CIT-EX-MUK-01)',
      kind: 'FOLLOWUP',
      body: 'Water level rose another foot near the east retaining wall — requesting urgent pump deployment.',
    });

    // Restore current real-time clock, sweep SLA timers/alerts, and add sample Assistant conversation
    store.demoClockOffsetHours = prevOffset;
    await persistence.runInTransactionAsync(() => {
      tick(store, store.getEffectiveNowIso());
      refreshRisk(store, store.getEffectiveNowIso());
    });

    await runCitizenAssistantTurn({
      store,
      message: 'How do I track or follow up on an existing water leakage complaint?',
      language: 'en',
      grievanceId: dupA.id,
      principal: {
        userId: 'CIT-EX-VAZ-01',
        role: 'CITIZEN',
        email: 'citizen@example.invalid',
        fullName: 'Priya Kulkarni',
      },
    });

    // Also include a Hindi and Marathi greeting/example conversation turn in the seed history
    await runCitizenAssistantTurn({
      store,
      message: 'पाणी गळतीची तक्रार कोणत्या विभागाकडे जाते आणि किती दिवसांत सोडवली जाते?',
      language: 'mr',
    });

    store.rebuildVectorIndex();
    return {
      skipped: false,
      seeded_grievances: createdCount,
      seeded_incidents: store.incidents.size,
      seeded_feedbacks: store.feedbacks.size,
      seeded_conversations: store.assistantConversations.size,
      seeded_alerts: store.alerts.size,
    };
  } finally {
    store.demoClockOffsetHours = prevOffset;
  }
}

async function runCli() {
  await globalStore.hydrateFromPersistence();
  const result = await seedRichExampleCases(globalStore);
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runCli().catch((err) => {
    console.error('[seedExamples] Failed:', err);
    process.exitCode = 1;
  });
}
