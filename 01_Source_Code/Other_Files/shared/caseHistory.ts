import type { Grievance } from './types';

export type CaseChange = { at: string; action: 'closed' | 'reopened' };

// The workflow is persisted with the case, even when older audit rows leave the
// live index. Preserve insertion order: two transitions can share a clock tick.
export function caseHistory(g: Pick<Grievance, 'workflow' | 'status'>): CaseChange[] {
  const history: CaseChange[] = [];
  for (const { at, lifecycle, reason, actor } of g.workflow?.events ?? []) {
    if (lifecycle === 'closed' || lifecycle === 'reopened') {
      history.push({ at, action: lifecycle });
    } else if (actor === 'Accountability' && /^Citizen dispute(?: · |$)/.test(reason)) {
      history.push({ at, action: 'reopened' });
    } else if (reason === 'Resolved' || reason === 'Closed' ||
      (actor === 'Citizen' && reason === 'Repair confirmed') ||
      /^Field work completed · (?:proof image attached · )?case closed and citizen notified/.test(reason)) {
      history.push({ at, action: 'closed' });
    }
  }
  if (g.status === 'RESOLVED' && g.workflow?.repairedAt && history.at(-1)?.action !== 'closed') {
    history.push({ at: g.workflow.repairedAt, action: 'closed' });
  }
  return history;
}
