import type { Grievance } from '../../../Other_Files/shared/types';
import type { NyayaFlowStore } from '../db/store';
import { persistence } from '../db/persistence.ts';
import { blockers, event } from './cases.ts';
import { syncGrievanceGraph } from '../agents/pipeline.ts';

// The portal and Telegram authenticate the reporter before calling this transition.
// Use the version from the repair they saw, including for a retry after a dispute.
export async function confirmRepair(
  store: NyayaFlowStore,
  original: Grievance,
  displayedVersion: number,
  channel: 'portal' | 'telegram',
): Promise<Grievance | null> {
  if (
    !Number.isSafeInteger(displayedVersion) ||
    displayedVersion !== original.case_version ||
    displayedVersion !== store.grievances.get(original.id)?.case_version ||
    !original.workflow?.confirmation ||
    original.status !== 'IN_PROGRESS' ||
    blockers(original).length
  ) return null;

  const updated = structuredClone(original);
  const w = updated.workflow!;
  updated.status = 'RESOLVED';
  w.confirmation = false;
  delete w.waitingSince;
  w.repairedAt = store.getEffectiveNowIso();
  event(updated, w.repairedAt, 'Citizen', 'Repair confirmed', 'closed');
  updated.resolution_notes = `${updated.resolution_notes ?? ''} Confirmed satisfied by citizen.`.trim();
  updated.case_version++;
  syncGrievanceGraph(store, updated);
  await persistence.runInTransactionAsync(() => {
    persistence.persistGrievance(updated);
    store.appendAuditLog({
      grievance_id: updated.id,
      actor: updated.citizen_session_id,
      agent_name: 'CitizenConfirmation',
      model: 'deterministic-control-plane',
      confidence: 1,
      operation: 'confirm_resolution',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_CITIZEN_CONFIRMED',
      policy_version: w.version,
      reasoning_summary: `Citizen confirmed resolution on ${updated.id} via ${channel} (v=${updated.case_version}).`,
      trace_id: updated.trace_id,
      span_json: { case_version: updated.case_version, channel },
      result: 'CONFIRMED',
    });
    persistence.afterCommit(() => store.upsertGrievance(updated));
  }, { expectedCase: { id: updated.id, version: displayedVersion } });
  return updated;
}
