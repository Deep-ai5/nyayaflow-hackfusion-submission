/**
 * PCME (Persistent Civic Memory & Evidence)
 * ---------------------------------------------
 * Recent events recorded in this browser. The server keeps the case history.
 */

export const MINI_PCME_KEY = 'nyayaflow.mini_pcme.v1';
export const PCME_STORAGE_KEY = 'nyayaflow.pcme.v1';
export const MINI_PCME_MAX = 60;

export interface PcmeEvent {
  id: string;
  type: string;
  title: string;
  detail?: string;
  actor?: 'AI_SYSTEM' | 'HUMAN_OFFICER' | 'CITIZEN' | 'ADMIN';
  tags?: string[];
  at: number;
  rule_id?: string;
  confidence?: number;
  taluka?: string;
  grievance_id?: string;
}

export type MiniPcmeEvent = PcmeEvent;

export interface PcmeSummary {
  totalEvents: number;
  autoResolvedCount: number;
  sensitiveCount: number;
  disputeCount: number;
  uniqueTags: string[];
}

function storedEvents(key: string): PcmeEvent[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    // Earlier versions copied three sample events into both lists on first write.
    return parsed.filter(
      (event) => event && typeof event.id === 'string' &&
        !(event.id === 'm-1' && event.type === 'policy_init') &&
        !(event.id === 'm-2' && event.type === 'rag_ready') &&
        !(event.id === 'm-3' && event.type === 'case_seeded')
    );
  } catch {
    return null;
  }
}

export function getMiniPcmeEvents(): MiniPcmeEvent[] {
  return storedEvents(MINI_PCME_KEY) ?? [];
}

export function readStoredPcmeEvents(): PcmeEvent[] {
  const events = storedEvents(PCME_STORAGE_KEY);
  return events?.length ? events : getMiniPcmeEvents();
}

export function recordMiniPcme(
  type: string,
  title: string,
  detail?: string,
  actor: 'AI_SYSTEM' | 'HUMAN_OFFICER' | 'CITIZEN' | 'ADMIN' = 'AI_SYSTEM',
  tags?: string[]
): MiniPcmeEvent | null {
  if (typeof window === 'undefined') return null;
  try {
    const current = getMiniPcmeEvents();
    const event: MiniPcmeEvent = {
      id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      type,
      title: title.slice(0, 120),
      detail: detail ? detail.slice(0, 200) : undefined,
      actor,
      tags: tags?.slice(0, 5),
      at: Date.now(),
    };
    const next = [event, ...current].slice(0, MINI_PCME_MAX);
    window.localStorage.setItem(MINI_PCME_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('nyayaflow:mini_pcme', { detail: event }));
    window.dispatchEvent(new CustomEvent('nyayaflow:pcme', { detail: event }));
    return event;
  } catch {
    return null;
  }
}

export function recordPcmeEvent(
  event: Omit<PcmeEvent, 'id' | 'at'> & { id?: string; at?: number }
): PcmeEvent | null {
  if (typeof window === 'undefined') return null;
  try {
    const current = readStoredPcmeEvents();
    const newEvent: PcmeEvent = {
      id: event.id || `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: event.at || Date.now(),
      ...event,
    };
    const next = [newEvent, ...current].slice(0, 100);
    window.localStorage.setItem(PCME_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('nyayaflow:pcme', { detail: newEvent }));
    return newEvent;
  } catch {
    return null;
  }
}

export function clearMiniPcme(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(MINI_PCME_KEY);
    window.dispatchEvent(new CustomEvent('nyayaflow:mini_pcme', { detail: null }));
    window.dispatchEvent(new CustomEvent('nyayaflow:pcme', { detail: null }));
  } catch {
    // ignore
  }
}

export function clearPcmeEvents(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PCME_STORAGE_KEY);
    window.localStorage.removeItem(MINI_PCME_KEY);
    window.dispatchEvent(new CustomEvent('nyayaflow:pcme', { detail: null }));
    window.dispatchEvent(new CustomEvent('nyayaflow:mini_pcme', { detail: null }));
  } catch {
    // ignore
  }
}

export function computePcmeSummary(events: PcmeEvent[]): PcmeSummary {
  let autoResolvedCount = 0;
  let sensitiveCount = 0;
  let disputeCount = 0;
  const tagSet = new Set<string>();

  for (const e of events) {
    if (e.title?.toLowerCase().includes('auto-resolve') || e.tags?.includes('auto-resolve')) {
      autoResolvedCount++;
    }
    if (e.rule_id === 'RULE_SENSITIVE_NO_AUTO_CLOSE' || e.tags?.includes('sensitive:true')) {
      sensitiveCount++;
    }
    if (e.type === 'dispute_loop') {
      disputeCount++;
    }
    if (e.tags && Array.isArray(e.tags)) {
      e.tags.forEach((t) => tagSet.add(t));
    }
  }

  return {
    totalEvents: events.length,
    autoResolvedCount,
    sensitiveCount,
    disputeCount,
    uniqueTags: Array.from(tagSet),
  };
}
