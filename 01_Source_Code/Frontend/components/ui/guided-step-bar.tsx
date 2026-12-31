import React from 'react';
import { Check } from 'lucide-react';

export interface GuidedStepItem {
  number: string;
  title: string;
  hint: string;
  status: 'done' | 'active' | 'upcoming';
  onClick?: () => void;
}

interface GuidedStepBarProps {
  steps: GuidedStepItem[];
  className?: string;
}

export const GuidedStepBar: React.FC<GuidedStepBarProps> = ({ steps, className = '' }) => {
  return (
    <div
      aria-label="Step-by-step workflow guide"
      className={`grid grid-cols-1 sm:grid-cols-3 gap-2 ${className}`}
    >
      {steps.map((step) => {
        const isDone = step.status === 'done';
        const isActive = step.status === 'active';
        const Comp = step.onClick ? 'button' : 'div';
        return (
          <Comp
            key={step.number}
            {...(step.onClick ? { type: 'button' as const, onClick: step.onClick } : {})}
            className={`text-left px-3 py-2 rounded-xl border transition-colors flex items-start gap-2.5 ${
              isActive
                ? 'bg-white border-[#1E1E1C] shadow-xs'
                : isDone
                ? 'bg-[#DDF1E5]/80 border-[#BFE3CD]'
                : 'bg-[#F4F3F0] border-[#D4DFDA]'
            } ${step.onClick ? 'hover:border-[#1E1E1C] cursor-pointer' : ''}`}
          >
            <span
              className={`w-5 h-5 rounded-full shrink-0 mt-0.5 flex items-center justify-center font-mono text-[10px] font-semibold tabular-nums ${
                isDone
                  ? 'bg-[#1C7A4C] text-white'
                  : isActive
                  ? 'bg-[#1E1E1C] text-white'
                  : 'bg-[#DCE6E0] text-[#55544F]'
              }`}
            >
              {isDone ? <Check className="w-3 h-3" aria-hidden="true" /> : step.number}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#1E1E1C] leading-tight truncate">
                {step.title}
              </div>
              <div className="text-[11px] text-[#55544F] leading-snug mt-0.5 line-clamp-1">
                {step.hint}
              </div>
            </div>
          </Comp>
        );
      })}
    </div>
  );
};
