import React, { useEffect, useMemo, useState } from 'react';
import type {
  ExpectedPipelineStage,
  ExternalTraceLinks,
  ObservabilityPlatformStatus,
  RetrievalEngineType,
} from '../../../Other_Files/shared/types';
import { SvgCheckBadge, SvgChevron, SvgNodeGraph, SvgShieldSeal } from './icons/BespokeIcons';
import { progressLabels, type ProgressStep } from '../../../Other_Files/shared/caseProgress';
import { publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl';

interface ExpectedPipelineViewProps {
  traceId: string;
  stages: ExpectedPipelineStage[];
  retrievalEngine?: RetrievalEngineType | null;
  externalTraces?: ExternalTraceLinks | null;
  observability?: ObservabilityPlatformStatus | null;
  onOpenPublicTrace?: (traceId: string) => void;
  compact?: boolean;
  publicProof?: boolean;
}

const STAGE_ACCENTS: Record<
  ExpectedPipelineStage['stage_key'],
  { code: string; label: string; textClass: string }
> = {
  intake: {
    code: '01',
    label: 'Intake',
    textClass: 'text-[#1C7A4C]',
  },
  rag: {
    code: '02',
    label: 'RAG',
    textClass: 'text-[#0F766E]',
  },
  policy: {
    code: '03',
    label: 'Policy',
    textClass: 'text-[#1E1E1C]',
  },
  decision: {
    code: '04',
    label: 'Decision',
    textClass: 'text-[#1E1E1C]',
  },
  action: {
    code: '05',
    label: 'Action',
    textClass: 'text-[#1E1E1C]',
  },
};

export const ExpectedPipelineView: React.FC<ExpectedPipelineViewProps> = ({
  traceId,
  stages,
  retrievalEngine,
  externalTraces,
  observability,
  onOpenPublicTrace,
  compact = false,
  publicProof = false,
}) => {
  const recommendedStage = useMemo(() => {
    const heldStage = stages.find(
      (s) => s.status === 'PAUSED' || s.status === 'BLOCKED'
    );
    if (heldStage) return heldStage.stage_number;
    const actionStage = stages.find((s) => s.stage_key === 'action');
    if (
      actionStage &&
      Number(actionStage.outputs_preview?.accepted_receipts ?? 0) > 0
    ) {
      return actionStage.stage_number;
    }
    const decisionStage = stages.find((s) => s.stage_key === 'decision');
    if (decisionStage) return decisionStage.stage_number;
    return stages[0]?.stage_number ?? 3;
  }, [stages]);

  const stageSignature = useMemo(
    () =>
      `${traceId}:${stages
        .map((s) => `${s.stage_number}-${s.status}-${s.summary}`)
        .join('|')}`,
    [traceId, stages]
  );

  const [selectedStage, setSelectedStage] = useState<number>(recommendedStage);
  const [showStageIo, setShowStageIo] = useState<boolean>(false);

  useEffect(() => {
    setSelectedStage(recommendedStage);
  }, [stageSignature, recommendedStage]);

  const activeStage =
    stages.find((s) => s.stage_number === selectedStage) ?? stages[0] ?? null;

  const langfuseUrl = externalTraces?.langfuse?.trace_url ?? null;
  const langsmithUrl = publicLangsmithUrl(externalTraces?.langsmith?.trace_url);
  const langfuseConfigured = externalTraces?.langfuse?.configured;
  const langsmithConfigured = externalTraces?.langsmith?.configured;
  const measured = (s: ExpectedPipelineStage) => Number(s.outputs_preview.latency_samples) > 0 && Number.isFinite(s.latency_ms);
  const duration = (s: ExpectedPipelineStage) => measured(s) ? `${s.latency_ms}ms` : 'Timing unavailable';
  const timed = stages.filter(measured);
  const totalLatencyMs = Number(timed.reduce((sum, s) => sum + s.latency_ms, 0).toFixed(3));
  const decisionStage = stages.find((s) => s.stage_key === 'decision');
  const workflowStepRaw = decisionStage?.outputs_preview?.workflow_step;
  const workflowStep =
    typeof workflowStepRaw === 'string' && workflowStepRaw in progressLabels
      ? (workflowStepRaw as ProgressStep)
      : null;

  return (
    <div className="space-y-3">
      {publicProof ? <div>
        <h3 className="font-semibold">How the AI handled this complaint</h3>
        <p className="mt-1 text-sm text-dim">{stages.length} steps · {timed.length ? `${totalLatencyMs} ms recorded` : 'Timing unavailable'}
          {retrievalEngine && ` · ${retrievalEngine === 'tfidf-fallback' ? 'Local TF-IDF search' : 'Gemini semantic search'}`}
        </p>
      </div> : <div className="p-3 bg-white border border-[#D4DFDA] rounded-xl space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[#1E1E1C] font-semibold">
            <SvgNodeGraph className="w-3.5 h-3.5 text-[#1E1E1C] shrink-0" />
            <span>How the AI Handled This Complaint (5 Steps)</span>
            {workflowStep && (
              <span className="px-2 py-0.5 rounded-full bg-[#F1EFEA] border border-[#B2CFCB] text-[#1E1E1C] text-[10px] font-mono">
                {progressLabels[workflowStep]}
              </span>
            )}
          </div>
          <span className="font-mono tabular-nums text-[11px] text-[#55544F]">
            {timed.length ? `${totalLatencyMs}ms recorded across ${timed.length} stages` : 'Timing unavailable'} · {retrievalEngine === 'gemini-embedding-2' ? 'Gemini Semantic Search' : retrievalEngine === 'tfidf-fallback' ? 'Local TF-IDF search' : 'Search engine unavailable'}
          </span>
        </div>

        {/* Live Platform Links & Auto-Detection Readout */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#E8EFEA] text-[11px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#55544F] font-mono">
            <span className="text-[#1C7A4C] font-semibold">Public Trace: Active</span>
            <span aria-hidden="true">·</span>
            <span className={langfuseConfigured ? 'text-[#1C7A4C] font-semibold' : 'text-[#55544F]'}>
              Langfuse: {langfuseConfigured ? externalTraces?.langfuse?.status ?? 'READY' : 'Standby'}
            </span>
            <span aria-hidden="true">·</span>
            <span className={langsmithConfigured ? 'text-[#1C7A4C] font-semibold' : 'text-[#55544F]'}>
              LangSmith: {langsmithConfigured ? externalTraces?.langsmith?.status : 'Standby'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onOpenPublicTrace && (
              <button
                type="button"
                onClick={() => onOpenPublicTrace(traceId)}
                className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                Open Public Page
              </button>
            )}
            {langsmithUrl && (
              <a
                href={langsmithUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="tactile-btn-primary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                Open LangSmith &rarr;
              </a>
            )}
            {langfuseUrl && (
              <a
                href={langfuseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="tactile-btn-primary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                Open Langfuse &rarr;
              </a>
            )}
          </div>
        </div>
      </div>}

      {/* Interactive 5-Node Expected Pipeline Stepper */}
      <div
        role="tablist"
        aria-label="Expected 5-stage agentic trace pipeline"
        className={`grid gap-1.5 ${publicProof ? 'grid-cols-5' : compact ? 'grid-cols-1 sm:grid-cols-5' : 'grid-cols-1 md:grid-cols-5'}`}
      >
        {stages.map((stage) => {
          const accent = STAGE_ACCENTS[stage.stage_key];
          const isSelected = activeStage?.stage_number === stage.stage_number;
          return (
            <button
              key={stage.stage_key}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-label={publicProof ? `Step ${stage.stage_number}: ${stage.label}, ${stage.status}` : undefined}
              tabIndex={isSelected ? 0 : -1}
              onKeyDown={e => {
                const index = stages.indexOf(stage);
                const next = e.key === 'ArrowRight' ? (index + 1) % stages.length
                  : e.key === 'ArrowLeft' ? (index + stages.length - 1) % stages.length
                  : e.key === 'Home' ? 0 : e.key === 'End' ? stages.length - 1 : null;
                if (next === null) return;
                e.preventDefault();
                const target = e.currentTarget.parentElement?.querySelectorAll('button')[next];
                target?.focus();
                target?.click();
              }}
              onClick={() => { setSelectedStage(stage.stage_number); setShowStageIo(false); }}
              className={`text-left ${publicProof ? 'min-w-0 p-1 sm:p-2.5 items-center sm:items-stretch' : 'p-2.5'} rounded-xl border transition-[background-color,border-color,color,opacity,transform,box-shadow] flex flex-col justify-between gap-1.5 ${
                isSelected
                  ? 'bg-[#1E1E1C] text-white border-[#1E1E1C] shadow-xs'
                  : 'bg-white border-[#D4DFDA] hover:border-[#647874] text-[#1E1E1C]'
              }`}
            >
              <div className="flex items-center justify-between gap-1 font-mono text-[10px] whitespace-nowrap">
                <span className={isSelected ? 'text-[#D4DFDA] font-semibold' : `${accent.textClass} font-semibold`}>
                  {compact || publicProof ? accent.code : `${accent.code} ${accent.label}`}
                </span>
                <span
                  className={`${publicProof ? 'hidden sm:inline-flex' : 'inline-flex'} items-center gap-0.5 font-semibold ${
                    isSelected
                      ? 'text-[#F4F3F0]'
                      : stage.status === 'OK'
                      ? 'text-[#1C7A4C]'
                      : stage.status === 'PAUSED'
                      ? 'text-[#1E1E1C]'
                      : 'text-[#C81E1E]'
                  }`}
                >
                  {stage.status === 'OK' && <SvgCheckBadge className="w-3 h-3 shrink-0" />}
                  <span>{stage.status}</span>
                </span>
              </div>
              <div
                className={`text-[11px] font-medium leading-snug ${
                  isSelected ? 'text-white' : 'text-[#1E1E1C]'
                }`}
              >
                {publicProof ? ['Intake', 'Search', 'Policy', 'Priority', 'Action'][stage.stage_number - 1] : stage.label}
              </div>
              <div
                className={`${publicProof ? 'hidden sm:block' : ''} font-mono tabular-nums text-[10px] ${
                  isSelected ? 'text-[#DCD9D2]' : 'text-[#55544F]'
                }`}
              >
                {duration(stage)}
              </div>
            </button>
          );
        })}
      </div>

      {/* Recorded policy decisions and redacted inputs for the selected step. */}
      {activeStage && (
        <div role="tabpanel" aria-label={activeStage.label} className={`p-3.5 bg-white border border-[#D4DFDA] rounded-xl space-y-2.5 ${publicProof ? 'text-sm' : 'text-xs'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <SvgShieldSeal className="w-3.5 h-3.5 text-[#1E1E1C] shrink-0" />
              <span className="font-semibold text-[#1E1E1C]">
                Stage {activeStage.stage_number}: {activeStage.label}
              </span>
            </div>
            <div className="font-mono text-[11px] text-[#55544F] tabular-nums">
              {activeStage.agent_name} · {duration(activeStage)}{publicProof && ` · ${activeStage.status}`}
            </div>
          </div>

          <p className="text-[#1E1E1C] font-medium leading-snug">{activeStage.summary}</p>

          <div className="p-3 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA] space-y-1">
            <div className="text-[11px] font-semibold text-[#2C3D3A]">
              Decision rationale &amp; hand-off
            </div>
            <p className="text-[13px] text-[#2C3D3A] leading-relaxed">
              {activeStage.handoff_rationale}
            </p>
          </div>

          {!publicProof && activeStage.retrieved_case_ids && activeStage.retrieved_case_ids.length > 0 && (
            <div className="text-[11px] text-[#55544F] font-mono">
              <span className="text-[#0F766E] font-semibold">Retrieved Citations:</span>{' '}
              {activeStage.retrieved_case_ids.join(' · ')}
            </div>
          )}

          {!publicProof && activeStage.policy_rule_id && (
            <div className="text-[11px] text-[#55544F] font-mono">
              <span className="text-[#1E1E1C] font-semibold">Control-Plane Rule:</span>{' '}
              {activeStage.policy_rule_id}
            </div>
          )}

          <div className="pt-1 border-t border-[#E8EFEA]">
            <button
              type="button"
              onClick={() => setShowStageIo((v) => !v)}
              aria-expanded={showStageIo}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F] hover:text-[#1E1E1C]"
            >
              <span>{showStageIo ? 'Hide Stage Input / Output JSON' : 'Inspect Stage Input / Output JSON'}</span>
              <SvgChevron open={showStageIo} className="w-3 h-3" />
            </button>
            {showStageIo && (
              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <pre className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA] text-[10px] font-mono text-[#2C3D3A] whitespace-pre-wrap break-all">
                  input: {JSON.stringify(activeStage.inputs_preview, null, 2)}
                </pre>
                <pre className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA] text-[10px] font-mono text-[#1E1E1C] whitespace-pre-wrap break-all">
                  output: {JSON.stringify(activeStage.outputs_preview, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
