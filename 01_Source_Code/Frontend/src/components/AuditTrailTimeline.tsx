import React, { useMemo, useState } from 'react';
import type { AuditLog, Grievance, ToolMode } from '../../../Other_Files/shared/types';
import { buildAuditTrailTimeline, type AuditTrailNode } from '../utils/auditTrailMapper';
import {
  SvgCheckBadge,
  SvgChevron,
  SvgClockDial,
  SvgCrossBadge,
  SvgShieldSeal,
} from './icons/BespokeIcons';

interface AuditTrailTimelineProps {
  grievance: Grievance;
  auditLogs: AuditLog[];
}

type ModeFilter = 'ALL' | ToolMode;

function getNodeVisualTokens(node: AuditTrailNode) {
  if (node.isBlocked) {
    return {
      dotClass: 'bg-[#FBE7E1] border-[#DC2626] text-[#C81E1E]',
      badgeClass: 'bg-[#FBE7E1] border-[#F3C4B7] text-[#C81E1E]',
      transitionBoxClass: 'bg-[#FBE7E1]/70 border-[#F3C4B7] text-[#B23A1E]',
      modeLabel: node.toolMode === 'POLICY_GATE' ? 'GATE' : node.toolMode,
    };
  }
  if (node.toolMode === 'WRITE') {
    return {
      dotClass: 'bg-[#F1EFEA] border-[#1E1E1C] text-[#1E1E1C]',
      badgeClass: 'bg-[#F1EFEA] border-[#B2CFCB] text-[#1E1E1C]',
      transitionBoxClass: 'bg-[#F1EFEA] border-[#B2CFCB] text-[#1E1E1C]',
      modeLabel: 'WRITE',
    };
  }
  if (node.toolMode === 'POLICY_GATE') {
    return {
      dotClass: 'bg-[#F1EFEA] border-[#1E1E1C] text-[#1E1E1C]',
      badgeClass: 'bg-[#F1EFEA] border-[#B2CFCB] text-[#1E1E1C]',
      transitionBoxClass: 'bg-[#F1EFEA]/80 border-[#B2CFCB] text-[#1E1E1C]',
      modeLabel: 'GATE',
    };
  }
  // READ
  return {
    dotClass: 'bg-[#F0FDFA] border-[#0D9488] text-[#0F766E]',
    badgeClass: 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]',
    transitionBoxClass: 'bg-[#F4F3F0] border-[#D4DFDA] text-[#55544F]',
    modeLabel: 'READ',
  };
}

export const AuditTrailTimeline: React.FC<AuditTrailTimelineProps> = ({
  grievance,
  auditLogs,
}) => {
  const [modeFilter, setModeFilter] = useState<ModeFilter>('ALL');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [expandAll, setExpandAll] = useState(false);

  const timeline = useMemo(
    () => buildAuditTrailTimeline(grievance, auditLogs),
    [grievance, auditLogs]
  );

  const filteredNodes = useMemo(() => {
    if (modeFilter === 'ALL') return timeline.nodes;
    return timeline.nodes.filter((n) => n.toolMode === modeFilter);
  }, [timeline.nodes, modeFilter]);

  const toggleNode = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleToggleExpandAll = () => {
    const next = !expandAll;
    setExpandAll(next);
    const map: Record<string, boolean> = {};
    for (const node of timeline.nodes) {
      map[node.id] = next;
    }
    setExpandedIds(map);
  };

  return (
    <div className="space-y-3" data-testid="audit-trail-timeline">
      {/* Control Plane Immutability & Tool-Mode Filter Bar */}
      <div className="p-3 tactile-card rounded-2xl space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <SvgShieldSeal className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
            <span className="text-[11px] font-semibold text-[#1E1E1C] truncate">
              Immutable Control Plane Audit Trail
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1 text-[10px] font-mono text-[#55544F]">
              <SvgClockDial className="w-3 h-3" />
              <span>{timeline.summary.totalLatencyMs}ms</span>
            </span>
            <button
              type="button"
              onClick={handleToggleExpandAll}
              className="text-[10px] font-medium text-[#55544F] hover:text-[#1E1E1C] underline underline-offset-2"
            >
              {expandAll ? 'Collapse IO' : 'Expand All IO'}
            </button>
          </div>
        </div>

        {/* Color-Coded READ / GATE / WRITE Filter Chips */}
        <div
          role="group"
          aria-label="Filter timeline by tool execution mode"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            onClick={() => setModeFilter('ALL')}
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border transition-colors ${
              modeFilter === 'ALL'
                ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                : 'bg-[#F4F3F0] text-[#55544F] border-[#D4DFDA] hover:text-[#1E1E1C]'
            }`}
          >
            ALL ({timeline.summary.totalNodes})
          </button>
          <button
            type="button"
            onClick={() => setModeFilter('READ')}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border transition-colors ${
              modeFilter === 'READ'
                ? 'bg-[#0F766E] text-white border-[#0F766E]'
                : 'bg-[#F0FDFA] text-[#0F766E] border-[#99F6E4] hover:bg-[#CCFBF1]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                modeFilter === 'READ' ? 'bg-white' : 'bg-[#0D9488]'
              }`}
              aria-hidden="true"
            />
            <span>READ ({timeline.summary.readCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setModeFilter('POLICY_GATE')}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border transition-colors ${
              modeFilter === 'POLICY_GATE'
                ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                : 'bg-[#F1EFEA] text-[#1E1E1C] border-[#B2CFCB] hover:bg-[#F1EFEA]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rotate-45 ${
                modeFilter === 'POLICY_GATE' ? 'bg-white' : 'bg-[#1E1E1C]'
              }`}
              aria-hidden="true"
            />
            <span>GATE ({timeline.summary.gateCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setModeFilter('WRITE')}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border transition-colors ${
              modeFilter === 'WRITE'
                ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                : 'bg-[#F1EFEA] text-[#1E1E1C] border-[#B2CFCB] hover:bg-[#F1EFEA]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                modeFilter === 'WRITE' ? 'bg-white' : 'bg-[#1E1E1C]'
              }`}
              aria-hidden="true"
            />
            <span>WRITE ({timeline.summary.writeCount})</span>
          </button>
        </div>

        {/* Plain-English Color Key for Instant Observability */}
        <div className="text-[10px] text-[#55544F] leading-snug flex flex-wrap gap-x-3 gap-y-0.5">
          <span>
            <strong className="text-[#0F766E]">READ</strong> = zero state mutation
          </span>
          <span>
            <strong className="text-[#1E1E1C]">GATE</strong> = deterministic policy check
          </span>
          <span>
            <strong className="text-[#1E1E1C]">WRITE</strong> = gated state change
          </span>
        </div>
      </div>

      {/* Vertical Visual Audit Trail Spine */}
      <ol
        aria-label="Tool execution to grievance state change timeline"
        className="relative pl-6 space-y-2.5"
      >
        {/* Continuous Vertical Spine Line */}
        <div
          aria-hidden="true"
          className="absolute left-[11px] top-3 bottom-3 w-[2px] bg-[#D4DFDA] rounded-full"
        />

        {filteredNodes.map((node) => {
          const isOpen = Boolean(expandedIds[node.id]);
          const tokens = getNodeVisualTokens(node);

          return (
            <li key={node.id} className="relative">
              {/* Color-Coded Timeline Node Marker */}
              <span
                aria-hidden="true"
                className={`absolute -left-6 top-3 w-[22px] h-[22px] flex items-center justify-center border-2 text-[9px] font-mono font-bold shadow-xs ${
                  node.toolMode === 'POLICY_GATE' ? 'rounded-md' : 'rounded-full'
                } ${tokens.dotClass}`}
              >
                {node.seq}
              </span>

              <div className="tactile-card rounded-xl overflow-hidden bg-white">
                <button
                  type="button"
                  onClick={() => toggleNode(node.id)}
                  aria-expanded={isOpen}
                  className="w-full p-2.5 text-left hover:bg-[#F4F3F0] transition-colors space-y-1.5"
                >
                  {/* Header: Mode Pill + Tool Name + Latency */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded border font-mono text-[9px] font-bold tracking-wide shrink-0 ${tokens.badgeClass}`}
                      >
                        {tokens.modeLabel}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[#1E1E1C] break-all">
                        {node.toolName}()
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 font-mono text-[10px] text-[#55544F]">
                      <span>{node.durationMs}ms</span>
                      <SvgChevron open={isOpen} className="w-3.5 h-3.5" />
                    </div>
                  </div>

                  {/* Actor + Rule + Policy Decision Row */}
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono">
                    <span className="text-[#55544F]">
                      {node.agentName}
                      {node.source === 'CONTROL_PLANE_LEDGER' ? ' · Ledger' : ''}
                    </span>
                    <span
                      className={`font-semibold ${
                        node.policyDecision === 'ALLOW'
                          ? 'text-[#1C7A4C]'
                          : node.policyDecision === 'ASK'
                          ? 'text-[#1E1E1C]'
                          : node.policyDecision === 'MANUAL_ONLY'
                          ? 'text-[#1E1E1C]'
                          : 'text-[#C81E1E]'
                      }`}
                    >
                      {node.policyDecision} · {node.ruleId}
                    </span>
                  </div>

                  {/* Live "What's Happening" Plain-English Explanation */}
                  <p className="text-[11px] text-[#2C3D3A] leading-snug">
                    {node.summary}
                  </p>

                  {/* Explicit Grievance State Change Mapping Box */}
                  <div
                    className={`px-2 py-1.5 rounded-lg border text-[10px] space-y-1 ${tokens.transitionBoxClass}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-mono font-bold tracking-tight uppercase">
                        {node.stateDeltaLabel}
                      </span>
                      {node.immutableLogId && (
                        <span className="inline-flex items-center gap-0.5 font-mono text-[9px] px-1.5 py-0.2 rounded bg-white/80 border border-current/20">
                          {node.isBlocked ? (
                            <SvgCrossBadge className="w-2.5 h-2.5" />
                          ) : (
                            <SvgCheckBadge className="w-2.5 h-2.5" />
                          )}
                          <span>{node.immutableLogId}</span>
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[10px] leading-snug break-words">
                      <span className="opacity-75">{node.stateBefore}</span>
                      <span className="mx-1 font-bold" aria-hidden="true">
                        &rarr;
                      </span>
                      <span className="font-semibold">{node.stateAfter}</span>
                    </div>
                  </div>
                </button>

                {/* Expandable Sanitized Tool Call Arguments & Result Payload */}
                {isOpen && (
                  <div className="px-2.5 pb-2.5 pt-2 border-t border-[#E8EFEA] bg-[#F4F3F0] space-y-1.5 text-[10px] font-mono">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[#55544F]">
                      <span>
                        mutates_state:{' '}
                        <strong className={node.mutatesState ? 'text-[#1E1E1C]' : 'text-[#0F766E]'}>
                          {String(node.mutatesState)}
                        </strong>
                      </span>
                      {node.idempotencyKey && (
                        <span className="truncate max-w-full">
                          idempotency: {node.idempotencyKey}
                        </span>
                      )}
                    </div>
                    <div>
                      <div className="text-[#55544F] mb-0.5">Tool Input (args):</div>
                      <pre className="p-1.5 bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C] whitespace-pre-wrap break-all max-h-[120px] overflow-y-auto">
                        {JSON.stringify(node.args, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <div className="text-[#55544F] mb-0.5">Tool Output (result):</div>
                      <pre className="p-1.5 bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C] whitespace-pre-wrap break-all max-h-[120px] overflow-y-auto">
                        {JSON.stringify(node.result, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {/* Immutable Ledger Footer */}
      <div className="px-3 py-2 tactile-recessed rounded-xl flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono text-[#55544F]">
        <span>
          Append-Only Ledger · {timeline.summary.immutableLedgerCount} linked log
          {timeline.summary.immutableLedgerCount === 1 ? '' : 's'}
        </span>
        <span className="text-[#1E1E1C] font-semibold">
          Case v{grievance.case_version} · {grievance.status}
        </span>
      </div>
    </div>
  );
};
