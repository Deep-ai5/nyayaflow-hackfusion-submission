import React, { useId } from 'react';
import { motion, MotionConfig } from 'motion/react';

export interface AnimatedTabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

interface AnimatedTabsProps<T extends string> {
  items: readonly AnimatedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  size?: 'sm' | 'md';
}

export function AnimatedTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className = '',
  size = 'md',
}: AnimatedTabsProps<T>) {
  const layoutGroupId = useId();

  return (
    <MotionConfig reducedMotion="user">
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={`flex flex-wrap items-center gap-1 p-1 max-w-full rounded-3xl bg-column ${className}`}
        onKeyDown={(event) => {
          const index = items.findIndex(item => item.id === value);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : event.key === 'ArrowRight' ? (index + 1) % items.length
            : event.key === 'ArrowLeft' ? (index + items.length - 1) % items.length : -1;
          if (next < 0) return;
          event.preventDefault();
          (event.currentTarget.children[next] as HTMLButtonElement).focus();
          onChange(items[next].id);
        }}
      >
        {items.map((item) => {
          const active = item.id === value;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(item.id)}
              className={`relative flex-auto min-w-0 inline-flex items-center justify-center gap-2 rounded-full font-semibold leading-tight py-1.5 ${
                size === 'sm' ? 'min-h-8 px-2.5 text-[12px]' : 'min-h-9 px-3 text-[13px]'
              } ${active ? 'text-white' : 'text-[#55544F] hover:text-[#1E1E1C]'}`}
            >
              {active && (
                <motion.span
                  layoutId={`tab-pill-${layoutGroupId}`}
                  transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                  className="absolute inset-0 rounded-full bg-[#1E1E1C]"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
                {item.icon}
                <span>{item.label}</span>
                {typeof item.count === 'number' && (
                  <span
                    className={`inline-grid shrink-0 min-w-[22px] h-[22px] place-items-center rounded-full px-1.5 text-[11px] font-bold tabular-nums ${
                      active ? 'bg-[#F2A93B] text-[#1E1E1C]' : 'bg-white text-[#1E1E1C]'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </MotionConfig>
  );
}
