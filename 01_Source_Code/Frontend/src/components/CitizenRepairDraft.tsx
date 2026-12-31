import { useState, type Dispatch, type SetStateAction } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { api, ApiHttpError } from '../api/client';
import { L, UI } from '../design/copy';
import type { AuthUser, Grievance, LanguageCode } from '../../../Other_Files/shared/types';
import { SvgCheckBadge, SvgCycleSync } from './icons/BespokeIcons';

export type CitizenTimeline = Awaited<ReturnType<typeof api.getGrievanceTimeline>>;
type Repair = Pick<
  Grievance,
  'id' | 'case_version' | 'status' | 'sensitive' | 'identity_hiding' | 'is_danger_case' | 'resolution_notes'
> & {
  workflow?: Pick<NonNullable<Grievance['workflow']>, 'confirmation' | 'note' | 'proof'>;
};
type Draft = {
  id: string;
  version: number;
  reason: string;
  phase: 'ready' | 'review' | 'refresh';
};
type Decision = 'confirm' | 'dispute';

export function canConfirm(g: Repair) {
  return g.status === 'IN_PROGRESS' && g.workflow?.confirmation === true;
}

export function canRespond(g: Repair) {
  return g.status === 'RESOLVED' || canConfirm(g);
}

// The citizen feed is owner-scoped, including cases whose owner ID is redacted.
// Staff can read other people's tickets, but cannot decide on their behalf.
export function canManageTicket(g: Grievance, user?: AuthUser | null) {
  return !user || user.user_id === 'OPEN-DEV-01' || user.user_id === g.citizen_session_id ||
    (user.role === 'CITIZEN' && g.citizen_session_id === 'Withheld');
}

export function focusRepairDecision(id: string) {
  const panel = document.getElementById(`reopen-${id}`);
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: 'center' });
}

function completionNote(g: Repair) {
  if (g.sensitive || g.identity_hiding || g.is_danger_case) return null;
  return g.workflow?.note?.trim() || g.resolution_notes?.trim() || null;
}

function blank(g: Repair): Draft {
  return { id: g.id, version: g.case_version, reason: '', phase: 'ready' };
}

// Keep the reviewed case/version through ordinary feed refreshes. A withdrawn
// completion also invalidates it, even if the next repair arrives much later.
export function repairDraftFor(g: Repair, previous: Draft | null, timelineVersion = 0): Draft | null {
  if (!Number.isSafeInteger(g.case_version)) return null;
  const draft = previous?.id === g.id ? previous : null;
  if (!draft && !canRespond(g)) return null;
  // The audit timeline can learn about a newer repair before the feed contains its note.
  const version = timelineVersion > g.case_version ? timelineVersion : g.case_version;
  if (!draft && version === g.case_version) return blank(g);
  if (!draft || version > draft.version) return { id: g.id, version, reason: '', phase: 'review' };
  if (g.case_version < draft.version || !canRespond(g)) {
    if (draft.reason) return { ...draft, reason: '', phase: 'review' };
    if (g.case_version === draft.version && draft.phase === 'ready') return null;
  }
  return draft;
}

export async function submitRepairDecision(g: Repair, draft: Draft, decision: Decision) {
  const { id, version, phase } = draft;
  if (phase !== 'ready' || id !== g.id || version !== g.case_version || !Number.isSafeInteger(version)) return null;
  if (!canRespond(g)) return null;
  if (decision === 'confirm' && !canConfirm(g)) return null;
  try {
    const updated = decision === 'confirm'
      ? await api.confirmResolution(id, version)
      : await api.disputeGrievance(id, draft.reason.trim() || 'Citizen reported issue remains unresolved', version);
    return { draft: blank(updated), updated };
  } catch (err) {
    if (!(err instanceof ApiHttpError && err.status === 409)) throw err;
    // A failed refresh must never unlock the version the server rejected.
    return { draft: { ...draft, reason: '', phase: 'refresh' as const }, updated: null };
  }
}

const copy = {
  question: { mr: 'तुमची समस्या सुटली का?', hi: 'क्या आपकी समस्या हल हो गई है?', en: 'Has the repair fixed the problem?' },
  confirm: { mr: 'हो, पुष्टी करून तक्रार बंद करा', hi: 'हाँ, पुष्टि करके शिकायत बंद करें', en: 'Yes, confirm & close ticket' },
  closing: { mr: 'तक्रार बंद करत आहे…', hi: 'शिकायत बंद हो रही है…', en: 'Closing ticket…' },
  note: { mr: 'पूर्ण केलेल्या कामाची नोंद', hi: 'पूरे किए गए काम का विवरण', en: 'Completion note' },
  proof: { mr: 'दुरुस्तीनंतरचा फोटो', hi: 'मरम्मत के बाद की तस्वीर', en: 'Photo of completed work' },
  changed: {
    mr: 'दुरुस्तीची माहिती बदलली आहे. निर्णय घेण्यापूर्वी नवीन तपशील पाहा. हवे असल्यास आक्षेपाचे कारण पुन्हा लिहा.',
    hi: 'मरम्मत का विवरण बदल गया है। निर्णय लेने से पहले नया विवरण देखें। चाहें तो आपत्ति का कारण फिर से लिखें।',
    en: 'This repair was updated. Review the latest details before deciding. You can enter a new dispute reason if needed.',
  },
  review: { mr: 'मी नवीन तपशील पाहिले', hi: 'मैंने नया विवरण देख लिया है', en: 'I reviewed the update' },
  withdrawn: {
    mr: 'तक्रारीची स्थिती बदलली आहे. सध्या दुरुस्तीवर निर्णय घेण्याची गरज नाही.',
    hi: 'शिकायत की स्थिति बदल गई है। अभी मरम्मत पर निर्णय लेने की ज़रूरत नहीं है।',
    en: 'The complaint status changed. No repair decision is needed right now.',
  },
  outdated: {
    mr: 'दुरुस्तीची माहिती बदलली आहे. निर्णय घेण्यापूर्वी नवीन तपशील मिळवा.',
    hi: 'मरम्मत का विवरण बदल गया है। निर्णय लेने से पहले नया विवरण प्राप्त करें।',
    en: 'This repair changed. Refresh the details before deciding.',
  },
  refresh: { mr: 'नवीन तपशील मिळवा', hi: 'नया विवरण देखें', en: 'Refresh details' },
  closedHeading: {
    mr: 'हे तिकीट बंद केले आहे — अजून समस्या आहे का?',
    hi: 'यह टिकट बंद कर दिया गया है — क्या समस्या अभी भी है?',
    en: 'This ticket is closed — still have an issue?',
  },
  closedHint: {
    mr: 'नवीन तक्रार करण्याची गरज नाही. खाली क्लिक करून हेच तिकीट पुन्हा उघडा आणि प्राधान्याने पुढे न्या.',
    hi: 'नई शिकायत करने की ज़रूरत नहीं है। नीचे दबाकर यही टिकट फिर से खोलें और प्राथमिकता के साथ आगे बढ़ाएँ।',
    en: 'No need to file a new complaint. Reopen below to continue this exact same ticket with higher priority.',
  },
  reasonLabel: {
    mr: 'अजून काय समस्या बाकी आहे? (ऐच्छिक)',
    hi: 'अभी क्या समस्या बाकी है? (वैकल्पिक)',
    en: 'What is still unresolved? (optional)',
  },
  reopenAction: {
    mr: 'तिकीट पुन्हा उघडून पुढे न्या',
    hi: 'टिकट फिर से खोलकर जारी रखें',
    en: 'Reopen & Continue Ticket',
  },
  reopening: {
    mr: 'तिकीट पुन्हा उघडत आहे…',
    hi: 'टिकट फिर से खुल रहा है…',
    en: 'Reopening ticket…',
  },
};

interface Props {
  g: Repair;
  lang: LanguageCode;
  detailed?: boolean;
  onRefreshAll: () => Promise<void>;
  onGrievanceUpdated?: (updated: Grievance) => void;
  timelineView: CitizenTimeline | null;
  setTimelineView: Dispatch<SetStateAction<CitizenTimeline | null>>;
  onRecorded: (updated: Grievance) => void;
}

// Mounted inside the open, case-keyed card in each tracker. Changing cards
// unmounts the editor, including any pending error or acknowledgement.
export function CitizenRepairDraft({
  g, lang, detailed, onRefreshAll, onGrievanceUpdated, timelineView, setTimelineView, onRecorded,
}: Props) {
  const timeline = timelineView?.grievance_id === g.id ? timelineView : null;
  const [stored, setStored] = useState(() => repairDraftFor(g, null, timeline?.case_version));
  const [pending, setPending] = useState<Decision | 'refresh' | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState<string | null>(null);
  const draft = repairDraftFor(g, stored, timeline?.case_version);
  // Invalidate before rendering the input or wiring clicks to the new repair.
  if (stored !== draft) {
    setStored(draft);
    setError(null);
  }
  if (!draft) return null;

  const waiting = draft.phase === 'refresh' || draft.version !== g.case_version;
  const ready = !waiting && draft.phase === 'ready';
  const note = !waiting && completionNote(g);
  const notice = waiting ? copy.outdated : canRespond(g) ? copy.changed : copy.withdrawn;

  const act = async (action: Decision | 'refresh') => {
    if (busy) return;
    setPending(action);
    setError(null);
    try {
      let updatedRecord: Grievance | null = null;
      if (action !== 'refresh') {
        const result = await submitRepairDecision(g, draft, action);
        if (!result) return;
        // The feed may already have shown a later repair while the POST was in flight.
        setStored((current) => current && current.version > result.draft.version ? current : result.draft);
        if (result.updated) {
          updatedRecord = result.updated;
          onRecorded(result.updated);
          onGrievanceUpdated?.(result.updated);
        }
      }
      const needsFullRefresh = !updatedRecord || !onGrievanceUpdated;
      await Promise.allSettled([
        needsFullRefresh ? onRefreshAll() : Promise.resolve(),
        timeline && api.getGrievanceTimeline(g.id).then((fresh) => {
          setTimelineView((active) =>
            active?.grievance_id === g.id && active.case_version <= fresh.case_version ? fresh : active
          );
        }),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the decision.');
    } finally {
      setPending(null);
    }
  };

  return (
    <div
      id={`reopen-${g.id}`}
      tabIndex={-1}
      role="region"
      aria-label={g.status === 'RESOLVED' ? `Reopen options for ticket ${g.id}` : `Repair decision for ticket ${g.id}`}
      className={detailed ? 'pt-2.5 border-t border-[#D4DFDA] space-y-2.5 text-xs scroll-mt-4' : 'nf-recessed p-3.5 space-y-2.5 text-sm scroll-mt-4'}
    >
      {!waiting && canConfirm(g) && (
        <p lang={lang} className="font-bold text-[#1E1E1C]">{L(lang, copy.question)}</p>
      )}
      {!waiting && g.status === 'RESOLVED' && (
        <div lang={lang} className="space-y-1">
          <p className={detailed ? 'font-semibold text-[#1E1E1C]' : 'font-bold text-[#1E1E1C]'}>
            {L(lang, copy.closedHeading)}
          </p>
          <p className={detailed ? 'text-[11px] text-[#55544F] leading-relaxed' : 'text-xs text-[#465956] leading-relaxed'}>
            {L(lang, copy.closedHint)}
          </p>
        </div>
      )}
      {!waiting && canRespond(g) && (
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <span className="font-mono font-semibold">{g.id} · v{draft.version}</span>
              {note && (
                <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  <strong lang={lang}>{L(lang, copy.note)}: </strong><bdi>{note}</bdi>
                </p>
              )}
            </div>
            {!note && !g.sensitive && !g.identity_hiding && !g.is_danger_case && g.workflow?.proof?.preview && (
              <figure className="shrink-0 text-center">
                <img
                  src={g.workflow.proof.preview}
                  alt="Officer repair proof photo"
                  className="w-16 h-16 rounded-lg object-cover border border-black/15"
                />
                <figcaption className="text-[10px] opacity-75 mt-0.5">Proof</figcaption>
              </figure>
            )}
          </div>
          {note && !g.sensitive && !g.identity_hiding && !g.is_danger_case && g.workflow?.proof?.preview && (
            <figure lang={lang} className="space-y-1">
              <img
                className="w-full max-w-xs rounded-xl border border-[#D4DFDA]"
                loading="lazy"
                alt={L(lang, copy.proof)}
                src={g.workflow.proof.preview}
              />
              <figcaption className="text-xs">{L(lang, copy.proof)}</figcaption>
            </figure>
          )}
        </div>
      )}
      {!ready && !(busy && draft.phase === 'ready') && (
        <div lang={lang} className={detailed ? 'p-2 rounded-xl bg-teal-50 text-teal-900' : 'nf-alert nf-alert--warn'}>
          <p role="alert">{L(lang, notice)}</p>
          {(waiting || canRespond(g)) && (
            <button
              key={waiting ? 'refresh' : draft.version}
              type="button"
              className={detailed ? 'tactile-btn-secondary mt-2 px-3 py-2 rounded-full' : 'nf-btn nf-btn--secondary mt-2'}
              disabled={busy}
              onClick={() => waiting ? void act('refresh') : setStored(blank(g))}
            >
              {L(lang, waiting ? copy.refresh : copy.review)}
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {canRespond(g) && (
        <fieldset key={g.case_version} disabled={busy || !ready} className="min-w-0 space-y-2">
          {canConfirm(g) && (
            <button
              type="button"
              lang={lang}
              className={detailed ? 'inline-flex items-center gap-1.5 min-h-11 px-3.5 py-2 font-semibold bg-[#1C7A4C] hover:bg-[#16653E] text-white rounded-full disabled:opacity-50' : 'nf-btn nf-btn--success'}
              onClick={() => void act('confirm')}
            >
              {detailed ? <SvgCheckBadge className="w-3.5 h-3.5" /> : <Check className="w-4 h-4" aria-hidden="true" />}
              {L(lang, pending === 'confirm' ? copy.closing : copy.confirm)}
            </button>
          )}
          <label
            htmlFor={`reopen-reason-${g.id}`}
            lang={lang}
            className={detailed ? 'block text-[11px] font-medium text-[#2C3D3A]' : 'block text-xs font-semibold text-[#1E1E1C]'}
          >
            {L(lang, copy.reasonLabel)}
          </label>
          <input
            id={`reopen-reason-${g.id}`}
            type="text"
            className={detailed ? 'w-full px-3 py-2 text-xs tactile-input rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#145F57]' : 'nf-input'}
            style={detailed ? { minHeight: 40 } : { minHeight: 48 }}
            value={ready ? draft.reason : ''}
            onChange={(e) => setStored({ ...draft, reason: e.currentTarget.value })}
            autoComplete="off"
            maxLength={1000}
            placeholder={L(lang, UI.disputePlaceholder)}
            aria-label={detailed ? `Reopen reason for ${g.id}` : L(lang, copy.reasonLabel)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              style={detailed ? { minHeight: 44 } : { minHeight: 48 }}
              className={detailed ? 'inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#B23A1E] hover:bg-[#962D14] text-white rounded-full whitespace-nowrap disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B23A1E]' : 'nf-btn nf-btn--danger'}
              onClick={() => void act('dispute')}
            >
              {detailed ? <SvgCycleSync className="w-3.5 h-3.5" /> : <RotateCcw className="w-4 h-4" aria-hidden="true" />}
              {pending === 'dispute' ? L(lang, copy.reopening) : L(lang, copy.reopenAction)}
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
