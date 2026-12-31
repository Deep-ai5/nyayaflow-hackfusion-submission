import type { ApprovalRequest, Grievance } from './types';
import type { Finding } from './workflow';

// The intake policy stays on the case after approval. Its decision alone cannot
// tell us whether the current department assignment still needs a sign-off.
export function needsApproval(g: Grievance) {
  const w = g.workflow;
  const review = w?.review ?? (g.sensitive || g.identity_hiding);
  return (review || g.policy_decision !== 'ALLOW') && (!w || w.approvedAssignment !== w.assignment);
}

/** Only offer the proposal for this assignment and the version on screen. */
export function currentApproval(g: Grievance, approvals: ApprovalRequest[], now: string, policyVersion?: number) {
  if (!g.category_id || g.status === 'RESOLVED' || g.workflow?.confirmation || !needsApproval(g)) return;
  return approvals.find(a => a.grievance_id === g.id && a.status === 'PENDING' && a.consumed_at == null &&
    (!g.workflow?.approvalId || a.approval_id === g.workflow.approvalId) &&
    (!a.action_payload.department_id || a.action_payload.department_id === g.department_id) &&
    a.case_version === g.case_version && (policyVersion === undefined || a.policy_version === policyVersion) &&
    Date.parse(a.expires_at) >= Date.parse(now));
}

// CSV imports and the built-in walkthrough use reserved reporter IDs. Their
// events must stay local even when a later scheduled sweep runs on a live desk.
export function exampleCase(g: Grievance) {
  return g.internal_example === true || /^(?:dataset:|CIT-EX-|CIT-NANDED-S1$|CIT-KINWAT-S2$|CIT-MUDKHED-[AB]$|CIT-POLICY-(?:BEFORE|AFTER)$)/.test(g.citizen_session_id);
}

// caseView supplies injection_blocked for staff. The server rechecks the original
// report and access permissions before exporting or sending anything.
export function alertsRestricted(g: Grievance) {
  return !!(g.identity_hiding || g.sensitive || g.is_danger_case || g.injection_blocked || exampleCase(g));
}

export function needsEvidenceReview(finding?: Finding) {
  return !!finding && !finding.reviewed && !!(finding.suspicious.length || finding.uncertain.length);
}

/** Used by the officer form and by the server when accepting a completion report. */
export function completionBlockers(g: Grievance, note = g.workflow?.note) {
  const w = g.workflow;
  const reasons: string[] = [];
  if (!g.category_id) reasons.push('Classification required');
  if (needsApproval(g)) reasons.push('Approve the current assignment first');
  if (w?.missing.length) reasons.push(`Missing: ${w.missing.join(', ')}`);
  if (w?.tasks.some(t => t.status !== 'Done')) reasons.push('Finish required tasks');
  if (w?.mode === 'before_after' && !w.finding) reasons.push('Add both photographs');
  if (needsEvidenceReview(w?.finding)) reasons.push('Independent evidence review required');
  if (!note?.trim()) reasons.push('Record a completion note');
  return reasons;
}

export const publicStatusLabels: Record<string, string> = {
  SUBMITTED: 'Received', PENDING_HUMAN_REVIEW: 'Awaiting review', WORK_ORDER_DISPATCHED: 'Work order issued',
  IN_PROGRESS: 'In progress', RESOLVED: 'Closed', REOPENED_DISPUTE: 'Reopened',
  NEEDS_HUMAN_INTERVENTION: 'Officer review needed', DRAFT: 'Draft',
};

export const progressLabels = {
  received: 'Received',
  assignment: 'Approval',
  field: 'Field work',
  evidence: 'Photos',
  review: 'Evidence review',
  verification: 'Field verification',
  confirmation: 'Citizen check',
  resolved: 'Resolved',
};
export type ProgressStep = keyof typeof progressLabels;

export function caseJourney(g: Grievance) {
  const { step, detail } = caseProgress(g);
  const finding = g.workflow?.finding;
  return {
    step, detail, version: g.case_version,
    hasOfficerReview: needsApproval(g) || !!g.workflow?.approvalId || !!g.workflow?.approvedAssignment,
    hasPhotoStep: g.workflow?.mode === 'before_after' || !!finding,
    hasEvidenceReview: needsEvidenceReview(finding) || !!finding?.reviewed,
    hasConfirmationStep: !!g.workflow?.confirmation,
    simulated: !!g.ai_auto_closed,
  };
}

/** Public-safe state: no notes, names, evidence or locations in the description. */
export function caseProgress(g: Grievance): { step: ProgressStep; detail: string } {
  const w = g.workflow;
  if (g.status === 'RESOLVED') {
    if (g.ai_auto_closed) return { step: 'resolved', detail: 'Simulated closure.' };
    if (w?.repairedAt && w.events.at(-1)?.actor === 'Citizen') {
      return { step: 'resolved', detail: 'Citizen confirmed the repair. Ticket can still be reopened if the issue returns.' };
    }
    if (w?.repairedAt) {
      return { step: 'resolved', detail: 'Closed after field verification. The citizen can reopen this ticket if the issue persists.' };
    }
    return { step: 'resolved', detail: 'Case closed. Citizen can reopen if the issue persists.' };
  }
  if (g.status === 'DRAFT') return { step: 'received', detail: 'Draft awaiting submission.' };
  if (!g.category_id) return { step: 'assignment', detail: 'An officer needs to classify this report.' };
  if (w?.missing.length) return { step: 'assignment', detail: 'Waiting for details from the reporter.' };
  if (needsApproval(g)) return { step: 'assignment', detail: 'Waiting for an officer to review the assignment.' };
  if (w?.confirmation) return { step: 'confirmation', detail: 'Field work verified. Waiting for the citizen to confirm or dispute the repair.' };
  const outstanding = w?.tasks.filter(t => t.status !== 'Done').length ?? 0;
  if (outstanding) return { step: 'field', detail: `${outstanding} field task${outstanding === 1 ? '' : 's'} remaining.` };
  if (needsEvidenceReview(w?.finding)) return { step: 'review', detail: 'Photos submitted. A different supervisor must review them.' };
  if (g.status === 'REOPENED_DISPUTE' && !w?.finding) return { step: 'field', detail: 'Reopened after a dispute. A new site check is required.' };
  if (w?.mode === 'before_after' && !w.finding) {
    return g.status === 'IN_PROGRESS' || w.tasks.length
      ? { step: 'evidence', detail: 'Compare before and after photos of the repair.' }
      : { step: 'field', detail: 'Start field work and collect before and after photos.' };
  }
  if (w?.finding || g.status === 'IN_PROGRESS' || w?.tasks.length) {
    const detail = w?.finding?.reviewed ? 'Evidence accepted.' : w?.finding ? 'Photos compared.' : 'Work in progress.';
    return { step: 'verification', detail: `${detail} An officer must record the completed work.` };
  }
  return { step: 'field', detail: g.status === 'WORK_ORDER_DISPATCHED' ? 'Work order issued. Awaiting field work.' : 'Awaiting field work.' };
}
