import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Eye, FlaskConical, Mic, RotateCcw, Send, Shuffle, X } from 'lucide-react';
import {
  AB_LOG_KEY,
  VARIANTS,
  VARIANT_IDS,
  clearAbLog,
  persistVariant,
  readAbLog,
  summarizeAb,
  trackAbEvent,
  type VariantId,
} from '../design/variants';
import { VariantThumb } from './illustrations/NyayaArt';

interface VariantSwitcherProps {
  variant: VariantId;
  onChange: (variant: VariantId) => void;
}

export const VariantSwitcher: React.FC<VariantSwitcherProps> = ({ variant, onChange }) => {
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const onLog = () => refresh();
    window.addEventListener('nyayaflow:ab', onLog);
    window.addEventListener('storage', onLog);
    return () => {
      window.removeEventListener('nyayaflow:ab', onLog);
      window.removeEventListener('storage', onLog);
    };
  }, [refresh]);

  // Alt + 1..5 instantly previews each variant
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < VARIANT_IDS.length) {
        e.preventDefault();
        persistVariant(VARIANT_IDS[idx]);
        trackAbEvent('variant_switch', VARIANT_IDS[idx], 'hotkey');
        onChange(VARIANT_IDS[idx]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onChange]);

  const summary = useMemo(() => summarizeAb(readAbLog()), [tick]);
  const total = useMemo(
    () => VARIANTS.reduce((n, v) => n + summary[v.id].exposure, 0),
    [summary]
  );

  const pick = (id: VariantId, source: string) => {
    persistVariant(id);
    trackAbEvent('variant_switch', id, source);
    onChange(id);
  };

  const randomAb = () => {
    const id = VARIANT_IDS[Math.floor(Math.random() * VARIANT_IDS.length)];
    pick(id, 'shuffle');
  };

  return (
    <>
      <button
        type="button"
        className="nf-lab-fab"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Open theme switcher"
      >
        <FlaskConical className="w-3.5 h-3.5 text-[#F2A93B]" aria-hidden="true" />
        <span>Theme · {variant.toUpperCase()}</span>
      </button>

      {open && (
        <aside className="nf-lab-panel" role="dialog" aria-label="NyayaFlow themes">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div>
              <h2 className="text-lg font-semibold leading-tight text-foreground">
                Choose a theme
              </h2>
              <p className="text-sm text-dim mt-0.5 leading-relaxed">
                Switch anytime with Alt + 1–5.
                {total > 0 ? ` ${total} local views recorded.` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close theme switcher"
              className="p-1.5 rounded-full hover:bg-column"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-3">
            <button
              type="button"
              onClick={randomAb}
              className="tactile-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
            >
              <Shuffle className="w-3.5 h-3.5" aria-hidden="true" /> Shuffle Style
            </button>
            <button
              type="button"
              onClick={() => {
                clearAbLog();
                try {
                  window.localStorage.removeItem(AB_LOG_KEY);
                } catch {
                  // ignore
                }
                refresh();
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#DCD9D2] bg-white px-3 py-1.5 text-xs font-semibold"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Reset Counts
            </button>
            <span className="text-[11px] font-mono text-[#777169] ml-auto inline-flex items-center gap-1">
              <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" /> Local browser only
            </span>
          </div>

          <div className="nf-lab-grid">
            {VARIANTS.map((meta) => {
              const s = summary[meta.id];
              const active = meta.id === variant;
              return (
                <button
                  key={meta.id}
                  type="button"
                  className={`nf-lab-card ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => pick(meta.id, 'lab_card')}
                >
                  <div className="nf-lab-swatch" style={{ background: meta.palette[0], padding: 0 }}>
                    <div className="w-full h-full">
                      <VariantThumb variant={meta.id} />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-sm font-semibold leading-tight">
                      {meta.code} · {meta.name}
                    </span>
                    <span className="text-[10px] font-mono font-bold tracking-normal">
                      {active ? 'Active' : 'Preview'}
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-foreground">{meta.marathi}</span>
                  <p className="text-[11px] leading-snug text-[#3f3f3f]">{meta.style}</p>
                  <div className="flex items-center gap-1">
                    {meta.palette.map((c) => (
                      <i
                        key={c}
                        className="w-3.5 h-3.5 rounded-full border border-black/20"
                        style={{ background: c }}
                        title={c}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-2 mt-0.5 text-[10px] font-mono text-[#555]">
                    <span title="exposures" className="inline-flex items-center gap-1"><Eye className="w-3 h-3" strokeWidth={1.5} aria-hidden="true" />{s.exposure}</span>
                    <span title="voice starts">
                      <Mic className="inline w-3 h-3" aria-hidden="true" /> {s.voice}
                    </span>
                    <span className="inline-flex items-center gap-0.5">
                      <Send className="w-3 h-3" aria-hidden="true" /> {s.submit}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>
      )}
    </>
  );
};
