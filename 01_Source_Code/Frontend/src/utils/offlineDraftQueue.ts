import type { IntakeDraftResponse, LanguageCode } from '../../../Other_Files/shared/types';

const DRAFT_STORAGE_KEY = 'nyayaflow_citizen_draft_v1';
const QUEUE_STORAGE_KEY = 'nyayaflow_offline_queue_v1';

export interface SavedCitizenDraft {
  draft_uuid: string;
  language: LanguageCode;
  complaint_text: string;
  answers: Record<string, string | number | boolean>;
  saved_at: string;
}

export interface QueuedGrievanceSubmission {
  submission_id: string;
  payload: Record<string, unknown>;
  created_at: string;
  attempts: number;
  last_error: string | null;
}

export function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sub-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

/**
 * Saves an unfinished complaint draft locally for resume-later (Ext 5).
 * Deliberately excludes auth tokens, phone numbers, and identity PII.
 */
export function saveCitizenDraft(draft: SavedCitizenDraft): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCitizenDraft(): SavedCitizenDraft | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedCitizenDraft>;
    if (!parsed || typeof parsed.draft_uuid !== 'string') return null;
    return {
      draft_uuid: parsed.draft_uuid,
      language: parsed.language === 'hi' || parsed.language === 'en' ? parsed.language : 'mr',
      complaint_text: typeof parsed.complaint_text === 'string' ? parsed.complaint_text : '',
      answers: parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : {},
      saved_at: typeof parsed.saved_at === 'string' ? parsed.saved_at : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function clearCitizenDraft(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function loadOfflineQueue(): QueuedGrievanceSubmission[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedGrievanceSubmission[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(items: QueuedGrievanceSubmission[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore
  }
}

export function enqueueOfflineSubmission(
  submissionId: string,
  payload: Record<string, unknown>,
  errorMessage: string | null = null
): QueuedGrievanceSubmission[] {
  const current = loadOfflineQueue();
  const exists = current.find((x) => x.submission_id === submissionId);
  if (exists) {
    exists.attempts += 1;
    exists.last_error = errorMessage;
    saveOfflineQueue(current);
    return current;
  }
  const next: QueuedGrievanceSubmission[] = [
    ...current,
    {
      submission_id: submissionId,
      payload: { ...payload, submission_id: submissionId },
      created_at: new Date().toISOString(),
      attempts: 1,
      last_error: errorMessage,
    },
  ];
  saveOfflineQueue(next);
  return next;
}

export function removeOfflineSubmission(submissionId: string): QueuedGrievanceSubmission[] {
  const next = loadOfflineQueue().filter((x) => x.submission_id !== submissionId);
  saveOfflineQueue(next);
  return next;
}

export function isLikelyNetworkFailure(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('offline') ||
    msg.includes('load failed')
  );
}

export function buildPendingSummary(
  draft: IntakeDraftResponse | null,
  complaintText: string
): string {
  const preview = (draft?.ai_summary || complaintText || '').trim();
  return preview.length > 72 ? `${preview.slice(0, 72)}...` : preview;
}
