import type { Grievance, Incident, IncidentView } from '../../../Other_Files/shared/types';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { checkReportText } from '../controlPlane/untrusted.ts';

export function protectedCase(g: Grievance) {
  return !!(g.sensitive || g.identity_hiding || g.is_danger_case);
}

// Preserve a block from retrieved material even after an officer changes the
// active routing rule. Older cases have only an event or the original report.
export function directiveBlocked(g: Grievance) {
  return g.injection_blocked === true || g.escalation_rule_id === 'RULE_PROMPT_INJECTION_BLOCKED' ||
    g.policy_rule_id === 'RULE_PROMPT_INJECTION_BLOCKED' ||
    g.workflow?.events?.some(e => e.reason.startsWith('INJECTION_BLOCKED')) === true ||
    checkReportText({ ...g, answers: g.workflow?.answers }).detected;
}

export function localOnlyCase(g: Grievance) {
  return protectedCase(g) || directiveBlocked(g);
}

// Keep originals in the authoritative record. Never serialize a protected narrative,
// session identifier, free-form follow-up or agent transcript into staff views.
export function caseView(g: Grievance): Grievance {
  if (!protectedCase(g)) {
    const blocked = directiveBlocked(g);
    return {
      ...g,
      injection_blocked: blocked,
      external_traces: blocked ? undefined : g.external_traces,
      original_text: g.redacted_text ?? redactPiiText(g.original_text),
      redacted_text: undefined,
      submission_key: undefined,
      submission_digest: undefined,
      evidence_photo_meta: g.evidence_photo_meta && { ...g.evidence_photo_meta, hashes: undefined },
      messages: g.messages,
      workflow: g.workflow && {
        ...g.workflow,
        priorFindings: undefined,
        finding: g.workflow.finding && { ...g.workflow.finding, hashes: [] },
      },
    };
  }
  const label = g.subcategory_name,
    hidden = 'Withheld';
  return {
    ...g,
    citizen_session_id: hidden,
    citizen_name_masked: hidden,
    citizen_contact_masked: hidden,
    original_text: label,
    redacted_text: undefined,
    normalized_english_query: label,
    ai_summary: label,
    locality: hidden,
    landmark: null,
    submission_key: undefined,
    submission_digest: undefined,
    spans: [],
    expected_pipeline: [],
    external_traces: undefined,
    copilot_draft: null,
    evidence_photo_meta: null,
    messages: g.messages?.map((m) => ({
      ...m,
      body: 'Protected message',
      attachment_preview: undefined,
    })),
    escalation_reasons: [g.policy_rule_id],
    intake_model_used: undefined,
    resolution_notes: null,
    decider_result: null,
    incident_id: null,
    workflow: g.workflow && {
      ...g.workflow,
      answers: {},
      priorFindings: undefined,
      note: undefined,
      proof: undefined,
      tasks: g.workflow.tasks.map((t) => ({
        ...t,
        title: 'Protected task',
        transfers: t.transfers.map((x) => ({ ...x, reason: hidden })),
      })),
      finding: g.workflow.finding && { ...g.workflow.finding, previews: undefined, hashes: [] },
      events: g.workflow.events.map((e) => ({
        ...e,
        reason: /^(Citizen dispute|Evidence accepted|Classified as|Recovered unclassified case)/.test(e.reason)
          ? e.reason.split(' · ')[0]
          : e.reason,
      })),
    },
  };
}
export function incidentView(inc: Incident, cases: Map<string, Grievance>): IncidentView | null {
  const members: IncidentView['members'] = [];
  let repaired = inc.status === 'CONFIRMED' && inc.members.length >= 2;
  for (const { citizen_session_id: _session, ...member } of inc.members) {
    const g = cases.get(member.grievance_id);
    if (!g || protectedCase(g)) return null;
    repaired &&= member.link_state === 'CONFIRMED' && g.incident_id === inc.incident_id &&
      g.status === 'RESOLVED' && !!g.workflow?.repairedAt;
    members.push({
      ...member, case_status: g.status, priority_band: g.priority_band,
      priority_score: g.priority_score, hazard_cues: g.priority_breakdown.hazard_cues,
    });
  }
  return { ...inc, status: repaired ? 'RESOLVED' : inc.status, members };
}
