import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Command,
  ExternalLink,
  FileText,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { VARIANTS, type VariantId } from '../design/variants';
import type { Grievance } from '../../../Other_Files/shared/types';

export interface CommandAction {
  id: string;
  group: 'Navigate' | 'Workspace' | 'Tickets' | 'Appearance';
  label: string;
  hint?: string;
  keywords?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandAction[];
  onSelectVariant: (id: VariantId) => void;
  currentVariant: VariantId;
  grievances?: Grievance[];
  onSelectGrievance?: (id: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  actions,
  onSelectVariant,
  currentVariant,
  grievances,
  onSelectGrievance,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIdx(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const allItems = useMemo<CommandAction[]>(() => {
    const ticketItems: CommandAction[] =
      grievances?.length && onSelectGrievance
        ? grievances.map((g) => ({
            id: `ticket-${g.id}`,
            group: 'Tickets',
            label: `${g.id} · ${g.category_name || g.category_id || 'Complaint'}`,
            hint: `${g.status} · ${g.taluka}`,
            keywords: `${g.id} ${g.taluka} ${g.locality} ${g.category_name} ${g.category_id ?? ''} ${g.status} ${g.priority_band}`,
            icon: <FileText className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />,
            run: () => onSelectGrievance(g.id),
          }))
        : [];
    const variantItems: CommandAction[] = VARIANTS.map((v) => ({
      id: `variant-${v.id}`,
      group: 'Appearance',
      label: `Theme ${v.code}: ${v.name}`,
      hint: v.id === currentVariant ? 'Active' : v.marathi,
      keywords: `theme variant ${v.id} ${v.name} ${v.search}`,
      icon: <Sparkles className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />,
      run: () => onSelectVariant(v.id),
    }));
    return [...actions, ...ticketItems, ...variantItems];
  }, [actions, currentVariant, grievances, onSelectGrievance, onSelectVariant]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((item) =>
      `${item.label} ${item.hint ?? ''} ${item.group} ${item.keywords ?? ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Enter' && filtered[activeIdx]) {
        e.preventDefault();
        filtered[activeIdx].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIdx, filtered, onClose, open]);

  if (!open) return null;

  const groups = Array.from(new Set(filtered.map((x) => x.group)));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick command palette"
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-[#1E1E1C]/40 backdrop-blur-[3px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="samvad-pop w-full max-w-lg rounded-2xl bg-white border border-[#DCD9D2] shadow-2xl overflow-hidden text-[#1E1E1C]">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[#D4DFDA] bg-[#F4F3F0]">
          <Search className="w-4 h-4 text-[#55544F] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a GRV ticket, screen, action, or theme..."
            aria-label="Search commands"
            className="flex-1 bg-transparent text-sm text-[#1E1E1C] placeholder:text-[#647874] focus:outline-none"
          />
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-white border border-[#D4DFDA] font-mono text-[10px] text-[#55544F]">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-lg text-[#55544F] hover:bg-[#E8EFEA]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2 space-y-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#55544F]">
              No matching command for “{query}”.
            </div>
          ) : (
            groups.map((group) => (
              <div key={group} className="space-y-0.5">
                <div className="px-2.5 py-1 text-[11px] font-medium text-[#55544F]">{group}</div>
                {filtered
                  .filter((item) => item.group === group)
                  .map((item) => {
                    const flatIdx = filtered.indexOf(item);
                    const isActive = flatIdx === activeIdx;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIdx(flatIdx)}
                        onClick={() => {
                          item.run();
                          onClose();
                        }}
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left text-sm transition-colors ${
                          isActive
                            ? 'bg-[#F1EFEA] text-[#1E1E1C] font-semibold'
                            : 'text-[#1E1E1C] hover:bg-[#F4F3F0]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          <span className="shrink-0">{item.icon}</span>
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.hint && (
                          <span className="text-[11px] font-mono text-[#55544F] shrink-0">
                            {item.hint}
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            ))
          )}
        </div>

        <div className="px-4 py-2 border-t border-[#D4DFDA] bg-[#F4F3F0] flex items-center justify-between text-[11px] text-[#55544F]">
          <span className="inline-flex items-center gap-1.5">
            <Command className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Use arrows &amp; Enter to jump</span>
          </span>
          <span className="font-mono">Ctrl/⌘ K</span>
        </div>
      </div>
    </div>
  );
};

export const CommandIcons = {
  FileText,
  Users,
  ShieldCheck,
  ExternalLink,
  RefreshCw,
};
