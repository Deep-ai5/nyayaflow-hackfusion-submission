import type { Grievance } from '../../../Other_Files/shared/types';
import { caseJourney, progressLabels, type ProgressStep } from '../../../Other_Files/shared/caseProgress';
import { SvgCheckBadge, SvgClockDial, SvgCrossBadge, SvgShieldSeal } from './icons/BespokeIcons';

export interface JourneyTimelineProps {
  id: string;
  status: string;
  journey: ReturnType<typeof caseJourney>;
  compact?: boolean;
}

// The officer desk, citizen tracker, and signed-out trace use the same sequence.
// A public trace only needs the derived journey, never the private case object.
export function JourneyTimeline({ id, status, journey, compact }: JourneyTimelineProps) {
  const steps = (Object.keys(progressLabels) as ProgressStep[]).filter(key => {
    if (journey.simulated) return key === 'received' || key === 'resolved';
    if (key === 'evidence') return journey.hasPhotoStep;
    if (key === 'review') return journey.hasEvidenceReview;
    if (key === 'confirmation') return Boolean(journey.hasConfirmationStep);
    return true;
  });
  const active = steps.indexOf(journey.step);
  const completed = journey.step === 'resolved' ? steps.length : active;
  const disputed = status === 'REOPENED_DISPUTE';
  const label = (key: ProgressStep) => key === 'assignment' && !journey.hasOfficerReview ? 'Assignment' : progressLabels[key];

  return (
    <section
      aria-label={`Grievance journey timeline for ${id}`}
      className={`@container rounded-xl border border-[#D4DFDA] bg-[#F4F3F0] space-y-2.5 ${compact ? 'p-2.5' : 'p-3.5'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#55544F]">
        <span className="font-semibold">Live Case Journey · {completed}/{steps.length} complete</span>
        <span className="font-mono">{status} · v{journey.version}</span>
      </div>
      <div className="h-1.5 rounded-full bg-[#DCE6E1] overflow-hidden" aria-hidden="true">
        <div className="h-full rounded-full bg-[#1C7A4C] motion-safe:transition-[width] duration-300"
          style={{ width: `${completed / steps.length * 100}%` }} />
      </div>
      <ol className="flex w-full" aria-label="Case progress">
        {steps.map((key, index) => {
          const current = index === active;
          const done = index < completed;
          const state = done ? 'bg-[#DDF1E5] text-[#1C7A4C] border-[#1C7A4C]'
            : !current ? 'bg-[#F4F3F0] text-[#647874] border-[#DCD9D2]'
            : disputed ? 'bg-[#FBE7E1] text-[#B23A1E] border-[#C81E1E] ring-4 ring-[#FBE7E1]'
            : 'bg-[#1E1E1C] text-white border-[#1E1E1C] ring-4 ring-[#B2CFCB]';
          return (
            <li key={key} data-step={key} aria-current={current ? 'step' : undefined} title={label(key)}
              className="flex-1 flex flex-col items-center min-w-0 relative gap-2 text-center">
              {index > 0 && (
                <span aria-hidden="true" className={`absolute top-3 right-1/2 w-full h-0.5 transition-colors ${index <= active ? 'bg-[#1C7A4C]' : 'bg-[#D4DFDA]'}`} />
              )}
              <span aria-hidden="true" className={`relative z-[1] flex items-center justify-center w-6 h-6 rounded-full border transition-colors text-[11px] ${state}`}>
                {done ? <SvgCheckBadge className="w-4 h-4" /> : !current ? index + 1
                  : disputed ? <SvgCrossBadge className="w-4 h-4" />
                  : key === 'review' ? <SvgShieldSeal className="w-4 h-4" /> : <SvgClockDial className="w-4 h-4" />}
              </span>
              <span className={`sr-only @min-[36rem]:not-sr-only text-[11px] leading-tight px-0.5 ${current ? 'font-bold text-[#1E1E1C]' : 'text-[#55544F]'}`}>
                {label(key)}<span className="sr-only">{done ? ', complete' : current ? ', current' : ', upcoming'}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <p role="status" className={`text-xs leading-relaxed ${disputed ? 'text-[#B23A1E]' : 'text-[#1E1E1C]'}`}>
        <strong>{label(journey.step)}:</strong> {journey.detail}
      </p>
    </section>
  );
}

export function GrievanceJourneyTimeline({ grievance, compact }: { grievance: Grievance; compact?: boolean }) {
  return <JourneyTimeline id={grievance.id} status={grievance.status} journey={caseJourney(grievance)} compact={compact} />;
}
