import type { Grievance, Incident } from '../../../Other_Files/shared/types';
import { caseHistory } from '../../../Other_Files/shared/caseHistory.ts';
import { computePriority } from '../controlPlane/priorityEngine.ts';
import { persistence } from '../db/persistence.ts';
import type { NyayaFlowStore } from '../db/store';
import { event, stageApproval } from './cases.ts';
import { protectedCase } from './privacy.ts';

export type LinkDecision = 'confirm' | 'reject' | 'unlink';

// Apply to a transaction-local copy. The original assessment spans are historical;
// the queue and any replacement approval must use today's number of reporters.
function refreshPriority(store: NyayaFlowStore, g: Grievance, count: number) {
  const previous = g.priority_breakdown;
  if (previous.distinct_citizens === count) return;
  const category = store.categories.get(g.category_id ?? '');
  const next = computePriority({
    text: `${g.original_text} ${g.normalized_english_query}`, urgency: g.urgency,
    category: category ?? null, distinctCitizensInIncident: count,
    communityScope: g.normalized_english_query.toLowerCase().includes('residents'),
  });
  // A smaller group must not undo a dispute escalation or a protected priority floor.
  if (!category || g.is_danger_case || g.status === 'REOPENED_DISPUTE' || caseHistory(g).some(e => e.action === 'reopened')) {
    if (g.priority_band < next.band || g.priority_score > next.total_score) {
      next.band = g.priority_band < next.band ? g.priority_band : next.band;
      next.total_score = Math.max(g.priority_score, next.total_score);
      next.floor_applied = true;
      next.reasons.push(`Prior escalation retained (${g.priority_band})`);
    }
  }
  g.priority_breakdown = next;
  g.priority_score = next.total_score;
  g.priority_band = next.band;
}

// A change to the population score is a versioned update, not another officer
// decision. It must not re-send link notices or change any repair state.
export function stageIncidentMember(store: NyayaFlowStore, current: Grievance, inc: Incident, at: string) {
  if (current.incident_id === inc.incident_id && current.priority_breakdown.distinct_citizens === inc.distinct_citizen_count) return;
  persistence.expectVersion(current);
  const g = structuredClone(current);
  g.incident_id = inc.incident_id;
  g.case_version++;
  refreshPriority(store, g, inc.distinct_citizen_count);
  const publish = stageApproval(store, g, at);
  persistence.persistGrievance(g);
  persistence.afterCommit(() => { publish?.(); store.upsertGrievance(g); });
  return g;
}

// Link changes, each citizen's timeline and the notices commit together.
// Never change a member's repair decision, status, deadlines or existing work.
export async function updateIncident(
  store: NyayaFlowStore, original: Incident, action: LinkDecision, actor: string, unlinkId?: string,
) {
  const inc = structuredClone(original);
  const id = inc.incident_id;
  const changed: Grievance[] = [];
  if ((action === 'confirm' && inc.status === 'CONFIRMED') ||
      (action === 'reject' && inc.status === 'REJECTED')) return { incident: original, changed };
  if (inc.members.length < 2 || (action === 'unlink' &&
    (inc.status === 'REJECTED' || !inc.members.some(m => m.grievance_id === unlinkId)))) return null;

  const cases = new Map<string, Grievance>();
  for (const member of inc.members) {
    const g = store.grievances.get(member.grievance_id);
    if (!g || protectedCase(g) || cases.has(g.id)) return null;
    // An earlier rejection may have freed a case to join a different incident.
    if (g.incident_id !== id && !(inc.status === 'REJECTED' && !g.incident_id)) return null;
    cases.set(g.id, g);
  }
  if (action === 'unlink') inc.members = inc.members.filter(m => m.grievance_id !== unlinkId);
  const dissolve = action === 'reject' || inc.members.length < 2;
  if (dissolve) inc.members.forEach(m => { m.link_state = 'REJECTED'; });
  else if (action === 'confirm') inc.members.forEach(m => { m.link_state = 'CONFIRMED'; });
  inc.status = dissolve ? 'REJECTED' : inc.members.every(m => m.link_state === 'CONFIRMED')
    ? 'CONFIRMED' : 'AI_PROPOSED';
  inc.distinct_citizen_count = new Set(inc.members.map(m => m.citizen_session_id)).size;

  const at = store.getEffectiveNowIso();
  await persistence.runInTransactionAsync(() => {
    persistence.persistIncident(inc);
    for (const member of original.members) {
      const current = cases.get(member.grievance_id)!;
      const linked = action === 'confirm';
      if ((linked && member.link_state === 'CONFIRMED') || (!dissolve && action === 'unlink' && current.id !== unlinkId)) {
        const updated = stageIncidentMember(store, current, inc, at);
        if (updated) changed.push(updated);
        else persistence.expectVersion(current);
        continue;
      }
      persistence.expectVersion(current);
      const g = structuredClone(current);
      g.incident_id = linked ? id : null;
      g.case_version++;
      refreshPriority(store, g, linked ? inc.distinct_citizen_count : 1);
      const reason = linked
        ? `Linked to incident ${id}. Your reference and repair decision remain separate.`
        : `Link to incident ${id} removed. Your case continues under the same reference.`;
      event(g, at, 'Incident review', reason);
      const publish = stageApproval(store, g, at);
      if (publish) persistence.afterCommit(publish);
      persistence.persistGrievance(g);
      persistence.afterCommit(() => store.upsertGrievance(g));
      if (linked || member.link_state === 'CONFIRMED') {
        store.dispatchOutbox({
          grievanceId: g.id, idempotencyKey: `${id}-v${inc.case_version}-${action}-${g.id}`,
          grievance: g, channel: 'CITIZEN_NOTICE', recipient: `Reporter of ${g.id}`,
          payload: { event: linked ? 'INCIDENT_LINK_CONFIRMED' : 'INCIDENT_LINK_REMOVED',
            grievance_id: g.id, incident_id: id, status: g.status, message: reason },
        });
      }
      store.appendAuditLog({
        grievance_id: g.id, actor, agent_name: 'IncidentManager', model: 'deterministic-control-plane', confidence: 1,
        operation: action === 'unlink' ? 'unlink_incident_member' : `${action}_incident`,
        policy_decision: 'ALLOW', rule_id: linked ? 'RULE_OFFICER_CONFIRMED_INCIDENT' :
          action === 'reject' ? 'RULE_OFFICER_REJECTED_INCIDENT' : 'RULE_INCIDENT_MEMBER_UNLINKED',
        policy_version: g.workflow!.version, reasoning_summary: reason, trace_id: g.trace_id,
        span_json: { incident_id: id, case_version: g.case_version }, result: linked ? 'CONFIRMED' : 'UNLINKED',
      });
      changed.push(g);
    }
    persistence.afterCommit(() => {
      store.incidents.set(id, inc);
      store.markMutated('incidents', { incident_id: id });
    });
  });
  return { incident: inc, changed };
}
