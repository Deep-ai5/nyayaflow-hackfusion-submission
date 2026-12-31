import type { AuditLog, ToolMode } from '../../../Other_Files/shared/types';

// Stored traces include names from earlier versions of the officer and field APIs.
// Keep the audit timeline and reasoning panel in agreement about what was written.
const operations = {
  approve_action: 'approve', approve_proposed_action: 'approve', officer_approve_action: 'approve',
  reject_action: 'manual', reject_proposed_action: 'manual', officer_reject_action: 'manual',
  officer_update_status: 'status', manual_status_override: 'status',
  officer_reassign_department: 'assign', manual_department_reassign: 'assign',
  dispute_repair: 'dispute', dispute_and_reopen: 'dispute',
  confirm_resolution: 'confirm', citizen_confirm_resolution: 'confirm',
  visual_before_after_advisory: 'advisory', verify_before_after_images: 'advisory',
  field_evidence: 'photos', verify_field_evidence: 'photos',
  field_review: 'review', approve_field_evidence: 'review',
  field_completion: 'completion', submit_field_verification: 'completion',
  field_done: 'task', field_transfer: 'task', field_add: 'task', field_pipe: 'task',
  complete_field_task: 'task', transfer_field_task: 'task', add_field_task: 'task', plan_field_tasks: 'task',
  classify_case: 'classify', recover_unclassified_case: 'classify',
  citizen_followup_answers: 'answers', field_inspection: 'inspection', review_preventive_inspection: 'inspection',
  send_manual_alert: 'alert', create_work_order: 'order', edit_copilot_response: 'draft',
  confirm_incident: 'incident', reject_incident: 'incident', confirm_incident_cluster: 'incident',
  reject_incident_cluster: 'incident', unlink_incident_member: 'incident',
} as const;

export function lifecycleOperation(operation: string) {
  return Object.hasOwn(operations, operation) ? operations[operation as keyof typeof operations] : undefined;
}

export function ledgerMode(operation: string): ToolMode {
  const kind = lifecycleOperation(operation);
  return kind === 'advisory' ? 'READ' : kind ? 'WRITE' : 'POLICY_GATE';
}

export function caseLogsInOrder(logs: AuditLog[], grievanceId?: string) {
  // The API returns newest first. Reverse before sorting to retain commit order
  // even for actions stamped in the same millisecond.
  return logs.filter(log => !grievanceId || log.grievance_id === grievanceId)
    .reverse().sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}
