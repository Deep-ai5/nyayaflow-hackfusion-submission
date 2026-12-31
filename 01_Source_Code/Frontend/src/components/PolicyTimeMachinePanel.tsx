import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import type {
  CounterfactualPolicyProfileId,
  CounterfactualReplayResult,
  Grievance,
} from '../../../Other_Files/shared/types';
import { SvgChevron, SvgShieldSeal, SvgSpinnerArc } from './icons/BespokeIcons';

interface PolicyTimeMachinePanelProps {
  grievance: Grievance;
}

const PRESETS: { id: CounterfactualPolicyProfileId; label: string }[] = [
  { id: 'STANDARD_V1', label: 'Standard v1.0' },
  { id: 'MONSOON_EMERGENCY_V2', label: 'Monsoon v2.1' },
  { id: 'ELECTION_MCC_V2', label: 'Election MCC v2.1' },
  { id: 'LOW_RISK_ONLY', label: 'Low-Risk Only' },
];

function decisionColor(decision: string): string {
  if (decision === 'ALLOW') return 'text-[#1C7A4C]';
  if (decision === 'ASK') return 'text-[#1E1E1C]';
  if (decision === 'MANUAL_ONLY') return 'text-[#1E1E1C]';
  return 'text-[#C81E1E]';
}

export const PolicyTimeMachinePanel: React.FC<PolicyTimeMachinePanelProps> = ({
  grievance,
}) => {
  const [open, setOpen] = useState(false);
  const [selectedProfile, setSelectedProfile] =
    useState<CounterfactualPolicyProfileId | null>(null);
  const [result, setResult] = useState<CounterfactualReplayResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showFullHash, setShowFullHash] = useState(false);

  useEffect(() => {
    setResult(null);
    setSelectedProfile(null);
    setError(null);
    setShowFullHash(false);
  }, [grievance.id, grievance.case_version]);

  const handleRunProfile = async (profileId: CounterfactualPolicyProfileId) => {
    setSelectedProfile(profileId);
    setLoading(true);
    setError(null);
    try {
      const replay = await api.runCounterfactualReplay(grievance.id, profileId);
      setResult(replay);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Counterfactual replay failed.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tactile-card rounded-2xl overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-4 py-3 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
          <SvgShieldSeal className="w-4 h-4 text-[#1E1E1C] shrink-0" />
          <span className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
            Policy Time-Machine &amp; Counterfactual Replay
          </span>
          <span className="font-mono text-[11px] text-[#55544F]">
            0 LLM calls · &lt;5ms
          </span>
        </div>
        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F] shrink-0">
          <span>{open ? 'Collapse' : 'Simulate Policy'}</span>
          <SvgChevron open={open} className="w-3.5 h-3.5" />
        </div>
      </button>

      {open && (
        <div className="p-4 pt-2.5 border-t border-[#D4DFDA] space-y-3 bg-[#F4F3F0]/60 text-xs">
          <p className="text-[#55544F] leading-relaxed">
            Re-evaluate the exact extracted citizen payload for{' '}
            <span className="font-mono font-semibold text-[#1E1E1C]">
              {grievance.id}
            </span>{' '}
            under alternate Nanded governance rulesets with zero LLM calls and
            a freshly bound SHA-256 payload digest.
          </p>

          <div
            role="group"
            aria-label="Counterfactual policy version presets"
            className="flex flex-wrap items-center gap-1.5"
          >
            {PRESETS.map((preset) => {
              const active = selectedProfile === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={loading}
                  aria-pressed={active}
                  onClick={() => handleRunProfile(preset.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] whitespace-nowrap disabled:opacity-60 ${
                    active
                      ? 'tactile-btn-primary text-white'
                      : 'tactile-btn-secondary text-[#1E1E1C]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {loading && (
            <div className="flex items-center gap-2 text-[#55544F] font-mono text-[11px]">
              <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />
              <span>Re-evaluating deterministic policy engine...</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-[#FBE7E1] border border-[#F3C4B7] text-[#B23A1E]"
            >
              {error}
            </div>
          )}

          {result && !loading && (
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                <span className="text-[#1E1E1C] font-semibold">
                  {result.profile_label} · {result.elapsed_ms.toFixed(2)}ms ·{' '}
                  {result.llm_calls} LLM calls
                </span>
                <span
                  className={
                    result.verdict_changed || result.priority_changed || result.sla_changed
                      ? 'text-[#1E1E1C] font-semibold'
                      : 'text-[#55544F]'
                  }
                >
                  {result.verdict_changed
                    ? `Verdict Shifted: ${result.baseline.policy_decision} → ${result.counterfactual.policy_decision}`
                    : result.changed_fields.length > 0
                    ? `Updated: ${result.changed_fields.join(', ')}`
                    : 'No Verdict Change'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* Baseline Column */}
                <div className="p-3 rounded-xl bg-white border border-[#D4DFDA] space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#55544F]">
                    Current Live Policy (v{result.baseline.policy_version})
                  </div>
                  <div className="flex items-center justify-between font-mono">
                    <span className={`font-semibold ${decisionColor(result.baseline.policy_decision)}`}>
                      {result.baseline.policy_decision}
                    </span>
                    <span className="text-[#2C3D3A]">
                      {result.baseline.priority_band} ({result.baseline.priority_score.toFixed(2)}) ·{' '}
                      {result.baseline.sla_days}d SLA
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-[#55544F]">
                    {result.baseline.rule_id} · {result.baseline.autonomy_mode}
                  </div>
                  <div className="text-[11px] text-[#55544F]">
                    Sensitive: {result.baseline.sensitive ? 'Yes' : 'No'} · Identity Mask:{' '}
                    {result.baseline.identity_hiding ? 'Yes' : 'No'} · Auto-Resolve:{' '}
                    {result.baseline.auto_resolution_allowed ? 'Yes' : 'No'}
                  </div>
                  <div className="pt-1 border-t border-[#E8EFEA] font-mono text-[10px] text-[#55544F] break-all">
                    SHA-256:{' '}
                    {showFullHash
                      ? result.baseline.payload_hash
                      : `${result.baseline.payload_hash.slice(0, 20)}…`}
                  </div>
                </div>

                {/* Counterfactual Column */}
                <div className="p-3 rounded-xl bg-white border border-[#DCD9D2] space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-[#1E1E1C]">
                      Simulated Policy (v{result.counterfactual.policy_version})
                    </span>
                    {result.hash_changed && (
                      <span className="font-mono text-[10px] font-semibold text-[#1C7A4C]">
                        New SHA-256 Bound
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between font-mono">
                    <span
                      className={`font-semibold ${decisionColor(result.counterfactual.policy_decision)}`}
                    >
                      {result.counterfactual.policy_decision}
                    </span>
                    <span className="text-[#1E1E1C] font-medium">
                      {result.counterfactual.priority_band} (
                      {result.counterfactual.priority_score.toFixed(2)}) ·{' '}
                      {result.counterfactual.sla_days}d SLA
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-[#1E1E1C]">
                    {result.counterfactual.rule_id} · {result.counterfactual.autonomy_mode}
                  </div>
                  <div className="text-[11px] text-[#2C3D3A]">
                    Sensitive: {result.counterfactual.sensitive ? 'Yes' : 'No'} · Identity Mask:{' '}
                    {result.counterfactual.identity_hiding ? 'Yes' : 'No'} · Auto-Resolve:{' '}
                    {result.counterfactual.auto_resolution_allowed ? 'Yes' : 'No'}
                  </div>
                  <div className="pt-1 border-t border-[#E8EFEA] font-mono text-[10px] text-[#1E1E1C] break-all">
                    SHA-256:{' '}
                    {showFullHash
                      ? result.counterfactual.payload_hash
                      : `${result.counterfactual.payload_hash.slice(0, 20)}…`}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#2C3D3A]">
                <span>{result.counterfactual.reason}</span>
                <button
                  type="button"
                  onClick={() => setShowFullHash((v) => !v)}
                  className="font-mono text-[#1E1E1C] hover:underline shrink-0"
                >
                  {showFullHash ? 'Shorten SHA-256' : 'Show Full SHA-256'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
