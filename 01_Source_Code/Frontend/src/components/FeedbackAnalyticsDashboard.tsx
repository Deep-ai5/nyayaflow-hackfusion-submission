import React, { useEffect, useState } from 'react';
import { AlertTriangle, BarChart3, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type { FeedbackAnalyticsResponse } from '../../../Other_Files/shared/types';

interface FeedbackAnalyticsDashboardProps {
  isAdmin: boolean;
  onSelectGrievance?: (grievanceId: string) => void;
}

export const FeedbackAnalyticsDashboard: React.FC<FeedbackAnalyticsDashboardProps> = ({
  isAdmin,
  onSelectGrievance,
}) => {
  const [data, setData] = useState<FeedbackAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getFeedbackAnalytics(isAdmin);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load feedback analytics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAnalytics();
  }, [isAdmin]);

  return (
    <section
      aria-label="Citizen satisfaction and feedback analytics"
      className="bg-white border border-[#D4DFDA] rounded-2xl p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#D4DFDA]">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#145F57]" aria-hidden="true" />
            <h2 className="font-serif-editorial text-lg font-medium text-[#1E1E1C]">
              Citizen Satisfaction &amp; Feedback Analytics
            </h2>
          </div>
          <p className="text-xs text-[#55544F]">
            Service-quality ratings, unresolved disputes, department breakdown, and recurring dissatisfaction insights.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAnalytics()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg hover:bg-[#E8EFEA] text-[#1E1E1C] disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="px-3 py-2 bg-[#FBE7E1] border border-[#F3C4B7] rounded-xl text-xs text-[#B23A1E]"
        >
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
              <div className="text-[11px] text-[#55544F]">Total Responses</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#1E1E1C]">
                {data.total_feedback}
              </div>
            </div>
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
              <div className="text-[11px] text-[#55544F]">Average Rating</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#145F57]">
                {data.total_feedback > 0 ? `${data.average_rating.toFixed(1)} / 5` : '—'}
              </div>
            </div>
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
              <div className="text-[11px] text-[#55544F]">Completely Resolved</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#1C7A4C]">
                {data.resolved_count}
              </div>
            </div>
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
              <div className="text-[11px] text-[#55544F]">Unresolved / Disputed</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#B23A1E]">
                {data.not_resolved_count} / {data.disputed_count}
              </div>
            </div>
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
              <div className="text-[11px] text-[#55544F]">Attention Flagged</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#B23A1E]">
                {data.attention_requested_count}
              </div>
            </div>
          </div>

          {/* Service Improvement Insights */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#1E1E1C]">
              Service Improvement Insights (Recurring Dissatisfaction)
            </h3>
            {data.service_improvement_insights.length === 0 ? (
              <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-xs text-[#55544F]">
                No recurring locality or departmental dissatisfaction spikes detected yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {data.service_improvement_insights.map((ins) => (
                  <div
                    key={ins.insight_id}
                    className="p-3 bg-[#FBE7E1]/60 border border-[#F3C4B7] rounded-xl text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 font-semibold text-[#B23A1E]">
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        {ins.taluka} · {ins.department_name}
                      </span>
                      <span className="font-mono tabular-nums">
                        {ins.dissatisfied_count} low · {ins.average_rating.toFixed(1)}★
                      </span>
                    </div>
                    <p className="text-[#1E1E1C] leading-snug">{ins.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Department Breakdown Table */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#1E1E1C]">Department-Wise Feedback</h3>
            {data.department_breakdown.length === 0 ? (
              <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-xs text-[#55544F]">
                No citizen satisfaction ratings submitted yet.
              </div>
            ) : (
              <div className="border border-[#D4DFDA] rounded-xl overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F4F3F0] border-b border-[#D4DFDA] text-[#55544F]">
                    <tr>
                      <th className="py-2 px-3 font-medium">Department</th>
                      <th className="py-2 px-2 font-medium text-right">Responses</th>
                      <th className="py-2 px-2 font-medium text-right">Avg Rating</th>
                      <th className="py-2 px-2 font-medium text-right">Unresolved / Disputed</th>
                      <th className="py-2 px-3 font-medium text-right">Attention Needed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#D4DFDA]">
                    {data.department_breakdown.map((row) => (
                      <tr key={row.department_id} className="hover:bg-[#F4F3F0]/60">
                        <td className="py-2 px-3 font-medium text-[#1E1E1C]">
                          {row.department_name}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          {row.feedback_count}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-[#145F57]">
                          {row.average_rating.toFixed(1)}★
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-[#B23A1E]">
                          {row.unresolved_or_disputed_count}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {row.attention_requested_count}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Feedback Category Distribution & Recent Responses */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl space-y-1.5 text-xs">
              <div className="font-semibold text-[#1E1E1C]">Common Concerns Breakdown</div>
              {Object.entries(data.category_breakdown).map(([cat, count]) => (
                <div
                  key={cat}
                  className="flex items-center justify-between py-1 border-b border-[#D4DFDA] last:border-b-0"
                >
                  <span className="capitalize text-[#1E1E1C]">{cat.replace(/_/g, ' ')}</span>
                  <span className="font-mono tabular-nums font-semibold text-[#1E1E1C]">
                    {count}
                  </span>
                </div>
              ))}
            </div>

            <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl space-y-1.5 text-xs">
              <div className="font-semibold text-[#1E1E1C]">Recent Feedback &amp; Follow-Ups</div>
              {data.recent_feedback.length === 0 ? (
                <p className="text-[11px] text-[#55544F]">No feedback entries recorded yet.</p>
              ) : (
                data.recent_feedback.slice(0, 6).map((fb) => (
                  <div
                    key={fb.feedback_id}
                    className="p-2 bg-white border border-[#D4DFDA] rounded-lg space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectGrievance?.(fb.grievance_id)}
                        className="font-mono font-semibold text-[#145F57] hover:underline"
                      >
                        {fb.grievance_id}
                      </button>
                      <span className="font-mono tabular-nums text-[#1E1E1C]">
                        {fb.rating}/5★ · {fb.resolution_status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    {fb.comments && (
                      <p className="text-[11px] text-[#55544F] line-clamp-2">{fb.comments}</p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
};
