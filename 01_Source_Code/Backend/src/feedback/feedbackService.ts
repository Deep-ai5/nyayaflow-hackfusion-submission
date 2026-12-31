import crypto from 'node:crypto';
import type {
  CitizenFeedback,
  FeedbackAnalyticsResponse,
  FeedbackCategory,
  FeedbackResolutionStatus,
  Grievance,
} from '../../../Other_Files/shared/types.ts';
import type { NyayaFlowStore } from '../db/store.ts';
import { persistence } from '../db/persistence.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { detectPromptInjection } from '../controlPlane/untrusted.ts';
import { protectedCase } from '../workflow/privacy.ts';

const VALID_RESOLUTION_STATUSES = new Set<FeedbackResolutionStatus>([
  'completely_resolved',
  'partially_resolved',
  'not_resolved',
]);

const VALID_FEEDBACK_CATEGORIES = new Set<FeedbackCategory>([
  'completely_resolved',
  'partially_resolved',
  'not_resolved',
  'delayed_response',
  'poor_service_experience',
  'other',
]);

export class FeedbackValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface SubmitFeedbackInput {
  store: NyayaFlowStore;
  grievance: Grievance;
  citizenId: string;
  rating: unknown;
  resolution_status?: unknown;
  feedback_category?: unknown;
  comments?: unknown;
  request_further_attention?: unknown;
  idempotency_key?: unknown;
}

export async function submitCitizenFeedback(input: SubmitFeedbackInput): Promise<{
  feedback: CitizenFeedback;
  replayed: boolean;
}> {
  const { store, grievance, citizenId } = input;
  const ratingNum = typeof input.rating === 'number' ? input.rating : Number(input.rating);
  if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    throw new FeedbackValidationError('Rating must be a whole number from 1 to 5.', 400);
  }

  const resStatusRaw =
    typeof input.resolution_status === 'string' && VALID_RESOLUTION_STATUSES.has(input.resolution_status as FeedbackResolutionStatus)
      ? (input.resolution_status as FeedbackResolutionStatus)
      : ratingNum >= 4
        ? 'completely_resolved'
        : ratingNum === 3
          ? 'partially_resolved'
          : 'not_resolved';

  const catRaw =
    typeof input.feedback_category === 'string' && VALID_FEEDBACK_CATEGORIES.has(input.feedback_category as FeedbackCategory)
      ? (input.feedback_category as FeedbackCategory)
      : (resStatusRaw as FeedbackCategory);

  const rawComments = typeof input.comments === 'string' ? input.comments.trim() : '';
  if (rawComments.length > 1000) {
    throw new FeedbackValidationError('Comments must be 1000 characters or fewer.', 400);
  }

  const idempotencyKey =
    typeof input.idempotency_key === 'string' && input.idempotency_key.trim()
      ? input.idempotency_key.trim().slice(0, 120)
      : undefined;

  const existingList = store.getFeedbackForGrievance(grievance.id).filter((f) => f.citizen_id === citizenId);
  if (existingList.length > 0) {
    const exactReplay = idempotencyKey
      ? existingList.find((f) => f.idempotency_key === idempotencyKey)
      : undefined;
    if (exactReplay) {
      return { feedback: exactReplay, replayed: true };
    }
    throw new FeedbackValidationError(
      'Feedback has already been submitted for this grievance.',
      409
    );
  }

  const injCheck = rawComments ? detectPromptInjection(rawComments) : { detected: false, matched_patterns: [] };
  const safeComments = rawComments
    ? injCheck.detected
      ? '[Feedback comment withheld for security review]'
      : redactPiiText(rawComments)
    : '';

  const nowIso = store.getEffectiveNowIso();
  const feedback: CitizenFeedback = {
    feedback_id: `FB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    grievance_id: grievance.id,
    citizen_id: citizenId,
    rating: ratingNum,
    resolution_status: resStatusRaw,
    feedback_category: catRaw,
    comments: safeComments,
    request_further_attention: Boolean(input.request_further_attention),
    dispute_triggered: false,
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    department_id: grievance.department_id,
    department_name: grievance.department_name,
    taluka: grievance.taluka,
    locality: protectedCase(grievance) ? 'Withheld' : grievance.locality,
    created_at: nowIso,
  };

  // Business Rule: Feedback MUST NEVER automatically close, resolve, or alter grievance.status!
  await persistence.runInTransactionAsync(() => {
    store.upsertFeedback(feedback, true);
    store.appendAuditLog({
      grievance_id: grievance.id,
      actor: citizenId,
      agent_name: 'CitizenFeedback',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'citizen_feedback_submitted',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_CITIZEN_FEEDBACK_LOGGED',
      policy_version: grievance.policy_version_applied ?? store.snapshot?.version ?? 1,
      reasoning_summary: `Citizen submitted ${feedback.rating}/5 satisfaction feedback (${feedback.resolution_status}, attention=${feedback.request_further_attention}); grievance status unchanged (${grievance.status}).`,
      trace_id: grievance.trace_id,
      span_json: {
        feedback_id: feedback.feedback_id,
        rating: feedback.rating,
        resolution_status: feedback.resolution_status,
        feedback_category: feedback.feedback_category,
        request_further_attention: feedback.request_further_attention,
      },
      result: 'FEEDBACK_RECORDED',
    });
  });

  return { feedback, replayed: false };
}

const feedbackAnalyticsCache = new WeakMap<
  NyayaFlowStore,
  Map<string, { feedbacksVersion: number; grievancesVersion: number; result: FeedbackAnalyticsResponse }>
>();
const FEEDBACK_ANALYTICS_CACHE_MAX = 32;

function computeAccessibleScopeKey(store: NyayaFlowStore, accessibleGrievances: Grievance[]): string {
  if (accessibleGrievances.length === store.grievances.size) {
    return 'ALL';
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < accessibleGrievances.length; i += 1) {
    const id = accessibleGrievances[i].id;
    for (let j = 0; j < id.length; j += 1) {
      const c = id.charCodeAt(j);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    }
    h1 = Math.imul(h1 ^ 0x1f, 0x01000193) >>> 0;
  }
  return `${accessibleGrievances.length}:${h1.toString(36)}:${h2.toString(36)}`;
}

export function computeFeedbackAnalytics(
  store: NyayaFlowStore,
  accessibleGrievances: Grievance[]
): FeedbackAnalyticsResponse {
  const feedbacksVersion = store.feedbacksVersion;
  const grievancesVersion = store.grievancesVersion;
  const scopeKey = computeAccessibleScopeKey(store, accessibleGrievances);

  let storeCache = feedbackAnalyticsCache.get(store);
  const cached = storeCache?.get(scopeKey);
  if (
    cached &&
    cached.feedbacksVersion === feedbacksVersion &&
    cached.grievancesVersion === grievancesVersion
  ) {
    return cached.result;
  }

  const accessibleMap = new Map(accessibleGrievances.map((g) => [g.id, g]));
  const feedbacks = Array.from(store.feedbacks.values())
    .filter((fb) => accessibleMap.has(fb.grievance_id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const categoryBreakdown: Record<FeedbackCategory, number> = {
    completely_resolved: 0,
    partially_resolved: 0,
    not_resolved: 0,
    delayed_response: 0,
    poor_service_experience: 0,
    other: 0,
  };

  let ratingSum = 0;
  let resolvedCount = 0;
  let partialCount = 0;
  let notResolvedCount = 0;
  let disputedCount = 0;
  let attentionCount = 0;

  const deptMap = new Map<
    string,
    {
      department_id: string;
      department_name: string;
      feedback_count: number;
      rating_sum: number;
      unresolved_or_disputed_count: number;
      attention_requested_count: number;
    }
  >();

  const insightBuckets = new Map<
    string,
    {
      taluka: string;
      department_name: string;
      category: string;
      dissatisfied_count: number;
      rating_sum: number;
    }
  >();

  for (const fb of feedbacks) {
    const g = accessibleMap.get(fb.grievance_id);
    ratingSum += fb.rating;
    categoryBreakdown[fb.feedback_category] = (categoryBreakdown[fb.feedback_category] ?? 0) + 1;
    if (fb.resolution_status === 'completely_resolved') resolvedCount += 1;
    else if (fb.resolution_status === 'partially_resolved') partialCount += 1;
    else notResolvedCount += 1;

    const isDisputed = Boolean(fb.dispute_triggered || g?.status === 'REOPENED_DISPUTE');
    if (isDisputed) disputedCount += 1;
    if (fb.request_further_attention) attentionCount += 1;

    const deptId = fb.department_id || g?.department_id || 'UNASSIGNED';
    const deptName = fb.department_name || g?.department_name || 'Unassigned Department';
    const dept = deptMap.get(deptId) ?? {
      department_id: deptId,
      department_name: deptName,
      feedback_count: 0,
      rating_sum: 0,
      unresolved_or_disputed_count: 0,
      attention_requested_count: 0,
    };
    dept.feedback_count += 1;
    dept.rating_sum += fb.rating;
    if (fb.resolution_status !== 'completely_resolved' || isDisputed) {
      dept.unresolved_or_disputed_count += 1;
    }
    if (fb.request_further_attention) {
      dept.attention_requested_count += 1;
    }
    deptMap.set(deptId, dept);

    if (fb.rating <= 3 || fb.resolution_status !== 'completely_resolved' || fb.request_further_attention) {
      const taluka = fb.taluka || g?.taluka || 'Nanded';
      const cat = g?.category_name || 'General';
      const key = `${taluka}::${deptName}::${cat}`;
      const bucket = insightBuckets.get(key) ?? {
        taluka,
        department_name: deptName,
        category: cat,
        dissatisfied_count: 0,
        rating_sum: 0,
      };
      bucket.dissatisfied_count += 1;
      bucket.rating_sum += fb.rating;
      insightBuckets.set(key, bucket);
    }
  }

  const serviceInsights = Array.from(insightBuckets.entries())
    .sort(([, a], [, b]) => b.dissatisfied_count - a.dissatisfied_count || a.rating_sum - b.rating_sum)
    .slice(0, 6)
    .map(([key, b]) => {
      const avg = Number((b.rating_sum / b.dissatisfied_count).toFixed(2));
      return {
        insight_id: `INS-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 8)}`,
        taluka: b.taluka,
        department_name: b.department_name,
        category: b.category,
        dissatisfied_count: b.dissatisfied_count,
        average_rating: avg,
        summary: `${b.dissatisfied_count} dissatisfaction report(s) in ${b.taluka} for ${b.category} (${b.department_name}, avg ${avg}/5).`,
      };
    });

  const recentFeedback = feedbacks.slice(0, 25).map((fb) => {
    const g = accessibleMap.get(fb.grievance_id);
    const isProtected = g ? protectedCase(g) : false;
    return {
      ...fb,
      citizen_id: isProtected ? 'Withheld' : fb.citizen_id,
      comments: isProtected && fb.comments ? 'Protected feedback comment withheld' : fb.comments,
      locality: isProtected ? 'Withheld' : fb.locality,
      grievance_status: g?.status,
    };
  });

  const result: FeedbackAnalyticsResponse = {
    total_feedback: feedbacks.length,
    average_rating: feedbacks.length > 0 ? Number((ratingSum / feedbacks.length).toFixed(2)) : 0,
    resolved_count: resolvedCount,
    partially_resolved_count: partialCount,
    not_resolved_count: notResolvedCount,
    disputed_count: disputedCount,
    attention_requested_count: attentionCount,
    department_breakdown: Array.from(deptMap.values())
      .map((d) => ({
        department_id: d.department_id,
        department_name: d.department_name,
        feedback_count: d.feedback_count,
        average_rating: Number((d.rating_sum / d.feedback_count).toFixed(2)),
        unresolved_or_disputed_count: d.unresolved_or_disputed_count,
        attention_requested_count: d.attention_requested_count,
      }))
      .sort((a, b) => a.average_rating - b.average_rating || b.unresolved_or_disputed_count - a.unresolved_or_disputed_count),
    category_breakdown: categoryBreakdown,
    service_improvement_insights: serviceInsights,
    recent_feedback: recentFeedback,
  };

  if (!storeCache) {
    storeCache = new Map();
    feedbackAnalyticsCache.set(store, storeCache);
  }
  if (storeCache.size >= FEEDBACK_ANALYTICS_CACHE_MAX) {
    const oldest = storeCache.keys().next().value;
    if (oldest !== undefined) storeCache.delete(oldest);
  }
  storeCache.set(scopeKey, { feedbacksVersion, grievancesVersion, result });
  return result;
}
