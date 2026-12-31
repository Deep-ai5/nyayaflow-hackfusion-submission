import type {
  Grievance,
  MapFiltersResponse,
  MapHotspotsResponse,
  MapIssueSummary,
} from '../../../Other_Files/shared/types.ts';
import type { NyayaFlowStore } from '../db/store.ts';
import { recurrence } from '../workflow/cases.ts';
import { protectedCase } from '../workflow/privacy.ts';
import { resolveNandedTalukaFromGps } from '../llm/dualEngineRouter.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';

function isMissingLoc(val?: string | null): boolean {
  const s = (val ?? '').trim();
  return !s || /^(unspecified|unknown|n\/a|none|null)$/i.test(s);
}

function summarizeClusterStatus(statuses: string[]): string {
  if (statuses.every((s) => s === 'RESOLVED')) return 'RESOLVED';
  if (statuses.some((s) => s === 'REOPENED_DISPUTE')) return 'REOPENED_DISPUTE';
  if (statuses.some((s) => s === 'NEEDS_HUMAN_INTERVENTION')) return 'NEEDS_HUMAN_INTERVENTION';
  if (statuses.some((s) => s === 'PENDING_HUMAN_REVIEW')) return 'PENDING_HUMAN_REVIEW';
  if (statuses.some((s) => s === 'IN_PROGRESS' || s === 'WORK_ORDER_DISPATCHED')) return 'IN_PROGRESS';
  return statuses[0] || 'SUBMITTED';
}

const mapFiltersCache = new WeakMap<NyayaFlowStore, { version: number; data: MapFiltersResponse }>();
const mapIssuesCache = new WeakMap<
  NyayaFlowStore,
  Map<string, { version: number; clockOffset: number; cachedAtMs: number; data: MapHotspotsResponse }>
>();
const MAP_CACHE_MAX_ENTRIES = 64;
const MAP_CACHE_TTL_MS = 5000;

export function buildMapFilters(store: NyayaFlowStore): MapFiltersResponse {
  const cached = mapFiltersCache.get(store);
  if (cached && cached.version === store.grievancesVersion) {
    return cached.data;
  }

  const grievances = Array.from(store.grievances.values()).filter((g) => g.status !== 'DRAFT');
  const categoryMap = new Map<string, string>();
  const localities = new Set<string>();
  const talukas = new Set<string>();
  const statuses = new Set<string>();
  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const c of store.getCategoriesList()) {
    categoryMap.set(c.category_id, c.category);
  }
  for (const g of grievances) {
    if (g.category_id && g.category_name) {
      categoryMap.set(g.category_id, g.category_name);
    }
    if (!protectedCase(g)) {
      if (!isMissingLoc(g.locality)) localities.add(g.locality.trim());
    }
    if (!isMissingLoc(g.taluka)) talukas.add(g.taluka.trim());
    statuses.add(g.status);
    const day = g.submitted_at.slice(0, 10);
    if (!minDate || day < minDate) minDate = day;
    if (!maxDate || day > maxDate) maxDate = day;
  }

  const result: MapFiltersResponse = {
    categories: Array.from(categoryMap.entries()).map(([category_id, category]) => ({
      category_id,
      category,
    })),
    localities: Array.from(localities).sort(),
    talukas: Array.from(talukas).sort(),
    statuses: Array.from(statuses).sort(),
    date_bounds: { min_date: minDate, max_date: maxDate },
  };
  mapFiltersCache.set(store, { version: store.grievancesVersion, data: result });
  return result;
}

export interface MapQueryParams {
  category?: string;
  locality?: string;
  taluka?: string;
  status?: string;
  from?: string;
  to?: string;
  lat?: number | null;
  lng?: number | null;
  nearbyOnly?: boolean;
  includeAdminView?: boolean;
  canAccessStaffCase?: (g: Grievance) => boolean;
  scopeKey?: string;
}

export function buildCivicIssueMap(
  store: NyayaFlowStore,
  params: MapQueryParams = {}
): MapHotspotsResponse {
  const detectedNearbyTaluka =
    typeof params.lat === 'number' && typeof params.lng === 'number'
      ? resolveNandedTalukaFromGps(params.lat, params.lng)
      : null;

  const effectiveLocalityFilter = params.locality?.trim().toLowerCase() || '';
  const effectiveTalukaFilter = (
    params.taluka?.trim() ||
    (params.nearbyOnly && detectedNearbyTaluka ? detectedNearbyTaluka : '')
  ).toLowerCase();
  const categoryFilter = params.category?.trim().toLowerCase() || '';
  const statusFilter = params.status?.trim().toUpperCase() || '';
  const fromDate = params.from?.trim() || '';
  const toDate = params.to?.trim() || '';

  const cacheableScopeKey =
    !params.includeAdminView || !params.canAccessStaffCase || params.scopeKey
      ? [
          params.includeAdminView ? `admin:${params.scopeKey ?? 'all'}` : 'public',
          categoryFilter,
          effectiveLocalityFilter,
          effectiveTalukaFilter,
          statusFilter,
          fromDate,
          toDate,
          params.nearbyOnly ? '1' : '0',
          detectedNearbyTaluka ?? '',
        ].join('|')
      : null;

  const nowMs = Date.now();
  if (cacheableScopeKey) {
    let storeCache = mapIssuesCache.get(store);
    const cached = storeCache?.get(cacheableScopeKey);
    if (
      cached &&
      cached.version === store.grievancesVersion &&
      cached.clockOffset === store.demoClockOffsetHours &&
      nowMs - cached.cachedAtMs < MAP_CACHE_TTL_MS
    ) {
      return cached.data;
    }
  }

  const allCases = Array.from(store.grievances.values()).filter((g) => g.status !== 'DRAFT');
  const accessibleForStaff = params.includeAdminView
    ? allCases.filter((g) => (params.canAccessStaffCase ? params.canAccessStaffCase(g) : true))
    : allCases;

  // Extension 6 recurring hotspot computation (only distinguishes multi-episode returns from duplicate reports)
  const recurrenceGroups = recurrence(accessibleForStaff);
  const recurrenceByGrievanceId = new Map<string, (typeof recurrenceGroups)[number]>();
  for (const grp of recurrenceGroups) {
    for (const ep of grp.episodes) {
      if (!recurrenceByGrievanceId.has(ep.id)) {
        recurrenceByGrievanceId.set(ep.id, grp);
      }
    }
    for (const sup of grp.supporting) {
      if (!recurrenceByGrievanceId.has(sup.id)) {
        recurrenceByGrievanceId.set(sup.id, grp);
      }
    }
  }

  // Filter individual grievances by date/category/taluka/locality BEFORE aggregating
  // Privacy: never filter by protected locality string (keep protected cases anonymized at taluka level)
  const filteredCases = allCases.filter((g) => {
    const safeTaluka = isMissingLoc(g.taluka) ? 'Nanded' : g.taluka.trim();
    const safeLocality = protectedCase(g)
      ? 'Protected Zone'
      : isMissingLoc(g.locality)
        ? safeTaluka
        : g.locality.trim();

    if (effectiveTalukaFilter && effectiveTalukaFilter !== 'all' && safeTaluka.toLowerCase() !== effectiveTalukaFilter) {
      return false;
    }
    if (effectiveLocalityFilter && effectiveLocalityFilter !== 'all' && safeLocality.toLowerCase() !== effectiveLocalityFilter) {
      return false;
    }
    if (categoryFilter && categoryFilter !== 'all') {
      const catMatch =
        (g.category_id ?? '').toLowerCase() === categoryFilter ||
        g.category_name.toLowerCase().includes(categoryFilter) ||
        g.subcategory_name.toLowerCase().includes(categoryFilter);
      if (!catMatch) return false;
    }
    if (fromDate && g.submitted_at.slice(0, 10) < fromDate) return false;
    if (toDate && g.submitted_at.slice(0, 10) > toDate) return false;
    return true;
  });

  // Group into aggregated incident/area markers (duplicate incident_id reports share ONE marker!)
  interface Bucket {
    summaryId: string;
    categoryId: string;
    issueCategory: string;
    taluka: string;
    approximateLocation: string;
    cases: Grievance[];
    incidentIds: Set<string>;
  }
  const buckets = new Map<string, Bucket>();

  for (const g of filteredCases) {
    const safeTaluka = isMissingLoc(g.taluka) ? 'Nanded' : g.taluka.trim();
    const safeLocality = protectedCase(g)
      ? `${safeTaluka} (Broad Area)`
      : isMissingLoc(g.locality)
        ? safeTaluka
        : g.locality.trim();
    const catId = g.category_id || 'UNCLASSIFIED';
    const catLabel = g.category_name || 'General Civic Issue';
    const bucketKey = g.incident_id
      ? `INC:${g.incident_id}`
      : `AREA:${safeTaluka.toLowerCase()}:${safeLocality.toLowerCase()}:${catId}`;

    let b = buckets.get(bucketKey);
    if (!b) {
      b = {
        summaryId: g.incident_id
          ? `MAP-${g.incident_id}`
          : `MAP-${safeTaluka.toUpperCase().replace(/[^A-Z0-9]/g, '')}-${(protectedCase(g) ? 'AREA' : safeLocality.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'LOCAL')}-${catId}`,
        categoryId: catId,
        issueCategory: catLabel,
        taluka: safeTaluka,
        approximateLocation: protectedCase(g) ? `${safeTaluka} District Area` : `${safeLocality}, ${safeTaluka}`,
        cases: [],
        incidentIds: new Set<string>(),
      };
      buckets.set(bucketKey, b);
    }
    b.cases.push(g);
    if (g.incident_id) b.incidentIds.add(g.incident_id);
  }

  const items: MapIssueSummary[] = [];
  for (const b of buckets.values()) {
    const overallStatus = summarizeClusterStatus(b.cases.map((c) => c.status));
    if (statusFilter && statusFilter !== 'ALL' && overallStatus !== statusFilter) {
      continue;
    }

    const sortedDates = b.cases
      .map((c) => c.submitted_at)
      .sort((a, z) => a.localeCompare(z));
    const latestCase = b.cases
      .slice()
      .sort((a, z) => z.submitted_at.localeCompare(a.submitted_at))[0];

    let matchingRecurring: (typeof recurrenceGroups)[number] | undefined;
    for (const c of b.cases) {
      matchingRecurring = recurrenceByGrievanceId.get(c.id);
      if (matchingRecurring) break;
    }

    const hasDuplicateCluster =
      b.incidentIds.size > 0
        ? b.cases.length > b.incidentIds.size
        : b.cases.length > 1 && !matchingRecurring?.recurring;

    // Distinct incidents: if grouped by shared incident_id, 1 incident with N related reports;
    // otherwise if recurrence engine sees distinct episodes, use episodes count else 1 aggregated area issue
    const distinctIncidentCount = matchingRecurring
      ? matchingRecurring.episodes.length
      : b.incidentIds.size > 0
        ? b.incidentIds.size
        : 1;

    const latestSafeUpdate = b.cases.some((c) => protectedCase(c))
      ? 'Protected area issue — personal and exact details withheld for privacy.'
      : redactPiiText(
          latestCase.workflow?.events?.at(-1)?.reason ||
            `${latestCase.department_name} · ${overallStatus}`
        ).slice(0, 180);

    items.push({
      summary_id: b.summaryId,
      issue_category: b.issueCategory,
      category_id: b.categoryId,
      taluka: b.taluka,
      approximate_location: b.approximateLocation,
      incident_count: distinctIncidentCount,
      related_report_count: b.cases.length,
      overall_status: overallStatus,
      first_reported_at: sortedDates[0] ?? store.getEffectiveNowIso(),
      last_updated_at: sortedDates[sortedDates.length - 1] ?? store.getEffectiveNowIso(),
      latest_update: latestSafeUpdate,
      has_duplicate_cluster: hasDuplicateCluster,
      is_recurring_hotspot: Boolean(matchingRecurring?.recurring),
      preventive_inspection_proposed: Boolean(matchingRecurring?.recurring && !matchingRecurring.decision),
      ...(detectedNearbyTaluka
        ? { nearby_match: b.taluka.toLowerCase() === detectedNearbyTaluka.toLowerCase() }
        : {}),
    });
  }

  items.sort((a, b) => {
    if (a.nearby_match && !b.nearby_match) return -1;
    if (!a.nearby_match && b.nearby_match) return 1;
    if (a.is_recurring_hotspot && !b.is_recurring_hotspot) return -1;
    if (!a.is_recurring_hotspot && b.is_recurring_hotspot) return 1;
    return b.related_report_count - a.related_report_count || b.last_updated_at.localeCompare(a.last_updated_at);
  });

  const nowIso = store.getEffectiveNowIso();
  let adminView: MapHotspotsResponse['admin_view'] | undefined;
  if (params.includeAdminView) {
    const locMap = new Map<string, { locality: string; taluka: string; incident_count: number; report_count: number; pending_or_overdue: number }>();
    for (const item of items) {
      const key = `${item.taluka}:${item.approximate_location}`;
      const existing = locMap.get(key) ?? {
        locality: item.approximate_location,
        taluka: item.taluka,
        incident_count: 0,
        report_count: 0,
        pending_or_overdue: 0,
      };
      existing.incident_count += item.incident_count;
      existing.report_count += item.related_report_count;
      if (item.overall_status !== 'RESOLVED') existing.pending_or_overdue += 1;
      locMap.set(key, existing);
    }

    const overdueCountByTalukaCat = new Map<string, number>();
    for (const g of accessibleForStaff) {
      if (g.status !== 'RESOLVED' && g.due_at <= nowIso) {
        const key = `${g.taluka.toLowerCase()}\0${g.category_id || 'UNCLASSIFIED'}`;
        overdueCountByTalukaCat.set(key, (overdueCountByTalukaCat.get(key) ?? 0) + 1);
      }
    }

    const pendingOrOverdueClusters = items
      .filter((it) => it.overall_status !== 'RESOLVED')
      .map((it) => {
        const overdue =
          overdueCountByTalukaCat.get(`${it.taluka.toLowerCase()}\0${it.category_id}`) ?? 0;
        return {
          summary_id: it.summary_id,
          taluka: it.taluka,
          approximate_location: it.approximate_location,
          issue_category: it.issue_category,
          pending_count: it.related_report_count,
          overdue_count: overdue,
        };
      })
      .slice(0, 12);

    const recurringAreas = recurrenceGroups
      .filter((x) => x.recurring)
      .map((x) => {
        const last = x.episodes.at(-1)!;
        const g = store.grievances.get(last.id);
        return {
          taluka: g?.taluka ?? 'Nanded',
          locality: g && !protectedCase(g) ? g.locality : 'Broad Area',
          category_family: x.place.split(' / ').at(-1) ?? 'Civic Issue',
          distinct_incidents_count: x.episodes.length,
          raw_reports_count: x.reports,
          proposed_action: x.hypothesis,
          status: x.decision?.toUpperCase() ?? 'PENDING_REVIEW',
        };
      });

    const preventiveInspectionAreas = recurrenceGroups
      .filter((x) => x.recurring)
      .map((x) => {
        const last = x.episodes.at(-1)!;
        const g = store.grievances.get(last.id);
        return {
          finding_id: last.id,
          taluka: g?.taluka ?? 'Nanded',
          locality: g && !protectedCase(g) ? g.locality : 'Broad Area',
          category_family: x.place.split(' / ').at(-1) ?? 'Civic Issue',
          status: x.decision?.toUpperCase() ?? 'PENDING_REVIEW',
          proposed_action: x.hypothesis,
        };
      });

    adminView = {
      locality_distribution: Array.from(locMap.values()).sort((a, b) => b.report_count - a.report_count),
      recurring_areas: recurringAreas,
      pending_or_overdue_clusters: pendingOrOverdueClusters,
      preventive_inspection_areas: preventiveInspectionAreas,
    };
  }

  const response: MapHotspotsResponse = {
    items,
    total_markers: items.length,
    total_reports_represented: items.reduce((sum, it) => sum + it.related_report_count, 0),
    detected_nearby_taluka: detectedNearbyTaluka,
    privacy_notice: 'Public map markers show approximate area & category only — exact citizen names, phones, addresses, and sensitive descriptions are stripped.',
    ...(adminView ? { admin_view: adminView } : {}),
  };

  if (cacheableScopeKey) {
    let storeCache = mapIssuesCache.get(store);
    if (!storeCache) {
      storeCache = new Map();
      mapIssuesCache.set(store, storeCache);
    }
    if (storeCache.size >= MAP_CACHE_MAX_ENTRIES) {
      const oldest = storeCache.keys().next().value;
      if (oldest !== undefined) storeCache.delete(oldest);
    }
    storeCache.set(cacheableScopeKey, {
      version: store.grievancesVersion,
      clockOffset: store.demoClockOffsetHours,
      cachedAtMs: nowMs,
      data: response,
    });
  }

  return response;
}
