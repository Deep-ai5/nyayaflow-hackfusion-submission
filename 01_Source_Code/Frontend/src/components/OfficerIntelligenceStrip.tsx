import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BarChart3, Clock3, RefreshCw, ShieldAlert } from 'lucide-react';
import { api, apiJson } from '../api/client';
import type { DisputeLearningSignal, SlaAlert } from '../../../Other_Files/shared/types';

interface SlaRiskPayload {
  effective_now: string;
  demo_clock_offset_hours: number;
  alerts: SlaAlert[];
  disclaimer: string;
}

interface AdminStatsPayload {
  source: string;
  total_grievances: number;
  pending_human_review: number;
  escalated: number;
  resolved: number;
  by_taluka: Array<{ taluka: string; count: number }>;
}

interface OfficerIntelligenceStripProps {
  mode: 'sla' | 'disputes' | 'stats';
  revision?: string;
}

/**
 * Wires three live backend endpoints into the Officer Command Desk:
 *  - GET /api/v1/intelligence/sla-risk
 *  - GET /api/v1/intelligence/dispute-memory
 *  - GET /api/v1/admin/stats
 */
export const OfficerIntelligenceStrip: React.FC<OfficerIntelligenceStripProps> = ({
  mode,
  revision = '',
}) => {
  const [disputes, setDisputes] = useState<DisputeLearningSignal[]>([]);
  const [slaRisk, setSlaRisk] = useState<SlaRiskPayload | null>(null);
  const [stats, setStats] = useState<AdminStatsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'disputes') {
        const res = await api.getDisputeMemory();
        setDisputes(res.items ?? []);
      } else if (mode === 'sla') {
        const res = await apiJson<SlaRiskPayload>('/api/v1/intelligence/sla-risk');
        setSlaRisk(res);
      } else {
        const res = await apiJson<AdminStatsPayload>('/api/v1/admin/stats');
        setStats(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load live intelligence.');
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  if (mode === 'disputes') {
    return (
      <section className="tactile-card rounded-2xl p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-[#1E1E1C] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="font-serif-editorial text-lg text-[#1E1E1C] leading-tight">
                Dispute learning signals
              </h3>
              <p className="text-[11px] text-[#55544F]">
                Supporting recommendation, not policy. Highlights categories where citizens reopened repairs.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="tactile-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {error && (
          <p role="alert" className="text-[#B23A1E] bg-[#FBE7E1] border border-[#F3C4B7] rounded-xl px-3 py-2">
            {error}
          </p>
        )}

        {loading && disputes.length === 0 ? (
          <div className="space-y-2" aria-busy="true">
            <div className="samvad-skeleton h-10 w-full" />
            <div className="samvad-skeleton h-10 w-4/5" />
          </div>
        ) : disputes.length === 0 ? (
          <p className="text-[#55544F] bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl px-3 py-2.5">
            No active dispute warnings recorded in your visible scope.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {disputes.slice(0, 6).map((sig) => (
              <div
                key={`${sig.category_id}-${sig.taluka}`}
                className="p-3 rounded-xl bg-[#F1EFEA]/55 border border-[#B2CFCB] space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-[#1E1E1C]">
                    {sig.category_id} · {sig.taluka}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] font-semibold text-[#1E1E1C]">
                    {sig.live_disputes_count} reopened ({sig.live_dispute_rate_pct}%)
                  </span>
                </div>
                <p className="text-[11px] text-[#2C3D3A] leading-snug">{sig.advisory_message}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  if (mode === 'sla') {
    const breached = slaRisk?.alerts.filter((a) => a.alert_type === 'SLA_BREACHED') ?? [];
    return (
      <section className="rounded-3xl bg-column min-w-0 p-3.5 text-[12px] text-dim space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-foreground">
            <Clock3 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="text-[15px] font-semibold">Live SLA risk check</span>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Check
          </button>
        </div>

        {error && <p role="alert" className="text-[#B23A1E]">{error}</p>}

        {slaRisk && (
          <p className="tabular-nums">
            {slaRisk.alerts.length} alerts · {breached.length} breached · +{slaRisk.demo_clock_offset_hours}h clock
          </p>
        )}

        {slaRisk && slaRisk.alerts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {slaRisk.alerts.slice(0, 4).map((a) => {
              const isBreached = a.alert_type === 'SLA_BREACHED';
              return (
                <span
                  key={a.alert_id}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border font-mono text-[10px] ${
                    isBreached
                      ? 'bg-danger-tint text-danger-ink border-danger/20'
                      : 'bg-warn-tint text-warn-ink border-highlight/30'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>{a.grievance_id}</span>
                  <span>{isBreached ? 'BREACHED' : a.alert_type.replaceAll('_', ' ')}</span>
                </span>
              );
            })}
          </div>
        )}
        {slaRisk && (
          <p className="text-[11px] text-[#55544F]">{slaRisk.disclaimer}</p>
        )}
      </section>
    );
  }

  return (
    <section className="tactile-card rounded-2xl p-4 text-xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />
          <h3 className="font-serif-editorial text-lg text-[#1E1E1C] leading-tight">
            District cache snapshot
          </h3>
        </div>
        <div className="flex items-center gap-2">
          {stats && (
            <span className="font-mono text-[11px] text-[#55544F] px-2.5 py-0.5 rounded-full bg-[#E8EFEA] border border-[#D4DFDA]">
              {stats.source}
            </span>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-[#B23A1E]">{error}</p>}

      {loading && !stats ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="samvad-skeleton h-14 w-full" />
          ))}
        </div>
      ) : stats ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {[
              { label: 'Total cases', value: stats.total_grievances, tone: 'text-[#1E1E1C]' },
              { label: 'Human review', value: stats.pending_human_review, tone: 'text-[#1E1E1C]' },
              { label: 'Escalated / P1', value: stats.escalated, tone: 'text-[#C81E1E]' },
              { label: 'Resolved', value: stats.resolved, tone: 'text-[#1C7A4C]' },
            ].map((item) => (
              <div key={item.label} className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA]">
                <div className="text-[11px] text-[#55544F]">{item.label}</div>
                <div className={`font-mono tabular-nums text-xl font-semibold mt-0.5 ${item.tone}`}>
                  {item.value}
                </div>
              </div>
            ))}
          </div>
          {stats.by_taluka.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {stats.by_taluka.slice(0, 8).map((row) => (
                <span
                  key={row.taluka}
                  className="px-2.5 py-1 rounded-full bg-white border border-[#D4DFDA] text-[11px] text-[#2C3D3A] tabular-nums"
                >
                  {row.taluka}: <strong className="font-mono">{row.count}</strong>
                </span>
              ))}
            </div>
          )}
        </>
      ) : null}
    </section>
  );
};
