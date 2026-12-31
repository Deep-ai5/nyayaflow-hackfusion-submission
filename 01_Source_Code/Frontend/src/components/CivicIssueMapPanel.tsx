import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Compass, Filter, LocateFixed, MapPin, ShieldCheck } from 'lucide-react';
import { api } from '../api/client';
import type {
  LanguageCode,
  MapFiltersResponse,
  MapHotspotsResponse,
  TalukaHotspot,
} from '../../../Other_Files/shared/types';
import { NandedGisMap } from './NandedGisMap';

interface CivicIssueMapPanelProps {
  lang?: LanguageCode;
  isStaff?: boolean;
  onSelectTalukaForQueue?: (taluka: string) => void;
}

export const CivicIssueMapPanel: React.FC<CivicIssueMapPanelProps> = ({
  lang = 'en',
  isStaff = false,
  onSelectTalukaForQueue,
}) => {
  const [filtersMeta, setFiltersMeta] = useState<MapFiltersResponse | null>(null);
  const [data, setData] = useState<MapHotspotsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState<string>('all');
  const [taluka, setTaluka] = useState<string>('ALL');
  const [locality, setLocality] = useState<string>('all');
  const [status, setStatus] = useState<string>('ALL');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [nearbyEnabled, setNearbyEnabled] = useState(false);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [geoMessage, setGeoMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getMapFilters()
      .then((res) => {
        if (active) setFiltersMeta(res);
      })
      .catch(() => {
        // fallback cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  const initialLoadRef = useRef(true);

  useEffect(() => {
    let active = true;
    const runFetch = () => {
      if (!active) return;
      setLoading(true);
      setError(null);
      api
        .getMapIssues({
          category,
          locality,
          taluka,
          status,
          from: fromDate || undefined,
          to: toDate || undefined,
          nearby: nearbyEnabled,
          lat: gpsCoords?.lat,
          lng: gpsCoords?.lng,
        })
        .then((res) => {
          if (active) setData(res);
        })
        .catch((err) => {
          if (active) {
            setError(err instanceof Error ? err.message : 'Unable to load civic issue map.');
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };

    if (initialLoadRef.current) {
      initialLoadRef.current = false;
      runFetch();
      return () => {
        active = false;
      };
    }

    const timer = window.setTimeout(runFetch, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [category, locality, taluka, status, fromDate, toDate, nearbyEnabled, gpsCoords]);

  const handleRequestLocation = () => {
    setGeoMessage(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoMessage('Browser geolocation unavailable; select a taluka or locality instead.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({
          lat: Number(pos.coords.latitude.toFixed(4)),
          lng: Number(pos.coords.longitude.toFixed(4)),
        });
        setNearbyEnabled(true);
        setGeoMessage('Showing issues around your shared approximate taluka.');
      },
      () => {
        setGeoMessage('Location access was skipped. You can filter by locality or taluka anytime.');
      },
      { enableHighAccuracy: false, timeout: 6000 }
    );
  };

  const resetFilters = () => {
    setCategory('all');
    setTaluka('ALL');
    setLocality('all');
    setStatus('ALL');
    setFromDate('');
    setToDate('');
    setNearbyEnabled(false);
    setGpsCoords(null);
    setGeoMessage(null);
  };

  const synthesizedTalukaHotspots: TalukaHotspot[] = useMemo(() => {
    const byTaluka = new Map<
      string,
      { active: number; total: number; topCat: string; topScore: number; recurring: number }
    >();
    for (const item of data?.items ?? []) {
      const current = byTaluka.get(item.taluka) ?? {
        active: 0,
        total: 0,
        topCat: item.issue_category,
        topScore: 0,
        recurring: 0,
      };
      const openIncidents = item.overall_status === 'RESOLVED' ? 0 : item.incident_count;
      current.active += openIncidents;
      current.total += item.incident_count;
      if (item.incident_count >= current.topScore) {
        current.topScore = item.incident_count;
        current.topCat = item.issue_category;
      }
      if (item.is_recurring_hotspot) {
        current.recurring += 1;
      }
      byTaluka.set(item.taluka, current);
    }
    return Array.from(byTaluka.entries()).map(([name, agg]) => ({
      taluka: name,
      active_cases: agg.active,
      historical_cases: agg.total,
      top_category: agg.topCat,
      recurrence_score: agg.recurring * 3 + agg.active,
    }));
  }, [data]);

  const title =
    lang === 'mr'
      ? 'नागरिक समस्या नकाशा (एकत्रित व गोपनीय)'
      : lang === 'hi'
        ? 'नागरिक समस्या मानचित्र (एकत्रित व गोपनीय)'
        : 'Interactive Civic Issue Map';

  return (
    <section
      aria-label={title}
      lang={lang}
      className="bg-white border border-[#D4DFDA] rounded-2xl p-4 sm:p-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#D4DFDA]">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Compass className="w-4 h-4 text-[#145F57] shrink-0" aria-hidden="true" />
            <h2 className="font-serif-editorial text-lg font-medium text-[#1E1E1C]">{title}</h2>
          </div>
          <p className="text-xs text-[#55544F] leading-relaxed">
            Aggregated civic issue markers across Nanded localities with duplicate-incident consolidation and Extension 6 hotspot signals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRequestLocation}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap ${
              nearbyEnabled
                ? 'bg-[#145F57] text-white border-[#145F57]'
                : 'bg-[#F4F3F0] text-[#1E1E1C] border-[#D4DFDA] hover:bg-[#E8EFEA]'
            }`}
          >
            <LocateFixed className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{nearbyEnabled ? 'Nearby Active' : 'Show Nearby (Optional)'}</span>
          </button>
          {(category !== 'all' ||
            taluka !== 'ALL' ||
            locality !== 'all' ||
            status !== 'ALL' ||
            fromDate ||
            toDate ||
            nearbyEnabled) && (
            <button
              type="button"
              onClick={resetFilters}
              className="px-3 py-1.5 text-xs font-medium text-[#1E1E1C] bg-white border border-[#D4DFDA] rounded-lg hover:bg-[#F4F3F0] whitespace-nowrap"
            >
              Clear Filters
            </button>
          )}
        </div>
      </div>

      {/* Privacy Notice Banner */}
      <div className="px-3 py-2 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-[11px] text-[#2C3D3A] flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-[#145F57] shrink-0" aria-hidden="true" />
        <span>
          {data?.privacy_notice ??
            'Public privacy mode: only aggregated area markers are shown. Citizen names, phone numbers, exact addresses, and sensitive descriptions are hidden.'}
        </span>
      </div>

      {geoMessage && (
        <div className="text-xs text-[#145F57] font-medium px-1">{geoMessage}</div>
      )}

      {/* Filter Bar */}
      <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
          <span className="flex items-center gap-1">
            <Filter className="w-3 h-3" aria-hidden="true" />
            Category
          </span>
          <select
            aria-label="Filter map by category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
          >
            <option value="all">All Categories</option>
            {(filtersMeta?.categories ?? []).map((cat) => (
              <option key={cat.category_id} value={cat.category}>
                {cat.category}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
          <span>Taluka</span>
          <select
            aria-label="Filter map by taluka"
            value={taluka}
            onChange={(e) => setTaluka(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
          >
            <option value="ALL">All Talukas</option>
            {(filtersMeta?.talukas ?? []).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
          <span>Approximate Locality</span>
          <select
            aria-label="Filter map by locality"
            value={locality}
            onChange={(e) => setLocality(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
          >
            <option value="all">All Localities</option>
            {(filtersMeta?.localities ?? []).map((loc) => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
          <span>Overall Status</span>
          <select
            aria-label="Filter map by status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
          >
            <option value="ALL">All Statuses</option>
            {(filtersMeta?.statuses ?? []).map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
            <span>From</span>
            <input
              type="date"
              aria-label="Filter map from date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full px-2 py-1.5 text-xs bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
            />
          </label>
          <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
            <span>To</span>
            <input
              type="date"
              aria-label="Filter map to date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full px-2 py-1.5 text-xs bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
            />
          </label>
        </div>
      </div>

      {/* KPI Strip (Tabular Numerals) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
          <div className="text-[11px] text-[#55544F]">Area Markers</div>
          <div className="text-lg font-mono font-semibold tabular-nums text-[#1E1E1C]">
            {data?.total_markers ?? 0}
          </div>
        </div>
        <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
          <div className="text-[11px] text-[#55544F]">Distinct Incidents</div>
          <div className="text-lg font-mono font-semibold tabular-nums text-[#1E1E1C]">
            {(data?.items ?? []).reduce((sum, i) => sum + i.incident_count, 0)}
          </div>
        </div>
        <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
          <div className="text-[11px] text-[#55544F]">Related Reports</div>
          <div className="text-lg font-mono font-semibold tabular-nums text-[#1E1E1C]">
            {data?.total_reports_represented ?? 0}
          </div>
        </div>
        <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
          <div className="text-[11px] text-[#55544F]">Recurring Hotspots</div>
          <div className="text-lg font-mono font-semibold tabular-nums text-[#B23A1E]">
            {(data?.items ?? []).filter((i) => i.is_recurring_hotspot).length}
          </div>
        </div>
      </div>

      {/* Nanded District 16-Taluka Interactive Spatial Map */}
      <NandedGisMap
        hotspots={synthesizedTalukaHotspots}
        selectedTaluka={taluka}
        onSelectTaluka={(selected) => {
          setTaluka(selected);
          if (selected !== 'ALL') onSelectTalukaForQueue?.(selected);
        }}
      />

      {error && (
        <div
          role="alert"
          className="px-3 py-2 bg-[#FBE7E1] border border-[#F3C4B7] rounded-xl text-xs text-[#B23A1E]"
        >
          {error}
        </div>
      )}

      {/* Aggregated Issue Markers List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <h3 className="font-semibold text-[#1E1E1C]">
            Aggregated Issue Markers ({data?.items.length ?? 0})
          </h3>
          {loading && <span className="text-[#55544F] font-mono">Updating map…</span>}
        </div>

        {!loading && (!data || data.items.length === 0) ? (
          <div className="p-6 text-center text-xs text-[#55544F] border border-[#D4DFDA] rounded-xl bg-[#F4F3F0]/50">
            No aggregated civic issues match the active filters.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {(data?.items ?? []).map((item) => (
              <article
                key={item.summary_id}
                className="p-3.5 border border-[#D4DFDA] rounded-xl bg-white space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#145F57] shrink-0" aria-hidden="true" />
                      <h4 className="text-xs font-semibold text-[#1E1E1C] truncate">
                        {item.issue_category}
                      </h4>
                    </div>
                    <div className="text-[11px] text-[#55544F] mt-0.5">
                      {item.approximate_location}
                      {item.taluka !== 'Unspecified' && ` · ${item.taluka}`}
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-mono font-semibold shrink-0 ${
                      item.overall_status === 'RESOLVED'
                        ? 'text-[#1C7A4C]'
                        : item.is_recurring_hotspot
                          ? 'text-[#B23A1E]'
                          : 'text-[#1E1E1C]'
                    }`}
                  >
                    {item.overall_status}
                  </span>
                </div>

                <div className="text-[11px] font-mono tabular-nums text-[#2C3D3A] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>{item.incident_count} incident{item.incident_count === 1 ? '' : 's'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{item.related_report_count} report{item.related_report_count === 1 ? '' : 's'}</span>
                  <span aria-hidden="true">·</span>
                  <span>First: {new Date(item.first_reported_at).toLocaleDateString()}</span>
                  <span aria-hidden="true">·</span>
                  <span>Updated: {new Date(item.last_updated_at).toLocaleDateString()}</span>
                </div>

                <p className="text-[11px] text-[#55544F] leading-snug">{item.latest_update}</p>

                {(item.has_duplicate_cluster || item.is_recurring_hotspot || item.preventive_inspection_proposed) && (
                  <div className="pt-1.5 border-t border-[#E8EFEA] text-[11px] font-medium flex flex-wrap gap-x-2 gap-y-0.5">
                    {item.has_duplicate_cluster && (
                      <span className="text-[#145F57]">
                        Duplicate reports consolidated into 1 incident
                      </span>
                    )}
                    {item.is_recurring_hotspot && (
                      <span className="text-[#B23A1E]">
                        Extension 6 Recurring Area Hotspot
                      </span>
                    )}
                    {item.preventive_inspection_proposed && (
                      <span className="text-[#1E1E1C]">
                        Preventive Inspection Recommended
                      </span>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Staff / Administrative Spatial Insights View */}
      {(isStaff || data?.admin_view) && data?.admin_view && (
        <div className="pt-4 border-t border-[#D4DFDA] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
              Administrative Spatial Insights
            </h3>
            <span className="text-[11px] text-[#55544F]">
              Visible to authorized Officers, Supervisors &amp; Administrators
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {/* Locality Distribution */}
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl space-y-1.5">
              <div className="font-semibold text-[#1E1E1C]">Locality-wise Distribution</div>
              {data.admin_view.locality_distribution.slice(0, 5).map((loc) => (
                <div
                  key={`${loc.taluka}-${loc.locality}`}
                  className="flex items-center justify-between gap-2 text-[11px] py-1 border-b border-[#D4DFDA] last:border-b-0"
                >
                  <span className="text-[#1E1E1C] truncate">
                    {loc.locality} ({loc.taluka})
                  </span>
                  <span className="font-mono tabular-nums text-[#55544F] shrink-0">
                    {loc.incident_count} inc · {loc.report_count} rep · {loc.pending_or_overdue} pending
                  </span>
                </div>
              ))}
            </div>

            {/* Recurring & Preventive Inspection Areas */}
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl space-y-1.5">
              <div className="font-semibold text-[#1E1E1C]">
                Recurring &amp; Preventive Inspection Areas (Extension 6)
              </div>
              {data.admin_view.recurring_areas.length === 0 ? (
                <p className="text-[11px] text-[#55544F]">
                  No recurring areas above threshold under current filters.
                </p>
              ) : (
                data.admin_view.recurring_areas.slice(0, 5).map((area, idx) => (
                  <div
                    key={`${area.taluka}-${area.locality}-${idx}`}
                    className="text-[11px] py-1 border-b border-[#D4DFDA] last:border-b-0 space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2 font-medium text-[#1E1E1C]">
                      <span>
                        {area.taluka} / {area.locality} · {area.category_family}
                      </span>
                      <span className="font-mono tabular-nums text-[#B23A1E]">
                        {area.distinct_incidents_count} distinct
                      </span>
                    </div>
                    {area.proposed_action && (
                      <div className="text-[#55544F]">{area.proposed_action}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
