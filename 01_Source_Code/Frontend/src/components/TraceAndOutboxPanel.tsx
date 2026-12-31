import React, { useState } from 'react';
import { api } from '../api/client';
import type {
  AuditLog,
  ExternalTraceLinks,
  Grievance,
  ObservabilityPlatformStatus,
  OutboxMessage,
} from '../../../Other_Files/shared/types';
import { AnimatedTabs } from '../../components/ui/animated-tabs';
import { PublicTraceLinksBanner } from '../../components/ui/public-trace-links-banner';
import { AuditTrailTimeline } from './AuditTrailTimeline';
import { DeliveryReceipts, DeliveryStatus } from './DeliveryReceipts';
import { ExpectedPipelineView } from './ExpectedPipelineView';
import { AgentReasoningChain } from './AgentReasoningChain';
import { GrievanceJourneyTimeline } from './GrievanceJourneyTimeline';
import { SvgChevron, SvgNodeGraph, SvgShieldSeal } from './icons/BespokeIcons';

interface TraceAndOutboxPanelProps {
  selectedGrievance: Grievance | null;
  outbox: OutboxMessage[];
  outboxTotal?: number;
  auditLogs: AuditLog[];
  auditLogsTotal?: number;
  observability?: ObservabilityPlatformStatus | null;
  onOpenPublicTrace?: (traceId: string) => void;
  onRefreshAll?: () => Promise<void>;
}

type TraceViewMode = 'pipeline' | 'timeline' | 'spans' | 'json';

export const TraceAndOutboxPanel: React.FC<TraceAndOutboxPanelProps> = ({
  selectedGrievance,
  outbox,
  outboxTotal,
  auditLogs,
  auditLogsTotal,
  observability,
  onOpenPublicTrace,
  onRefreshAll,
}) => {
  const totalOutboxCount = typeof outboxTotal === 'number' ? outboxTotal : outbox.length;
  const totalAuditLogsCount = typeof auditLogsTotal === 'number' ? auditLogsTotal : auditLogs.length;
  const [drawerTab, setDrawerTab] = useState<'outbox' | 'audit'>('outbox');
  const [viewMode, setViewMode] = useState<TraceViewMode>('pipeline');
  const [expandedSpanId, setExpandedSpanId] = useState<string | null>(null);
  const [expandedOutboxId, setExpandedOutboxId] = useState<string | null>(null);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);
  const [showBottomDrawer, setShowBottomDrawer] = useState<boolean>(false);
  const [traceJson, setTraceJson] = useState<{ key: string; text: string } | null>(null);
  const [syncedLinksByTrace, setSyncedLinksByTrace] = useState<
    Record<string, ExternalTraceLinks>
  >({});

  const activeExternalTraces = selectedGrievance?.external_traces
    ? syncedLinksByTrace[selectedGrievance.trace_id] ?? selectedGrievance.external_traces
    : undefined;

  const traceId = selectedGrievance?.trace_id;
  const traceKey = `${traceId}:${selectedGrievance?.case_version}`;
  React.useEffect(() => {
    setTraceJson(null);
    if (viewMode !== 'json' || !traceId) return;
    let active = true;
    void api.getSanitizedTrace(traceId).then(
      res => { if (active) setTraceJson({ key: traceKey, text: JSON.stringify(res, null, 2) }); },
      () => { if (active) setTraceJson({ key: traceKey, text: 'Public trace unavailable. Reopen this tab to retry.' }); },
    );
    return () => { active = false; };
  }, [viewMode, traceId, traceKey]);

  const handleSyncExternalLinks = async (traceId: string) => {
    const res = await api.syncTraceLinks(traceId);
    if (res.external_traces) {
      setSyncedLinksByTrace((prev) => ({
        ...prev,
        [traceId]: res.external_traces!,
      }));
    }
    if (onRefreshAll) {
      await onRefreshAll();
    }
  };

  return (
    <aside
      aria-label="Agent Trace, Public Links, and Audit Inspector"
      className="flex flex-col tactile-panel rounded-2xl overflow-hidden h-full"
    >
      {/* Panel Header */}
      <div className="px-4 py-3.5 border-b border-[#D4DFDA] bg-[#F4F3F0] space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <SvgNodeGraph className="w-4 h-4 text-[#1E1E1C] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-serif-editorial text-lg font-medium text-[#1E1E1C] leading-none">
                Live Proof &amp; Audit Trail
              </h2>
              <p className="text-[11px] text-[#55544F] mt-0.5 flex flex-wrap items-center gap-x-1.5">
                <span>AI Steps &amp; Public Trace Links</span>
                {selectedGrievance && (
                  <span className="font-mono text-[#2C3D3A]">· {selectedGrievance.trace_id}</span>
                )}
              </p>
            </div>
          </div>
          {selectedGrievance && onOpenPublicTrace && (
            <button
              type="button"
              onClick={() => onOpenPublicTrace(selectedGrievance.trace_id)}
              title="Open shareable unauthenticated Public Trace Page"
              className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap shrink-0"
            >
              Open Full Trace
            </button>
          )}
        </div>

        {selectedGrievance && (
          <AnimatedTabs
            size="sm"
            ariaLabel="Observability inspector views"
            value={viewMode}
            onChange={(id) => setViewMode(id)}
            className="max-sm:!grid max-sm:grid-cols-2 max-sm:!rounded-2xl"
            items={[
              { id: 'pipeline', label: 'AI Flow (5 Steps)' },
              { id: 'timeline', label: 'Timeline' },
              { id: 'spans', label: 'Agent Details' },
              { id: 'json', label: 'Raw JSON' },
            ]}
          />
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
        {selectedGrievance && (
          <PublicTraceLinksBanner
            key={selectedGrievance.trace_id}
            compact
            traceId={selectedGrievance.trace_id}
            externalTraces={activeExternalTraces}
            observability={observability}
            onSyncLinks={handleSyncExternalLinks}
            onOpenLocalTrace={onOpenPublicTrace}
          />
        )}

        {!selectedGrievance ? (
          <div className="p-6 text-center text-xs text-[#55544F] tactile-card rounded-2xl">
            Select a complaint to inspect its timeline and available trace records.
          </div>
        ) : viewMode === 'pipeline' && selectedGrievance.expected_pipeline && selectedGrievance.expected_pipeline.length > 0 ? (
          <div className="space-y-4">
            <ExpectedPipelineView
              traceId={selectedGrievance.trace_id}
              stages={selectedGrievance.expected_pipeline}
              retrievalEngine={selectedGrievance.retrieval_engine}
              externalTraces={activeExternalTraces}
              observability={observability}
              onOpenPublicTrace={onOpenPublicTrace}
              compact
            />
            <AgentReasoningChain
              spans={selectedGrievance.spans}
              expectedPipeline={selectedGrievance.expected_pipeline}
              auditLogs={auditLogs}
              grievanceId={selectedGrievance.id}
              categoryId={selectedGrievance.category_id}
              policyDecision={selectedGrievance.policy_decision}
              policyRuleId={selectedGrievance.policy_rule_id}
              sensitive={selectedGrievance.sensitive}
              identityHiding={selectedGrievance.identity_hiding}
            />
          </div>
        ) : viewMode === 'timeline' || viewMode === 'pipeline' ? (
          <div className="space-y-3.5">
            <GrievanceJourneyTimeline grievance={selectedGrievance} compact />
            <AuditTrailTimeline grievance={selectedGrievance} auditLogs={auditLogs} />
          </div>
        ) : viewMode === 'json' ? (
          <div className="p-3.5 tactile-card rounded-2xl space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[#55544F] font-mono">
              <span className="font-semibold text-[#1E1E1C]">Public Sanitized Decision Evidence</span>
              <span>No Personal Contact Info</span>
            </div>
            <pre className="text-[11px] font-mono text-[#1E1E1C] bg-[#F4F3F0] p-2.5 rounded-xl border border-[#D4DFDA] whitespace-pre-wrap break-words max-h-[340px] overflow-y-auto">
              {traceJson?.key === traceKey ? traceJson.text : 'Loading public trace…'}
            </pre>
          </div>
        ) : (
          <div className="divide-y divide-[#D4DFDA] tactile-card rounded-2xl overflow-hidden">
            {selectedGrievance.spans.map((span, idx) => {
              const isExpanded = expandedSpanId === span.span_id;
              return (
                <div
                  key={span.span_id}
                  className="p-3 text-xs space-y-1 bg-white hover:bg-[#F4F3F0] transition-colors"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedSpanId((prev) => (prev === span.span_id ? null : span.span_id))
                    }
                    aria-expanded={isExpanded}
                    className="w-full text-left flex items-center justify-between gap-2"
                  >
                    <span className="font-semibold text-[#1E1E1C]">
                      {idx + 1}. {span.agent_name}
                    </span>
                    <div className="flex items-center gap-2 font-mono tabular-nums">
                      <span className="text-[#55544F]">{span.latency_ms}ms</span>
                      <span
                        className={`font-semibold ${
                          span.status === 'OK'
                            ? 'text-[#1C7A4C]'
                            : span.status === 'PAUSED'
                            ? 'text-[#1E1E1C]'
                            : 'text-[#C81E1E]'
                        }`}
                      >
                        {span.status}
                      </span>
                      <SvgChevron open={isExpanded} className="w-3.5 h-3.5 text-[#55544F]" />
                    </div>
                  </button>
                  <p className="text-[#55544F] leading-snug">{span.summary}</p>
                  {span.tool_calls && span.tool_calls.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      {span.tool_calls.map((tc) => (
                        <span
                          key={tc.tool_call_id}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#F4F3F0] border border-[#D4DFDA] font-mono text-[10px] text-[#1E1E1C]"
                        >
                          <span
                            className={`font-semibold ${
                              tc.tool_mode === 'POLICY_GATE'
                                ? 'text-[#1E1E1C]'
                                : tc.tool_mode === 'WRITE'
                                ? 'text-[#1E1E1C]'
                                : 'text-[#1C7A4C]'
                            }`}
                          >
                            {tc.tool_mode === 'POLICY_GATE' ? 'GATE' : tc.tool_mode}
                          </span>
                          <span>{tc.tool_name}()</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {isExpanded && (
                    <div className="mt-2 space-y-2">
                      {span.tool_calls && span.tool_calls.length > 0 && (
                        <div className="space-y-1.5">
                          {span.tool_calls.map((tc) => (
                            <div
                              key={tc.tool_call_id}
                              className="p-2 bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg space-y-1 text-[10px] font-mono"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[#1E1E1C]">
                                <span className="font-semibold">
                                  {tc.tool_name}() [{tc.tool_mode}]
                                </span>
                                <span
                                  className={`font-semibold ${
                                    tc.policy_decision === 'ALLOW'
                                      ? 'text-[#1C7A4C]'
                                      : tc.policy_decision === 'ASK'
                                      ? 'text-[#1E1E1C]'
                                      : 'text-[#C81E1E]'
                                  }`}
                                >
                                  {tc.policy_decision} · {tc.rule_id} ({tc.duration_ms}ms)
                                </span>
                              </div>
                              <div className="font-sans text-[11px] text-[#2C3D3A]">
                                {tc.result_summary}
                              </div>
                              <pre className="p-1.5 bg-white border border-[#D4DFDA] rounded text-[10px] text-[#55544F] whitespace-pre-wrap break-all">
                                args: {JSON.stringify(tc.args)}
                              </pre>
                              {tc.idempotency_key && (
                                <div className="text-[#55544F]">
                                  idempotency_key: {tc.idempotency_key}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      <pre className="p-2 bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg text-[10px] font-mono text-[#1E1E1C] whitespace-pre-wrap break-words">
                        {JSON.stringify(
                          {
                            span_id: span.span_id,
                            confidence: span.confidence,
                            metadata: span.metadata,
                          },
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Collapsible Bottom Half: Notifications Outbox & Immutable Audit Drawer */}
        <div className="pt-3 border-t border-[#D4DFDA] space-y-2.5">
          <button
            type="button"
            onClick={() => setShowBottomDrawer((v) => !v)}
            aria-expanded={showBottomDrawer}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 tactile-recessed rounded-xl hover:bg-[#E8EFEA] transition-colors"
          >
            <span className="text-[11px] font-mono font-semibold text-[#1E1E1C]">
              OUTBOX NOTIFICATIONS ({totalOutboxCount}) &amp; AUDIT LOGS ({totalAuditLogsCount})
            </span>
            <div className="inline-flex items-center gap-1 text-xs font-medium text-[#55544F]">
              <span>{showBottomDrawer ? 'Collapse' : 'Expand'}</span>
              <SvgChevron open={showBottomDrawer} className="w-3.5 h-3.5" />
            </div>
          </button>

          {showBottomDrawer && (
            <div className="space-y-2.5">
              <AnimatedTabs
                size="sm"
                ariaLabel="Outbox and audit log tabs"
                value={drawerTab}
                onChange={setDrawerTab}
                items={[
                  { id: 'outbox', label: 'Outbox Notifications', count: totalOutboxCount },
                  {
                    id: 'audit',
                    label: 'Audit Logs',
                    count: totalAuditLogsCount,
                    icon: <SvgShieldSeal className="w-3.5 h-3.5" />,
                  },
                ]}
              />

              {drawerTab === 'outbox' ? (
                <div className="space-y-2 max-h-[280px] overflow-y-auto pr-0.5">
                  {totalOutboxCount > 15 && (
                    <div className="px-2.5 py-1.5 rounded-xl bg-column text-[11px] text-dim tabular-nums">
                      Showing the latest {Math.min(15, outbox.length)} of {totalOutboxCount} outbox entries (protected cases withheld).
                    </div>
                  )}
                  {outbox.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[#55544F] tactile-card rounded-xl">
                      No outbox entries yet.
                    </div>
                  ) : (
                    outbox.slice(0, 15).map((msg) => {
                      const isMsgOpen = expandedOutboxId === msg.message_id;
                      return (
                        <div
                          key={msg.message_id}
                          className="p-2.5 tactile-card rounded-xl text-xs space-y-1.5"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedOutboxId((prev) =>
                                prev === msg.message_id ? null : msg.message_id
                              )
                            }
                            aria-expanded={isMsgOpen}
                            className="w-full text-left flex flex-wrap items-center justify-between gap-2 [overflow-wrap:anywhere]"
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-semibold text-[#1E1E1C]">
                                {msg.channel.replaceAll('_', ' ')}
                              </span>
                              <span className="mx-1.5 text-[#647874]">·</span>
                              <span className="font-mono text-[#55544F] truncate">
                                {msg.grievance_id}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <DeliveryStatus message={msg} />
                              <SvgChevron open={isMsgOpen} className="w-3.5 h-3.5 text-[#55544F]" />
                            </div>
                          </button>

                          <div className="text-[11px] text-[#55544F] font-mono truncate">
                            → {msg.recipient}
                          </div>

                          <DeliveryReceipts message={msg} />

                          {isMsgOpen && (
                            <div className="pt-1.5 border-t border-[#E8EFEA] space-y-1">
                              <div className="text-[10px] font-mono text-[#647874] truncate">
                                {msg.message_id} · {new Date(msg.created_at).toLocaleString()}
                              </div>
                              <pre className="text-[10px] font-mono text-[#1E1E1C] bg-[#F4F3F0] border border-[#D4DFDA] p-2 rounded-lg whitespace-pre-wrap break-words">
                                {JSON.stringify(msg.payload, null, 2)}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="space-y-2 max-h-[280px] overflow-y-auto pr-0.5">
                  {totalAuditLogsCount > 20 && (
                    <div className="px-2.5 py-1.5 rounded-xl bg-column text-[11px] text-dim tabular-nums">
                      Showing latest {Math.min(20, auditLogs.length)} of {totalAuditLogsCount} audit entries (protected cases withheld).
                    </div>
                  )}
                  {auditLogs.slice(0, 20).map((log) => {
                    const isLogOpen = expandedAuditId === log.log_id;
                    return (
                      <div key={log.log_id} className="p-2.5 tactile-card rounded-xl text-xs space-y-1">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedAuditId((prev) => (prev === log.log_id ? null : log.log_id))
                          }
                          aria-expanded={isLogOpen}
                          className="w-full text-left flex items-center justify-between gap-2"
                        >
                          <span className="font-mono font-semibold text-[#1E1E1C] truncate">
                            {log.log_id} · {log.grievance_id}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`font-mono font-semibold ${
                                log.policy_decision === 'ALLOW'
                                  ? 'text-[#1C7A4C]'
                                  : log.policy_decision === 'ASK'
                                  ? 'text-[#1E1E1C]'
                                  : log.policy_decision === 'MANUAL_ONLY'
                                  ? 'text-[#1E1E1C]'
                                  : 'text-[#C81E1E]'
                              }`}
                            >
                              {log.policy_decision}
                            </span>
                            <SvgChevron open={isLogOpen} className="w-3.5 h-3.5 text-[#55544F]" />
                          </div>
                        </button>
                        <div className="text-[#55544F] font-mono text-[11px]">{log.rule_id}</div>
                        {isLogOpen && (
                          <p className="pt-1 border-t border-[#E8EFEA] text-[#1E1E1C] leading-snug">
                            {log.reasoning_summary}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
