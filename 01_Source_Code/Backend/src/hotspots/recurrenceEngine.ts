import type {
  CaseHistory,
  CategoryMaster,
  Grievance,
  IncidentGroupCluster,
  RecurringHotspotFinding,
  TalukaHotspot,
} from '../../../Other_Files/shared/types.ts';

export const DEFAULT_RECURRENCE_WINDOW_DAYS = 180;
export const DEFAULT_MIN_RETURNS = 2; // 3 total distinct incidents = 2 returns after repair
export const DEFAULT_DEDUPE_DAYS = 14;

/**
 * Maps civic categories into related problem families so a water leak followed by
 * road damage in the same locality can point to the same underlying pipe/infrastructure issue.
 */
export function resolveCategoryFamily(categoryId: string | null, categoryName: string): string {
  const id = (categoryId ?? '').toUpperCase();
  const text = (categoryName ?? '').toLowerCase();
  if (
    ['C001', 'C002', 'C003', 'C004', 'C005', 'C008'].includes(id) ||
    text.includes('water') ||
    text.includes('pipe') ||
    text.includes('leak') ||
    text.includes('road') ||
    text.includes('pothole') ||
    text.includes('drain') ||
    text.includes('sewer')
  ) {
    return 'WATER_ROAD_SUBSURFACE';
  }
  if (['C009', 'C010', 'C011'].includes(id) || text.includes('electr') || text.includes('light') || text.includes('wire')) {
    return 'POWER_LIGHTING';
  }
  if (['C006', 'C007'].includes(id) || text.includes('garbage') || text.includes('sanit') || text.includes('waste')) {
    return 'SANITATION_WASTE';
  }
  return categoryId || categoryName || 'GENERAL';
}

interface UnifiedReport {
  id: string;
  taluka: string;
  locality: string;
  category_id: string | null;
  category_family: string;
  submitted_at: string;
  submitted_ms: number;
  repaired_at: string | null;
  repaired_ms: number | null;
  source: 'live' | 'history';
}

/**
 * Two-stage Recurring Hotspot Detector (Extension 6):
 * Stage 1: Group duplicate reports of the same ongoing incident into one cluster
 *          (same taluka + locality + category_family while unrepaired or within 14 days).
 * Stage 2: Detect recurring DISTINCT incidents over time in the same locality + related family,
 *          where a new incident arrives AFTER a previous incident was repaired.
 *          Threshold assumption: 2+ returns (3+ distinct incidents) within 180 days.
 */
export function detectRecurringHotspots(params: {
  grievances: Grievance[];
  history: CaseHistory[];
  categories?: CategoryMaster[];
  windowDays?: number;
  minReturns?: number;
  dedupeDays?: number;
  existingDecisions?: Map<string, { status: RecurringHotspotFinding['status']; reviewed_by?: string | null; reviewed_at?: string | null }>;
}): {
  incident_clusters: IncidentGroupCluster[];
  findings: RecurringHotspotFinding[];
  by_taluka: Map<string, { distinct_incidents: number; duplicates_suppressed: number; hotspot_count: number }>;
} {
  const windowDays = params.windowDays ?? DEFAULT_RECURRENCE_WINDOW_DAYS;
  const minReturns = params.minReturns ?? DEFAULT_MIN_RETURNS;
  const dedupeDays = params.dedupeDays ?? DEFAULT_DEDUPE_DAYS;
  const dedupeMs = dedupeDays * 24 * 60 * 60 * 1000;
  const windowMs = windowDays * 24 * 60 * 60 * 1000;

  const reports: UnifiedReport[] = [];

  for (const g of params.grievances) {
    const subMs = Date.parse(g.submitted_at);
    if (Number.isNaN(subMs)) continue;
    const isResolved = g.status === 'RESOLVED';
    const repIso = isResolved ? (g.citizen_confirmed_at ?? g.due_at ?? g.submitted_at) : null;
    const repMs = repIso ? Date.parse(repIso) : null;
    reports.push({
      id: g.id,
      taluka: (g.taluka || 'Unspecified').trim(),
      locality: (g.locality || 'Unspecified').trim(),
      category_id: g.category_id,
      category_family: resolveCategoryFamily(g.category_id, `${g.category_name} ${g.subcategory_name}`),
      submitted_at: g.submitted_at,
      submitted_ms: subMs,
      repaired_at: repIso,
      repaired_ms: repMs && !Number.isNaN(repMs) ? repMs : null,
      source: 'live',
    });
  }

  for (const h of params.history) {
    const subMs = Date.parse(h.submission_date);
    if (Number.isNaN(subMs)) continue;
    const repMs = h.resolution_date ? Date.parse(h.resolution_date) : null;
    reports.push({
      id: h.grievance_id,
      taluka: (h.broad_location_taluka || 'Unspecified').trim(),
      locality: (h.broad_location_locality || 'Unspecified').trim(),
      category_id: h.category_id,
      category_family: resolveCategoryFamily(h.category_id, `${h.category} ${h.subcategory}`),
      submitted_at: h.submission_date,
      submitted_ms: subMs,
      repaired_at: h.resolution_date || null,
      repaired_ms: repMs && !Number.isNaN(repMs) ? repMs : null,
      source: 'history',
    });
  }

  // Group by (taluka, locality, category_family) and sort chronologically
  const buckets = new Map<string, UnifiedReport[]>();
  for (const r of reports) {
    if (r.locality.toLowerCase() === 'unspecified') continue;
    const key = `${r.taluka.toLowerCase()}::${r.locality.toLowerCase()}::${r.category_family}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(r);
  }

  const incident_clusters: IncidentGroupCluster[] = [];
  const findings: RecurringHotspotFinding[] = [];
  const by_taluka = new Map<string, { distinct_incidents: number; duplicates_suppressed: number; hotspot_count: number }>();

  for (const [bucketKey, list] of buckets.entries()) {
    list.sort((a, b) => a.submitted_ms - b.submitted_ms);
    const localClusters: IncidentGroupCluster[] = [];

    // STAGE 1: Deduplicate reports of one ongoing incident into one cluster
    for (const r of list) {
      const current = localClusters[localClusters.length - 1];
      let mergesIntoCurrent = false;
      if (current) {
        const lastMs = Date.parse(current.last_reported_at);
        const repMs = current.repaired_at ? Date.parse(current.repaired_at) : null;
        if (repMs !== null && !Number.isNaN(repMs)) {
          // Prior incident was repaired BEFORE this report arrived -> NEW distinct incident!
          mergesIntoCurrent = r.submitted_ms <= repMs;
        } else {
          // Still open/unrepaired and close in time -> duplicate report of same incident
          mergesIntoCurrent = r.submitted_ms - lastMs <= dedupeMs;
        }
      }

      if (mergesIntoCurrent && current) {
        current.case_ids.push(r.id);
        current.report_count += 1;
        current.last_reported_at = r.submitted_at;
        if (r.category_id && !current.category_ids.includes(r.category_id)) {
          current.category_ids.push(r.category_id);
        }
        if (r.repaired_at && (!current.repaired_at || Date.parse(r.repaired_at) > Date.parse(current.repaired_at))) {
          current.repaired_at = r.repaired_at;
        }
      } else {
        localClusters.push({
          cluster_id: `CLU-${bucketKey.replace(/[^a-z0-9]/gi, '').slice(0, 12).toUpperCase()}-${localClusters.length + 1}`,
          taluka: r.taluka,
          locality: r.locality,
          category_family: r.category_family,
          category_ids: r.category_id ? [r.category_id] : [],
          first_reported_at: r.submitted_at,
          last_reported_at: r.submitted_at,
          repaired_at: r.repaired_at,
          case_ids: [r.id],
          report_count: 1,
        });
      }
    }

    incident_clusters.push(...localClusters);

    const tKey = list[0].taluka;
    const tStats = by_taluka.get(tKey) ?? { distinct_incidents: 0, duplicates_suppressed: 0, hotspot_count: 0 };
    tStats.distinct_incidents += localClusters.length;
    tStats.duplicates_suppressed += Math.max(0, list.length - localClusters.length);

    // STAGE 2: Detect recurring distinct incidents after prior repair within windowDays
    if (localClusters.length >= minReturns + 1) {
      const latest = localClusters[localClusters.length - 1];
      const latestMs = Date.parse(latest.first_reported_at);
      const inWindow = localClusters.filter(
        (c) => latestMs - Date.parse(c.first_reported_at) <= windowMs
      );

      // Count distinct incidents that began after an earlier incident was marked repaired
      let returnsAfterRepair = 0;
      for (let i = 1; i < inWindow.length; i++) {
        const prev = inWindow[i - 1];
        const curr = inWindow[i];
        if (prev.repaired_at && Date.parse(curr.first_reported_at) > Date.parse(prev.repaired_at)) {
          returnsAfterRepair += 1;
        }
      }

      if (returnsAfterRepair >= minReturns) {
        const findingId = `HST-${bucketKey.replace(/[^a-z0-9]/gi, '-').toUpperCase().slice(0, 28)}`;
        const prior = params.existingDecisions?.get(findingId);
        const rawReports = inWindow.reduce((sum, c) => sum + c.report_count, 0);
        const citedIds = inWindow.flatMap((c) => c.case_ids).slice(0, 12);
        const incDates = inWindow.map((c) => c.first_reported_at.slice(0, 10));

        findings.push({
          finding_id: findingId,
          taluka: list[0].taluka,
          locality: list[0].locality,
          category_family: list[0].category_family,
          distinct_incidents_count: inWindow.length,
          raw_reports_count: rawReports,
          duplicate_reports_suppressed: Math.max(0, rawReports - inWindow.length),
          return_count_within_window: returnsAfterRepair,
          window_days: windowDays,
          threshold_assumption_note: `Assumption: flagged when >= ${minReturns} returns occur after prior repair within ${windowDays} days (not a statutory rule).`,
          cited_case_ids: citedIds,
          incident_dates: incDates,
          uncertainty_statement:
            'Shared locality does not prove the same physical asset/pipe failed. Field inspection is required to confirm root cause.',
          proposed_action: `Schedule preventive inspection for ${list[0].category_family.replace(/_/g, ' ').toLowerCase()} assets in ${list[0].locality}, ${list[0].taluka} (officer approval required — no auto-dispatch).`,
          status: prior?.status ?? 'PENDING_REVIEW',
          reviewed_by: prior?.reviewed_by ?? null,
          reviewed_at: prior?.reviewed_at ?? null,
        });
        tStats.hotspot_count += 1;
      }
    }

    by_taluka.set(tKey, tStats);
  }

  findings.sort((a, b) => b.distinct_incidents_count - a.distinct_incidents_count);
  return { incident_clusters, findings, by_taluka };
}

export function enrichTalukaHotspotsWithRecurrence(
  hotspots: TalukaHotspot[],
  byTaluka: Map<string, { distinct_incidents: number; duplicates_suppressed: number; hotspot_count: number }>
): TalukaHotspot[] {
  return hotspots.map((h) => {
    const rec = byTaluka.get(h.taluka);
    if (!rec) return h;
    return {
      ...h,
      distinct_incidents: rec.distinct_incidents,
      duplicate_reports_suppressed: rec.duplicates_suppressed,
      recurring_hotspot_count: rec.hotspot_count,
      // Score reflects DISTINCT recurring incidents rather than raw duplicate report counts
      recurrence_score: Number(
        (rec.hotspot_count * 4 + Math.min(rec.distinct_incidents, 20) * 0.5).toFixed(1)
      ),
    };
  });
}
