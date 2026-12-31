import React, { useEffect, useState } from 'react';
import {
  clearMiniPcme,
  getMiniPcmeEvents,
  type MiniPcmeEvent,
} from '../utils/pcme';
import { SvgNodeGraph } from './icons/BespokeIcons';

interface MiniPcmeDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MiniPcmeDrawer: React.FC<MiniPcmeDrawerProps> = ({ isOpen, onClose }) => {
  const [events, setEvents] = useState<MiniPcmeEvent[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setEvents(getMiniPcmeEvents());

    const handleUpdate = () => setEvents(getMiniPcmeEvents());
    window.addEventListener('nyayaflow:mini_pcme', handleUpdate);
    return () => window.removeEventListener('nyayaflow:mini_pcme', handleUpdate);
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleClear = () => {
    clearMiniPcme();
    setEvents(getMiniPcmeEvents());
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-2xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm bg-[#F4F3F0] border-l border-[#D4DFDA] h-full flex flex-col p-4 shadow-2xl overflow-hidden text-[#1E1E1C] animate-drawer-in">
        {/* Top Header */}
        <div className="flex items-center justify-between pb-3 border-b border-[#D4DFDA]">
          <div className="flex items-center gap-2">
            <SvgNodeGraph className="w-4 h-4 text-[#1E1E1C] shrink-0" />
            <div>
              <h2 className="text-sm font-bold text-[#1E1E1C] font-sans">
                Mini PCME Memory
              </h2>
              <p className="text-[10px] font-mono text-[#55544F]">
                Persistent Civic Evidence ({events.length} events)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleClear}
              className="text-[10px] font-mono text-[#B23A1E] hover:underline px-2 py-0.5 rounded border border-[#FECACA] bg-[#FEF2F2]"
              title="Clear memory"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="p-1 rounded text-[#55544F] hover:text-[#1E1E1C] text-base leading-none"
            >
              &times;
            </button>
          </div>
        </div>

        {/* Event List */}
        <div className="flex-1 overflow-y-auto space-y-2 py-3 pr-1 text-xs">
          {events.length === 0 ? (
            <div className="text-center py-10 text-[11px] text-[#DCD9D2] font-mono italic">
              No recent memory events recorded.
            </div>
          ) : (
            events.map((e) => (
              <div
                key={e.id}
                className="p-2.5 rounded-xl border border-[#D4DFDA] bg-[#FFFFFF] shadow-2xs space-y-1"
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`text-[9px] font-mono font-bold px-1 py-0.2 rounded uppercase ${
                      e.actor === 'CITIZEN'
                        ? 'bg-[#F1EFEA] text-[#1E1E1C]'
                        : e.actor === 'HUMAN_OFFICER'
                        ? 'bg-[#F1EFEA] text-[#1E1E1C]'
                        : 'bg-[#F1EFEA] text-[#1E1E1C]'
                    }`}
                  >
                    {e.actor}
                  </span>
                  <span className="text-[10px] font-mono text-[#DCD9D2]">
                    {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                </div>

                <div className="font-semibold text-[#1E1E1C] text-xs leading-snug">
                  {e.title}
                </div>

                {e.detail && (
                  <p className="text-[11px] text-[#55544F] leading-relaxed">
                    {e.detail}
                  </p>
                )}

                {e.tags && e.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {e.tags.map((t, i) => (
                      <span
                        key={i}
                        className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-[#F4F3F0] text-[#55544F] border border-[#D4DFDA]"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="pt-2 border-t border-[#D4DFDA] text-[9px] font-mono text-[#55544F] flex items-center justify-between">
          <span>Key: nyayaflow.mini_pcme.v1</span>
          <span className="inline-flex items-center gap-1.5 text-[#1C7A4C] font-bold">
            <span className="w-1.5 h-1.5 rounded-full bg-[#1C7A4C]" />
            Active
          </span>
        </div>
      </div>
    </div>
  );
};
