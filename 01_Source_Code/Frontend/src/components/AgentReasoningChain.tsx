import React, { useMemo, useState } from 'react';
import type { AgentSpan, AuditLog, ExpectedPipelineStage } from '../../../Other_Files/shared/types';
import {
  buildReasoningChain,
  type ReasoningStepEntry,
  type StepOutcomeState,
} from '../utils/reasoningChainMapper';
import { SvgChevron, SvgShieldSeal } from './icons/BespokeIcons';

interface AgentReasoningChainProps {
  spans?: AgentSpan[];
  expectedPipeline?: ExpectedPipelineStage[];
  auditLogs?: AuditLog[];
  grievanceId?: string;
  categoryId?: string | null;
  policyDecision?: string;
  policyRuleId?: string;
  sensitive?: boolean;
  identityHiding?: boolean;
  autonomyMode?: string;
  policyVersion?: number;
  defaultOpen?: boolean;
}

function outcomeStyle(state: StepOutcomeState): {
  text: string;
  bg: string;
  border: string;
  dot: string;
} {
  switch (state) {
    case 'APPROVED':
      return {
        text: 'text-[#1C7A4C]',
        bg: 'bg-[#DDF1E5]',
        border: 'border-[#BFE3CD]',
        dot: 'bg-[#1C7A4C]',
      };
    case 'ASK':
      return {
        text: 'text-[#1E1E1C]',
        bg: 'bg-[#F1EFEA]',
        border: 'border-[#B2CFCB]',
        dot: 'bg-[#1E1E1C]',
      };
    case 'STUCK':
      return {
        text: 'text-[#1E1E1C]',
        bg: 'bg-[#F1EFEA]',
        border: 'border-[#B2CFCB]',
        dot: 'bg-[#1E1E1C]',
      };
    case 'BLOCKED':
      return {
        text: 'text-[#C81E1E]',
        bg: 'bg-[#FBE7E1]',
        border: 'border-[#F3C4B7]',
        dot: 'bg-[#DC2626]',
      };
  }
}

function permissionColor(mode: ReasoningStepEntry['permissionLevel']): string {
  if (mode === 'POLICY_GATE') return 'text-[#1E1E1C]';
  if (mode === 'WRITE') return 'text-[#1E1E1C]';
  return 'text-[#0F766E]';
}

export const AgentReasoningChain: React.FC<AgentReasoningChainProps> = ({
  spans,
  expectedPipeline,
  auditLogs,
  grievanceId,
  categoryId,
  policyDecision,
  policyRuleId,
  sensitive,
  identityHiding,
  autonomyMode = 'GUARDED',
  policyVersion = 1,
  defaultOpen = true,
}) => {
  const [groupOpen, setGroupOpen] = useState(defaultOpen);
  const [expandedStepIds, setExpandedStepIds] = useState<Record<string, boolean>>({});
  const [filterState, setFilterState] = useState<'ALL' | StepOutcomeState>('ALL');

  const chain = useMemo(
    () =>
      buildReasoningChain({
        spans,
        expectedPipeline,
        auditLogs,
        grievanceId,
        categoryId,
        policyDecision,
        policyRuleId,
        sensitive,
        identityHiding,
        autonomyMode,
        policyVersion,
      }),
    [
      spans,
      expectedPipeline,
      auditLogs,
      grievanceId,
      categoryId,
      policyDecision,
      policyRuleId,
      sensitive,
      identityHiding,
      autonomyMode,
      policyVersion,
    ]
  );

  // Auto-open the first ASK / STUCK / BLOCKED step (or Policy Gate step) so judges immediately see the key governance proof
  const defaultExpandedId = useMemo(() => {
    const interesting = chain.steps.find(
      (s) => s.outcomeState === 'STUCK' || s.outcomeState === 'ASK' || s.outcomeState === 'BLOCKED'
    );
    if (interesting) return interesting.id;
    const policyStep = chain.steps.find((s) => s.permissionLevel === 'POLICY_GATE');
    return policyStep?.id ?? chain.steps[0]?.id ?? null;
  }, [chain.steps]);

  const toggleStep = (id: string) => {
    setExpandedStepIds((prev) => {
      const current = prev[id] ?? id === defaultExpandedId;
      return { ...prev, [id]: !current };
    });
  };

  const visibleSteps =
    filterState === 'ALL'
      ? chain.steps
      : chain.steps.filter((s) => s.outcomeState === filterState);

  const overallAccent = outcomeStyle(chain.overallState);

  if (chain.totalSteps === 0) {
    return null;
  }

  return (
    <div className="space-y-2 text-xs">
      {/* Top Claude-inspired summary toggle: "Ran N steps v" + governance counts */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={() => setGroupOpen((v) => !v)}
          aria-expanded={groupOpen}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#55544F] hover:text-[#1E1E1C] transition-colors"
        >
          <span>
            Ran {chain.totalSteps} agent step{chain.totalSteps === 1 ? '' : 's'}
          </span>
          <SvgChevron open={groupOpen} className="w-3.5 h-3.5 text-[#55544F]" />
        </button>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-semibold ${overallAccent.bg} ${overallAccent.border} ${overallAccent.text}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${overallAccent.dot}`} />
            {chain.overallLabel}
          </span>
          {chain.approvedCount > 0 && (
            <button
              type="button"
              onClick={() => setFilterState((f) => (f === 'APPROVED' ? 'ALL' : 'APPROVED'))}
              className={`hover:underline ${
                filterState === 'APPROVED' ? 'font-bold text-[#1C7A4C] underline' : 'text-[#1C7A4C]'
              }`}
            >
              {chain.approvedCount} approved
            </button>
          )}
          {chain.askCount > 0 && (
            <button
              type="button"
              onClick={() => setFilterState((f) => (f === 'ASK' ? 'ALL' : 'ASK'))}
              className={`hover:underline ${
                filterState === 'ASK' ? 'font-bold text-[#1E1E1C] underline' : 'text-[#1E1E1C]'
              }`}
            >
              {chain.askCount} ask/paused
            </button>
          )}
          {chain.stuckCount > 0 && (
            <button
              type="button"
              onClick={() => setFilterState((f) => (f === 'STUCK' ? 'ALL' : 'STUCK'))}
              className={`hover:underline ${
                filterState === 'STUCK' ? 'font-bold text-[#1E1E1C] underline' : 'text-[#1E1E1C]'
              }`}
            >
              {chain.stuckCount} stuck/manual
            </button>
          )}
          {chain.blockedCount > 0 && (
            <button
              type="button"
              onClick={() => setFilterState((f) => (f === 'BLOCKED' ? 'ALL' : 'BLOCKED'))}
              className={`hover:underline ${
                filterState === 'BLOCKED' ? 'font-bold text-[#C81E1E] underline' : 'text-[#C81E1E]'
              }`}
            >
              {chain.blockedCount} blocked
            </button>
          )}
          {filterState !== 'ALL' && (
            <button
              type="button"
              onClick={() => setFilterState('ALL')}
              className="text-[#55544F] underline"
            >
              show all
            </button>
          )}
        </div>
      </div>

      {/* Stacked Hairline Accordion Container (Claude execution-trace style) */}
      {groupOpen && (
        <div className="rounded-2xl border border-[#D4DFDA] bg-white divide-y divide-[#D4DFDA] overflow-hidden shadow-[0_1px_2px_rgba(18, 32, 30,0.03)]">
          {visibleSteps.map((step) => {
            const isExpanded = expandedStepIds[step.id] ?? step.id === defaultExpandedId;
            const style = outcomeStyle(step.outcomeState);

            return (
              <div key={step.id} className="divide-y divide-[#E8EFEA]">
                {/* Reasoning / Chain-of-Thought Prose Row (PII-Sanitized Rationale) */}
                <div className="px-4 py-2.5 bg-[#FBFCFA] text-[12px] text-[#55544F] leading-relaxed">
                  {step.thoughtProse}
                </div>

                {/* Collapsible Step Command Row */}
                <div className="bg-white">
                  <button
                    type="button"
                    onClick={() => toggleStep(step.id)}
                    aria-expanded={isExpanded}
                    className="w-full px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-[#F4F3F0] transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[12.5px] font-medium text-[#1E1E1C] truncate">
                        {step.commandLabel}
                      </span>
                      <SvgChevron
                        open={isExpanded}
                        className="w-3.5 h-3.5 text-[#55544F] shrink-0"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] shrink-0">
                      <span className={`font-semibold ${permissionColor(step.permissionLevel)}`}>
                        {step.permissionLevel}
                      </span>
                      <span className="text-[#DCD9D2]" aria-hidden="true">
                        ·
                      </span>
                      <span className={`font-semibold ${style.text}`}>{step.outcomeLabel}</span>
                      <span className="text-[#DCD9D2]" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-[#55544F] tabular-nums">{step.latencyMs}ms</span>
                    </div>
                  </button>

                  {/* Expanded Command + Governance Authority + Output Block */}
                  {isExpanded && (
                    <div className="px-4 pb-3.5 pt-1 space-y-2.5 bg-white">
                      {/* Policy, Rule & Permission Authority Box */}
                      <div
                        className={`p-2.5 rounded-xl border ${style.bg} ${style.border} space-y-1.5 text-[11px]`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex items-center gap-1.5 font-mono font-semibold text-[#1E1E1C]">
                            <SvgShieldSeal className="w-3.5 h-3.5 shrink-0" />
                            <span>Rule: {step.ruleId}</span>
                          </div>
                          <span className={`font-mono font-semibold ${style.text}`}>
                            Decision: {step.policyDecision}
                          </span>
                        </div>
                        <p className="text-[#1E1E1C] leading-snug">{step.ruleExplanation}</p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 border-t border-black/5 font-mono text-[10px] text-[#55544F]">
                          <span>
                            <strong className="text-[#1E1E1C]">Permission:</strong>{' '}
                            {step.permissionDescription}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-[#55544F]">
                          <strong className="text-[#1E1E1C]">Policy Source:</strong>{' '}
                          {step.policyReference}
                          {typeof step.confidence === 'number' &&
                            ` · conf=${Math.round(step.confidence * 100)}%`}
                          {step.idempotencyKey && ` · key=${step.idempotencyKey}`}
                        </div>
                      </div>

                      {/* Command / Tool Invocation Block (inspired by bash block in reference) */}
                      <div className="space-y-1">
                        <div className="text-[10.5px] font-mono text-[#55544F]">
                          {step.permissionLevel.toLowerCase()} · {step.agentName}
                        </div>
                        <pre className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] font-mono text-[11px] text-[#1C7A4C] whitespace-pre-wrap break-words max-h-[160px] overflow-y-auto">
                          <span className="text-[#1E1E1C] font-semibold">{step.toolName}</span>
                          {'('}
                          {JSON.stringify(step.inputJson, null, 2)}
                          {')'}
                        </pre>
                      </div>

                      {/* Output / Execution Result Block */}
                      <div className="space-y-1">
                        <div className="text-[10.5px] font-mono text-[#55544F]">Output</div>
                        <div className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] space-y-1.5">
                          <div className="text-[11.5px] text-[#1E1E1C] font-medium leading-snug">
                            {step.outputSummary}
                          </div>
                          {step.retrievedCaseIds && step.retrievedCaseIds.length > 0 && (
                            <div className="font-mono text-[10px] text-[#0F766E]">
                              Retrieved Historical Evidence (Advisory Only):{' '}
                              {step.retrievedCaseIds.join(' · ')}
                            </div>
                          )}
                          <pre className="text-[10px] font-mono text-[#2C3D3A] whitespace-pre-wrap break-words max-h-[160px] overflow-y-auto pt-1 border-t border-[#D4DFDA]">
                            {JSON.stringify(step.outputJson, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
