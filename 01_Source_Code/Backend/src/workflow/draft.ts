import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IntakeDraftResponse } from '../../../Other_Files/shared/types';

// An unsigned, edited or stale draft is still accepted for human handling.
// A server-generated receipt binds extraction provenance to the citizen and policy.
const secret =
  process.env.SUPABASE_JWT_SECRET?.trim() || process.env.NYAYAFLOW_AUTH_SECRET?.trim() || randomBytes(32);
function tag(d: Record<string, unknown>, account: string, policy: string, expires: number) {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'nyayaflow:intake:v1',
        account,
        policy,
        expires,
        d.original_text,
        d.normalized_english_query,
        d.ai_summary,
        d.language,
        d.category_id ?? d.proposed_category_id,
        d.taluka,
        d.locality,
        d.landmark,
        d.urgency,
        d.sentiment,
        d.confidence,
        d.missing_fields,
        d.intake_model_used ?? d.model_used,
      ]),
    )
    .digest();
}
export function attestDraft(d: IntakeDraftResponse, account: string, policy: string) {
  const expires = Date.now() + 30 * 60 * 1000;
  return { ...d, draft_receipt: `${expires}.${tag({ ...d }, account, policy, expires).toString('hex')}` };
}
export function verifiedDraft(d: Record<string, unknown>, account: string, policy: string) {
  if (typeof d.draft_receipt !== 'string' || !/^\d{13}\.[0-9a-f]{64}$/.test(d.draft_receipt)) return false;
  const [expires, mac] = d.draft_receipt.split('.');
  return (
    Number(expires) > Date.now() &&
    timingSafeEqual(Buffer.from(mac, 'hex'), tag(d, account, policy, Number(expires)))
  );
}
