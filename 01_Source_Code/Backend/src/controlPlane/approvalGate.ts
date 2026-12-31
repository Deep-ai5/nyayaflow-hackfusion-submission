import crypto from 'node:crypto';
import type { ApprovalRequest } from '../../../Other_Files/shared/types.ts';

function canonicalJson(obj: Record<string, unknown>): string {
  const keys = Object.keys(obj).sort();
  const sorted: Record<string, unknown> = {};
  for (const k of keys) {
    const val = obj[k];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      sorted[k] = JSON.parse(canonicalJson(val as Record<string, unknown>));
    } else {
      sorted[k] = val;
    }
  }
  return JSON.stringify(sorted);
}

export function computeApprovalPayloadHash(params: {
  grievance_id: string;
  proposed_action: string;
  action_payload: Record<string, unknown>;
  case_version: number;
  policy_version: number;
}): string {
  const raw = `${params.grievance_id}:${params.proposed_action}:${canonicalJson(
    params.action_payload
  )}:${params.case_version}:${params.policy_version}`;
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export interface ApprovalVerifyResult {
  ok: boolean;
  httpStatus: number;
  rule_id: string;
  reason: string;
}

export function verifyAndConsumeApproval(params: {
  approval: ApprovalRequest;
  currentCaseVersion: number;
  currentPolicyVersion: number;
  submittedPayload?: Record<string, unknown>;
  nowIso: string;
}): ApprovalVerifyResult {
  const { approval, currentCaseVersion, currentPolicyVersion, submittedPayload, nowIso } = params;

  // 1. Replay Attack Check
  if (approval.status === 'CONSUMED' || approval.consumed_at !== null) {
    return {
      ok: false,
      httpStatus: 403,
      rule_id: 'RULE_APPROVAL_REPLAY_BLOCKED',
      reason: `Approval ${approval.approval_id} has already been consumed; replay rejected.`,
    };
  }

  if (approval.status !== 'PENDING') {
    return {
      ok: false,
      httpStatus: 403,
      rule_id: 'RULE_APPROVAL_INVALID_STATE',
      reason: `Approval ${approval.approval_id} is in state ${approval.status}, not PENDING.`,
    };
  }

  // 2. Expiration Check
  if (Date.parse(nowIso) > Date.parse(approval.expires_at)) {
    return {
      ok: false,
      httpStatus: 403,
      rule_id: 'RULE_APPROVAL_EXPIRED',
      reason: `Approval ${approval.approval_id} expired at ${approval.expires_at}.`,
    };
  }

  // 3. Version Binding Check
  if (currentCaseVersion !== approval.case_version) {
    return {
      ok: false,
      httpStatus: 409,
      rule_id: 'RULE_CASE_VERSION_STALE',
      reason: `Case version changed (${approval.case_version} -> ${currentCaseVersion}); re-evaluation required.`,
    };
  }

  if (currentPolicyVersion !== approval.policy_version) {
    return {
      ok: false,
      httpStatus: 409,
      rule_id: 'RULE_POLICY_VERSION_STALE',
      reason: `Policy version changed (${approval.policy_version} -> ${currentPolicyVersion}); re-evaluation required.`,
    };
  }

  // 4. Cryptographic SHA-256 Payload Integrity Check
  const payloadToCheck = submittedPayload ?? approval.action_payload;
  const recomputedHash = computeApprovalPayloadHash({
    grievance_id: approval.grievance_id,
    proposed_action: approval.proposed_action,
    action_payload: payloadToCheck,
    case_version: approval.case_version,
    policy_version: approval.policy_version,
  });

  if (recomputedHash !== approval.payload_hash || computeApprovalPayloadHash(approval)!==approval.payload_hash) {
    return {
      ok: false,
      httpStatus: 403,
      rule_id: 'RULE_PAYLOAD_HASH_MISMATCH',
      reason: 'Action payload was tampered with after approval hash generation.',
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    rule_id: 'RULE_APPROVAL_VERIFIED',
    reason: 'Cryptographic SHA-256 payload binding verified and consumed.',
  };
}
