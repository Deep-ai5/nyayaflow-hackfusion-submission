import type {
  CaseHistory,
  CategoryMaster,
  DepartmentBottleneck,
  DepartmentDirectory,
  Grievance,
  SlaAlert,
  TalukaHotspot,
} from '../../../Other_Files/shared/types.ts';
import { TAU_LINK, TAU_REVIEW } from '../controlPlane/policyEngine.ts';
import {recurrence} from '../workflow/recurrence.ts';
import { isMissingLocationValue } from '../workflow/taluka.ts';

export interface CompositeScoreBreakdown {
  semantic: number;
  geo: number;
  temporal: number;
  composite: number;
  meetsLinkThreshold: boolean;
  meetsReviewThreshold: boolean;
  relationshipType: 'EXACT_OR_NEAR_DUPLICATE' | 'SAME_INCIDENT' | 'UNCERTAIN_REVIEW';
}

function incidentPlace(value: string) {
  return isMissingLocationValue(value) ? '' : value.trim().toLowerCase();
}

/**
 * Composite Incident Score:
 * Score = 0.55 * S_semantic + 0.30 * S_geo + 0.15 * S_temporal
 */
export function computeIncidentCompositeScore(params: {
  semanticSimilarity: number;
  talukaA: string;
  localityA: string;
  submittedAtA: string;
  talukaB: string;
  localityB: string;
  submittedAtB: string;
}): CompositeScoreBreakdown {
  const {
    semanticSimilarity,
    talukaA,
    localityA,
    submittedAtA,
    talukaB,
    localityB,
    submittedAtB,
  } = params;

  const normTalukaA = incidentPlace(talukaA);
  let geo = 0.0;
  if (normTalukaA && normTalukaA === incidentPlace(talukaB)) {
    const normLocA = incidentPlace(localityA);
    geo = normLocA && normLocA === incidentPlace(localityB) ? 1.0 : 0.5;
  }

  const diffMs = Math.abs(Date.parse(submittedAtA) - Date.parse(submittedAtB));
  const diffDays = Number.isNaN(diffMs) ? 0 : diffMs / (1000 * 60 * 60 * 24);
  const temporal = Math.max(0, 1 - diffDays / 14);

  const semantic = Math.min(1, Math.max(0, semanticSimilarity));
  const composite = Number((0.55 * semantic + 0.3 * geo + 0.15 * temporal).toFixed(4));

  const relationshipType: CompositeScoreBreakdown['relationshipType'] =
    composite >= 0.88
      ? 'EXACT_OR_NEAR_DUPLICATE'
      : composite >= TAU_LINK
      ? 'SAME_INCIDENT'
      : 'UNCERTAIN_REVIEW';

  return {
    semantic: Number(semantic.toFixed(4)),
    geo,
    temporal: Number(temporal.toFixed(4)),
    composite,
    meetsLinkThreshold: composite >= TAU_LINK,
    meetsReviewThreshold: composite >= TAU_REVIEW,
    relationshipType,
  };
}

// Zero is the unavailable value in the numeric draft, alert and bottleneck fields.
export function isResolutionSample(hours: number | null): hours is number {
  return hours !== null && Number.isFinite(hours) && hours > 0;
}

function resolutionP75(samples: number[]): number {
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length * 0.75)] ?? 0;
}

const sortedPositiveCache = new WeakMap<number[], { length: number; sorted: number[] }>();

function getSortedPositiveSamples(durations: number[]): number[] {
  const cached = sortedPositiveCache.get(durations);
  if (cached && cached.length === durations.length) {
    return cached.sorted;
  }
  const sorted = durations.filter(isResolutionSample).sort((a, b) => a - b);
  sortedPositiveCache.set(durations, { length: durations.length, sorted });
  return sorted;
}

function upperBound(sorted: number[], threshold: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= threshold) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function computeHistoricalP75Hours(
  history: CaseHistory[],
  categoryId: string | null,
  _slaDays?: number
): number {
  if (!categoryId) return 0;
  const durations = history
    .filter((h) => h.category_id === categoryId)
    .map((h) => h.resolution_hours)
    .filter(isResolutionSample);
  return resolutionP75(durations);
}

export function evaluateProactiveSlaRisk(params: {
  grievance: Grievance;
  category: CategoryMaster | undefined;
  // Accepted for older callers. The intake percentile alone cannot predict remaining time.
  p75Hours?: number;
  effectiveNowIso: string;
  historicalDurations?: number[];
}): SlaAlert | null {
  const { grievance, category, effectiveNowIso, historicalDurations } = params;
  if (grievance.status === 'RESOLVED') return null;

  const nowMs = Date.parse(effectiveNowIso);
  const submittedMs = Date.parse(grievance.submitted_at);
  const dueMs = Date.parse(grievance.due_at);
  if (Number.isNaN(nowMs) || Number.isNaN(submittedMs) || Number.isNaN(dueMs)) {
    return null;
  }

  const slaDays = grievance.workflow ? (Date.parse(grievance.due_at)-Date.parse(grievance.submitted_at))/86400000 : category?.sla_days ?? 5;
  const slaHours = slaDays * 24;
  const totalWindowMs = Math.max(1, dueMs - submittedMs);
  const elapsedMs = Math.max(0, nowMs - submittedMs);
  const elapsedHours = elapsedMs / (1000 * 60 * 60);
  const elapsedRatio = elapsedMs / totalWindowMs;

  if (nowMs >= dueMs) {
    return {
      alert_id: `ALT-${grievance.id}-BREACH`,
      grievance_id: grievance.id,
      alert_type: 'SLA_BREACHED',
      predicted_hours: 0,
      sla_hours: slaHours,
      evidence_summary: `SLA breached: ${elapsedHours.toFixed(1)}h elapsed for ${grievance.category_id ?? 'UNASSIGNED'} (target ${slaHours}h). No forecast after the deadline.`,
      created_at: effectiveNowIso,
    };
  }

  // Rank total durations among cases still open at this age. Subtracting the
  // same elapsed time from each observation leaves the percentile order intact.
  let survivorCount = 0;
  let predictedHours = 0;
  if (grievance.category_id && Array.isArray(historicalDurations) && historicalDurations.length > 0) {
    const sorted = getSortedPositiveSamples(historicalDurations);
    const startIdx = upperBound(sorted, elapsedHours);
    survivorCount = sorted.length - startIdx;
    if (survivorCount > 0) {
      predictedHours = sorted[startIdx + Math.floor(survivorCount * 0.75)] ?? 0;
    }
  }
  const exceedsWindow = predictedHours * 3600000 > totalWindowMs;
  if (exceedsWindow || elapsedRatio >= 0.75) {
    const trigger = exceedsWindow
      ? `Predicted completion exceeds the deadline (${((dueMs - nowMs) / 3600000).toFixed(1)}h left).`
      : `At least 75% of the SLA window has elapsed (${elapsedHours.toFixed(1)}h).`;
    const forecast = predictedHours > 0
      ? `Conditional P75: ${predictedHours}h total, ${(predictedHours - elapsedHours).toFixed(1)}h remaining (sample size: ${survivorCount}).`
      : 'Conditional P75 unavailable: no recorded durations in this category exceed the case age.';
    return {
      alert_id: `ALT-${grievance.id}-RISK`,
      grievance_id: grievance.id,
      alert_type: 'PROACTIVE_SLA_RISK',
      predicted_hours: predictedHours,
      sla_hours: slaHours,
      evidence_summary: `Proactive SLA Risk: ${trigger} ${forecast}`,
      created_at: effectiveNowIso,
    };
  }

  return null;
}

export function computeDepartmentBottlenecksAndHotspots(params: {
  history: CaseHistory[];
  grievances: Grievance[];
  departments: DepartmentDirectory[];
  categories: CategoryMaster[];
}): { bottlenecks: DepartmentBottleneck[]; hotspots: TalukaHotspot[] } {
  const { history, grievances, departments, categories } = params;

  // Use the current assignment, location and status once per ticket. Original
  // resolution durations still belong to the historical department's P75 sample.
  const counted = new Set<string>();
  const histCountByDept = new Map<string, number>();
  const activeOpenByDept = new Map<string, number>();
  const talukaMap = new Map<
    string,
    { historical: number; active: number; categories: Map<string, number> }
  >();
  function countCase(id: string, dept: string | null, place: string, category: string, bucket: 'historical' | 'active') {
    if (counted.has(id)) return;
    counted.add(id);
    const byDept = bucket === 'active' ? activeOpenByDept : histCountByDept;
    if (dept) byDept.set(dept, (byDept.get(dept) ?? 0) + 1);
    const taluka = place || 'Nanded';
    const entry = talukaMap.get(taluka) ?? { historical: 0, active: 0, categories: new Map() };
    entry[bucket]++;
    entry.categories.set(category, (entry.categories.get(category) ?? 0) + 1);
    talukaMap.set(taluka, entry);
  }

  for (const g of grievances) {
    if (g.status === 'DRAFT') continue;
    countCase(g.id, g.department_id, g.taluka, g.category_name, g.status === 'RESOLVED' ? 'historical' : 'active');
  }

  const histDurationsByDept = new Map<string, number[]>();
  for (const h of history) {
    countCase(h.grievance_id, h.department_id, h.broad_location_taluka, h.category, 'historical');
    if (isResolutionSample(h.resolution_hours)) {
      let arr = histDurationsByDept.get(h.department_id);
      if (!arr) {
        arr = [];
        histDurationsByDept.set(h.department_id, arr);
      }
      arr.push(h.resolution_hours);
    }
  }

  const slaSumByDept = new Map<string, { sum: number; count: number }>();
  for (const c of categories) {
    if (!Number.isFinite(c.sla_days) || c.sla_days <= 0) continue;
    const agg = slaSumByDept.get(c.responsible_department_id) ?? { sum: 0, count: 0 };
    agg.sum += c.sla_days;
    agg.count += 1;
    slaSumByDept.set(c.responsible_department_id, agg);
  }

  const bottlenecks: DepartmentBottleneck[] = departments
    .map((dept) => {
      const histCount = histCountByDept.get(dept.department_id) ?? 0;
      const p75Hours = resolutionP75(histDurationsByDept.get(dept.department_id) ?? []);

      const slaAgg = slaSumByDept.get(dept.department_id);
      const slaHours = slaAgg ? Math.round((slaAgg.sum / slaAgg.count) * 24) : 0;
      const activeOpen = activeOpenByDept.get(dept.department_id) ?? 0;
      const ratio = slaHours > 0 && p75Hours > 0 ? Number((p75Hours / slaHours).toFixed(2)) : 0;
      const riskLevel: DepartmentBottleneck['risk_level'] =
        ratio >= 1.1 || activeOpen >= 2 ? 'HIGH' : ratio >= 0.8 ? 'MODERATE' : 'NOMINAL';

      return {
        department_id: dept.department_id,
        department_name: dept.department_name,
        historical_cases: histCount,
        active_open_cases: activeOpen,
        p75_hours: p75Hours,
        sla_hours: slaHours,
        bottleneck_ratio: ratio,
        risk_level: riskLevel,
      };
    })
    .sort((a, b) => b.active_open_cases - a.active_open_cases || b.bottleneck_ratio - a.bottleneck_ratio);

  const returns=recurrence(grievances);
  const recurrenceScoreByTaluka = new Map<string, number>();
  for (const x of returns) {
    if (!x.recurring) continue;
    const slashIdx = x.place.indexOf(' / ');
    if (slashIdx <= 0) continue;
    const talukaKey = x.place.slice(0, slashIdx);
    recurrenceScoreByTaluka.set(
      talukaKey,
      (recurrenceScoreByTaluka.get(talukaKey) ?? 0) + (x.episodes.length - 1)
    );
  }
  const hotspots: TalukaHotspot[] = Array.from(talukaMap.entries())
    .map(([taluka, data]) => {
      let topCat = 'General';
      let topCount = 0;
      for (const [cat, count] of data.categories.entries()) {
        if (count > topCount) {
          topCat = cat;
          topCount = count;
        }
      }
      return {
        taluka,
        historical_cases: data.historical,
        active_cases: data.active,
        top_category: topCat,
        recurrence_score: recurrenceScoreByTaluka.get(taluka.toLowerCase()) ?? 0,
      };
    })
    .sort((a, b) => b.active_cases - a.active_cases || b.historical_cases - a.historical_cases);

  return { bottlenecks, hotspots };
}
