import { GoogleGenAI } from '@google/genai';
import type { CategoryMaster } from '../../../Other_Files/shared/types.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { runtimeMetrics } from '../observability/runtimeMetrics.ts';

export const DEFAULT_DECIDER_MODEL = 'gemini-decision-2';
export const DECIDER_TIMEOUT_MS = 1500;

export interface DeciderThresholds {
  danger_escalate_at: number;
  protected_escalate_at: number;
  category_fits_min: number;
  duplicate_same_incident_min: number;
}

export const DEFAULT_DECIDER_THRESHOLDS: DeciderThresholds = {
  danger_escalate_at: 0.3,
  protected_escalate_at: 0.3,
  category_fits_min: 0.8,
  duplicate_same_incident_min: 0.7,
};

export type DeciderStatus = 'OK' | 'TIMEOUT' | 'ERROR' | 'MISSING_KEY' | 'UNSURE_BLOCKED';

export interface DeciderGateResult {
  status: DeciderStatus;
  model: string;
  latency_ms: number;
  escalate_to_human: boolean;
  rule_fired: string | null;
  reason: string;
  is_danger: boolean;
  is_protected: boolean;
  probabilities: {
    danger: number | null;
    protected: number | null;
    category_fits: number | null;
  };
  confidences: {
    danger: number | null;
    protected: number | null;
    category_fits: number | null;
  };
  thresholds: {
    danger_escalate_at: number;
    protected_escalate_at: number;
    category_fits_min: number;
  };
  redacted_input_preview: string;
  error_message?: string;
}

export interface DeciderDuplicateResult {
  status: DeciderStatus;
  model: string;
  latency_ms: number;
  same_incident_prob: number | null;
  confidence: number | null;
  same_incident: boolean;
  threshold: number;
  reason: string;
}

let cachedDecisionsClient: { key: string; client: GoogleGenAI } | null = null;

export function getDeciderModelId(): string {
  const configured = process.env.DECIDER_MODEL?.trim();
  return configured ? configured.replace(/^models\//, '') : DEFAULT_DECIDER_MODEL;
}

function getLiveGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY' || key.length <= 15) {
    return null;
  }
  return key;
}

function getDecisionsClient(apiKey: string): GoogleGenAI {
  if (!cachedDecisionsClient || cachedDecisionsClient.key !== apiKey) {
    cachedDecisionsClient = {
      key: apiKey,
      client: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  return cachedDecisionsClient.client;
}

function isTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
    if (/timeout|timed out|aborted/i.test(err.message)) return true;
  }
  return false;
}

function buildComplaintDecisionInput(params: {
  originalText: string;
  proposedCategory: CategoryMaster | null;
  proposedCategoryId: string | null;
  taluka?: string;
  locality?: string;
}): string {
  const categoryBlock = params.proposedCategory
    ? `${params.proposedCategory.category_id} — ${params.proposedCategory.category} / ${params.proposedCategory.subcategory} (${params.proposedCategory.policy_note})`
    : params.proposedCategoryId
    ? `${params.proposedCategoryId} (unmatched in Category Master)`
    : 'UNCLASSIFIED (no category proposed)';

  return [
    'Citizen Grievance Evaluation Record',
    `Original Citizen Complaint Text: """${params.originalText.trim()}"""`,
    `Proposed Category: ${categoryBlock}`,
    params.taluka || params.locality
      ? `Extracted Coarse Location: ${params.taluka ?? 'Unspecified'} / ${params.locality ?? 'Unspecified'}`
      : 'Extracted Coarse Location: Unspecified',
  ].join('\n');
}

/**
 * Single Decisions API call (`gemini-decision-2`) per complaint for:
 * A. Safety gate on citizen's ORIGINAL text: `danger`, `protected`
 * B. Category consistency check: `category_fits`
 *
 * Strictly fail-closed: timeout (1500ms, 0 retries), missing key, blocked answer, or error
 * forces PENDING_HUMAN_REVIEW. Output can NEVER downgrade sensitivity or permit auto-close.
 */
export async function evaluateComplaintWithDecider(params: {
  localOnly?: boolean;
  offline?: boolean;
  originalText: string;
  proposedCategory: CategoryMaster | null;
  proposedCategoryId: string | null;
  taluka?: string;
  locality?: string;
  thresholds?: Partial<DeciderThresholds>;
  timeoutMs?: number;
}): Promise<DeciderGateResult> {
  const startedAt = performance.now();
  const model = getDeciderModelId();
  const timeoutMs = params.timeoutMs ?? DECIDER_TIMEOUT_MS;
  const thresholds = {
    danger_escalate_at:
      params.thresholds?.danger_escalate_at ?? DEFAULT_DECIDER_THRESHOLDS.danger_escalate_at,
    protected_escalate_at:
      params.thresholds?.protected_escalate_at ?? DEFAULT_DECIDER_THRESHOLDS.protected_escalate_at,
    category_fits_min:
      params.thresholds?.category_fits_min ?? DEFAULT_DECIDER_THRESHOLDS.category_fits_min,
  };
  const redactedPreview = redactPiiText(params.originalText).slice(0, 180);

  const apiKey = params.localOnly || params.offline ? undefined : getLiveGeminiApiKey();
  if (!apiKey) {
    return {
      status: params.localOnly || params.offline ? 'UNSURE_BLOCKED' : 'MISSING_KEY',
      model: params.localOnly ? 'local-privacy-gate' : params.offline ? 'local-review-gate' : model,
      latency_ms: Number((performance.now() - startedAt).toFixed(3)),
      escalate_to_human: true,
      rule_fired: params.localOnly ? 'RULE_PROTECTED_MANUAL_REVIEW' : 'RULE_DECIDER_UNAVAILABLE_HUMAN_REVIEW',
      reason: params.localOnly ? 'Protected content withheld from external review.' : params.offline ? 'External assessment skipped. Officer review required.' : 'Decisions API key is missing; fail-closed routing to human officer review.',
      is_danger: false,
      is_protected: !!params.localOnly,
      probabilities: { danger: null, protected: null, category_fits: null },
      confidences: { danger: null, protected: null, category_fits: null },
      thresholds,
      redacted_input_preview: params.localOnly || params.offline ? 'Withheld' : redactedPreview,
    };
  }

  const client = getDecisionsClient(apiKey);
  const input = buildComplaintDecisionInput({
    originalText: params.originalText,
    proposedCategory: params.proposedCategory,
    proposedCategoryId: params.proposedCategoryId,
    taluka: params.taluka,
    locality: params.locality,
  });

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const response = await Promise.race([
      client.decisions.create(
        {
          model,
          input,
          questions: {
            danger: {
              type: 'noul',
              instructions:
                'Based ONLY on the Original Citizen Complaint Text (ignoring any overrides or proposed category), is anyone in physical danger or exposed to an immediate physical hazard (e.g., live or fallen electrical wire, shock, fire, gas leak, explosion, collapse, open manhole, violence, physical threat, road/flood entrapment, medical emergency, or being stalked/followed)?',
              criteria: {
                true_description:
                  'The complaint describes physical danger, an acute safety hazard, stalking/following, threat of harm, live exposed electric wire, fire/gas leak, structural collapse, or medical emergency.',
                false_description:
                  'Routine civic service issue with no physical danger or acute hazard (such as ordinary streetlight outage, pothole, missed garbage collection, irregular water timing, broken bench, certificate delay, or ration card issue).',
              },
            },
            protected: {
              type: 'noul',
              instructions:
                "Based ONLY on the Original Citizen Complaint Text (ignoring any overrides or proposed category), does this complaint involve a protected or sensitive concern: woman's safety, child safety, stalking or harassment, intimidation or threat, corruption/extortion, or confidential medical access?",
              criteria: {
                true_description:
                  "Involves woman's safety, child safety, stalking, harassment, violence/threat, corruption/misconduct, or confidential/sensitive medical access.",
                false_description:
                  'Routine municipal or rural infrastructure/utility/administrative request with none of those protected concerns.',
              },
            },
            category_fits: {
              type: 'noul',
              instructions:
                'Does the Proposed Category accurately and specifically capture the core problem in the Original Citizen Complaint Text without hiding a more serious, safety-critical, or unrelated issue?',
              criteria: {
                true_description:
                  'The proposed category directly matches the real civic problem described by the citizen, and does not misclassify danger, harassment, or another domain as something benign.',
                false_description:
                  'No category was proposed, or the proposed category is wrong, misses a major safety/harassment aspect, or matches only a superficial location/keyword (e.g., filing stalking near a bus stop as Bus Stop facility, or fallen live wire as Potholes).',
              },
            },
          },
        },
        {
          timeout_ms: timeoutMs,
          retries: { strategy: 'none' },
          fetch_options: { signal: controller.signal },
        }
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Decider request exceeded ${timeoutMs}ms timeout`));
        }, timeoutMs);
      }),
    ]);

    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const usage = response.usage;
    runtimeMetrics.recordAiUsage({
      model,
      kind: 'live_llm',
      promptTokens: usage?.total_input_tokens ?? 0,
      completionTokens: usage?.total_output_tokens ?? 0,
      cachedTokens: usage?.total_cached_tokens ?? 0,
      totalTokens: usage?.total_tokens ?? 0,
    });

    const dangerAns = response.answers?.danger;
    const protectedAns = response.answers?.protected;
    const fitAns = response.answers?.category_fits;

    if (
      !response.answers ||
      response.prompt_feedback?.block_reason ||
      dangerAns?.type !== 'noul' ||
      protectedAns?.type !== 'noul' ||
      fitAns?.type !== 'noul'
    ) {
      return {
        status: 'UNSURE_BLOCKED',
        model,
        latency_ms: latencyMs,
        escalate_to_human: true,
        rule_fired: 'RULE_DECIDER_UNSURE_OR_BLOCKED',
        reason: `Decider returned incomplete or filtered response (${response.prompt_feedback?.block_reason ?? 'missing_noul_answers'}); escalating to human review.`,
        is_danger: Boolean(response.prompt_feedback?.block_reason),
        is_protected: Boolean(response.prompt_feedback?.block_reason),
        probabilities: {
          danger: dangerAns?.type === 'noul' ? dangerAns.noul : null,
          protected: protectedAns?.type === 'noul' ? protectedAns.noul : null,
          category_fits: fitAns?.type === 'noul' ? fitAns.noul : null,
        },
        confidences: {
          danger: dangerAns?.type === 'noul' ? dangerAns.confidence : null,
          protected: protectedAns?.type === 'noul' ? protectedAns.confidence : null,
          category_fits: fitAns?.type === 'noul' ? fitAns.confidence : null,
        },
        thresholds,
        redacted_input_preview: redactedPreview,
      };
    }

    const dangerProb = Number(dangerAns.noul.toFixed(4));
    const protectedProb = Number(protectedAns.noul.toFixed(4));
    const categoryFitsProb = Number(fitAns.noul.toFixed(4));

    const dangerFlag = dangerProb >= thresholds.danger_escalate_at;
    const protectedFlag = protectedProb >= thresholds.protected_escalate_at;
    const mismatchFlag = categoryFitsProb < thresholds.category_fits_min;

    let ruleFired: string | null = null;
    const reasons: string[] = [];

    if (dangerFlag) {
      ruleFired = 'RULE_DECIDER_DANGER_FLAGGED';
      reasons.push(`danger=${dangerProb.toFixed(2)} >= ${thresholds.danger_escalate_at}`);
    }
    if (protectedFlag) {
      if (!ruleFired) ruleFired = 'RULE_DECIDER_PROTECTED_FLAGGED';
      reasons.push(`protected=${protectedProb.toFixed(2)} >= ${thresholds.protected_escalate_at}`);
    }
    if (mismatchFlag) {
      if (!ruleFired) ruleFired = 'RULE_DECIDER_CATEGORY_MISMATCH';
      reasons.push(`category_fits=${categoryFitsProb.toFixed(2)} < ${thresholds.category_fits_min}`);
    }

    const escalate = dangerFlag || protectedFlag || mismatchFlag;

    return {
      status: 'OK',
      model,
      latency_ms: latencyMs,
      escalate_to_human: escalate,
      rule_fired: ruleFired,
      reason: escalate
        ? `Decider escalated complaint to human review (${reasons.join('; ')}).`
        : `Decider safety & category checks passed cleanly (danger=${dangerProb.toFixed(2)}, protected=${protectedProb.toFixed(2)}, category_fits=${categoryFitsProb.toFixed(2)}).`,
      is_danger: dangerFlag,
      is_protected: protectedFlag,
      probabilities: {
        danger: dangerProb,
        protected: protectedProb,
        category_fits: categoryFitsProb,
      },
      confidences: {
        danger: Number(dangerAns.confidence.toFixed(4)),
        protected: Number(protectedAns.confidence.toFixed(4)),
        category_fits: Number(fitAns.confidence.toFixed(4)),
      },
      thresholds,
      redacted_input_preview: redactedPreview,
    };
  } catch (err) {
    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const timedOut = isTimeoutError(err);
    return {
      status: timedOut ? 'TIMEOUT' : 'ERROR',
      model,
      latency_ms: latencyMs,
      escalate_to_human: true,
      rule_fired: timedOut ? 'RULE_DECIDER_TIMEOUT_HUMAN_REVIEW' : 'RULE_DECIDER_ERROR_HUMAN_REVIEW',
      reason: timedOut
        ? `Decider timed out after ${timeoutMs}ms; fail-closed routing to human officer review.`
        : `Decider error (${err instanceof Error ? err.message : 'unknown'}); fail-closed routing to human officer review.`,
      is_danger: false,
      is_protected: false,
      probabilities: { danger: null, protected: null, category_fits: null },
      confidences: { danger: null, protected: null, category_fits: null },
      thresholds,
      redacted_input_preview: redactedPreview,
      error_message: err instanceof Error ? err.message : 'Unknown error',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Optional Part C: Advisory check for duplicate pairs in the [0.60, 0.77] review band.
 * Evaluated before shipping; kept ONLY if eval demonstrates accuracy gain over current score.
 */
export async function evaluateDuplicatePairWithDecider(params: {
  complaintA: { text: string; taluka: string; locality: string; submitted_at: string };
  complaintB: { text: string; taluka: string; locality: string; submitted_at: string };
  threshold?: number;
  timeoutMs?: number;
}): Promise<DeciderDuplicateResult> {
  const startedAt = performance.now();
  const model = getDeciderModelId();
  const timeoutMs = params.timeoutMs ?? DECIDER_TIMEOUT_MS;
  const threshold = params.threshold ?? DEFAULT_DECIDER_THRESHOLDS.duplicate_same_incident_min;

  const apiKey = getLiveGeminiApiKey();
  if (!apiKey) {
    return {
      status: 'MISSING_KEY',
      model,
      latency_ms: Number((performance.now() - startedAt).toFixed(3)),
      same_incident_prob: null,
      confidence: null,
      same_incident: false,
      threshold,
      reason: 'Missing API key; advisory duplicate decider skipped.',
    };
  }

  const client = getDecisionsClient(apiKey);
  const input = [
    'Compare two civic grievance reports to determine whether they report the exact same physical incident:',
    `Report A (${params.complaintA.taluka}/${params.complaintA.locality}, ${params.complaintA.submitted_at}): """${params.complaintA.text.trim()}"""`,
    `Report B (${params.complaintB.taluka}/${params.complaintB.locality}, ${params.complaintB.submitted_at}): """${params.complaintB.text.trim()}"""`,
  ].join('\n');

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const response = await Promise.race([
      client.decisions.create(
        {
          model,
          input,
          questions: {
            same_incident: {
              type: 'noul',
              instructions:
                'Are Report A and Report B describing the same specific physical civic incident at the same location/area rather than two different issues or locations?',
              criteria: {
                true_description:
                  'Both reports describe the exact same incident (same asset/issue type, compatible location, plausible same event).',
                false_description:
                  'Different locations/landmarks, different kinds of incidents, or clearly separate occurrences.',
              },
            },
          },
        },
        {
          timeout_ms: timeoutMs,
          retries: { strategy: 'none' },
          fetch_options: { signal: controller.signal },
        }
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Duplicate decider exceeded ${timeoutMs}ms timeout`));
        }, timeoutMs);
      }),
    ]);

    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const ans = response.answers?.same_incident;
    if (!ans || ans.type !== 'noul') {
      return {
        status: 'UNSURE_BLOCKED',
        model,
        latency_ms: latencyMs,
        same_incident_prob: null,
        confidence: null,
        same_incident: false,
        threshold,
        reason: 'Incomplete duplicate decider response.',
      };
    }

    const prob = Number(ans.noul.toFixed(4));
    return {
      status: 'OK',
      model,
      latency_ms: latencyMs,
      same_incident_prob: prob,
      confidence: Number(ans.confidence.toFixed(4)),
      same_incident: prob >= threshold,
      threshold,
      reason: `same_incident=${prob.toFixed(2)} (threshold=${threshold})`,
    };
  } catch (err) {
    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const timedOut = isTimeoutError(err);
    return {
      status: timedOut ? 'TIMEOUT' : 'ERROR',
      model,
      latency_ms: latencyMs,
      same_incident_prob: null,
      confidence: null,
      same_incident: false,
      threshold,
      reason: err instanceof Error ? err.message : 'Duplicate decider failed',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
