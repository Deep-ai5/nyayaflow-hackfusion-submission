import type { CaseHistory, DisputeLearningSignal, Grievance } from '../../../Other_Files/shared/types.ts';
import { protectedCase } from '../workflow/privacy.ts';

const NEGATIVE_FEEDBACK_REGEX =
  /\b(not fixed|unresolved|reopen|disput\w*|unsatisf\w*|dissatisf\w*|poor|delay\w*|pending|still broken|still leaking|no action|complaint again)\b/i;

/**
 * Closed-Loop Dispute Learning Memory (Advisory Only — Never Overrides Control Plane Policy).
 * Aggregates live citizen disputes (`REOPENED_DISPUTE`) alongside Nanded historical corpus feedback
 * for a given (category_id, taluka) pair so officers receive immediate caution advisories when
 * prior auto-resolutions or closures in that area had high citizen dispute rates.
 */
export function computeDisputeLearningSignal(params: {
  categoryId: string | null;
  taluka: string;
  grievances: Grievance[];
  caseHistory: CaseHistory[];
}): DisputeLearningSignal | null {
  const { categoryId, taluka, grievances, caseHistory } = params;
  if (!categoryId) return null;

  const normTaluka = taluka.trim().toLowerCase();

  // 1. Live closed-loop disputes in active memory (same category & taluka)
  const matchingLive = grievances.filter(
    (g) => !protectedCase(g) && g.category_id === categoryId && g.taluka.trim().toLowerCase() === normTaluka
  );
  const liveDisputes = matchingLive.filter((g) => g.status === 'REOPENED_DISPUTE').length;
  const liveClosedOrDisputed = matchingLive.filter(
    (g) => g.status === 'RESOLVED' || g.status === 'REOPENED_DISPUTE'
  ).length;
  const liveRatePct =
    liveClosedOrDisputed > 0 ? Math.round((liveDisputes / liveClosedOrDisputed) * 100) : 0;

  // 2. Historical corpus dissatisfaction signal (same category & taluka, falling back to district-wide same category)
  let matchingHistory = caseHistory.filter(
    (h) => h.category_id === categoryId && h.broad_location_taluka.trim().toLowerCase() === normTaluka
  );
  let scopeLabel = `${taluka} Taluka`;
  if (matchingHistory.length < 3) {
    matchingHistory = caseHistory.filter((h) => h.category_id === categoryId);
    scopeLabel = 'Nanded District';
  }

  const historicalNegative = matchingHistory.filter(
    (h) =>
      NEGATIVE_FEEDBACK_REGEX.test(h.citizen_feedback || '') ||
      /reopen|escalat|pending/i.test(h.status || '')
  ).length;
  const historicalSample = matchingHistory.length;
  const historicalPct =
    historicalSample > 0 ? Math.round((historicalNegative / historicalSample) * 100) : 0;

  const shouldWarn = liveDisputes >= 1 || historicalPct >= 30;

  let advisoryMessage = `No elevated citizen dispute pattern detected for ${categoryId} in ${taluka}.`;
  if (liveDisputes >= 1) {
    advisoryMessage = `Caution: ${liveDisputes} live citizen dispute${liveDisputes > 1 ? 's' : ''} (${liveRatePct}% of closed/disputed ${categoryId} cases in ${taluka} Taluka) reopened after closure. Verify field completion evidence before marking resolved.`;
  } else if (historicalPct >= 30) {
    advisoryMessage = `Caution: Historical ${categoryId} resolutions in ${scopeLabel} show a ${historicalPct}% citizen dissatisfaction/reopen rate (${historicalNegative}/${historicalSample} archived cases). Extra officer verification advised.`;
  }

  return {
    category_id: categoryId,
    taluka,
    live_disputes_count: liveDisputes,
    live_resolved_or_disputed_count: liveClosedOrDisputed,
    live_dispute_rate_pct: liveRatePct,
    historical_negative_count: historicalNegative,
    historical_sample_size: historicalSample,
    historical_dissatisfaction_pct: historicalPct,
    should_warn: shouldWarn,
    advisory_message: advisoryMessage,
    advisory_label: 'Supporting Recommendation, Not Policy',
  };
}
