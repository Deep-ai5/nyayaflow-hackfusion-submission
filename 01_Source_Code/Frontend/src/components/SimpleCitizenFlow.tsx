import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  Mic,
  Pencil,
  Phone,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  Volume2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { api, ApiHttpError } from '../api/client';
import { discardLocal, deliver, loadLocal, saveLocal, type Pending } from '../api/pending';
import { tracePath } from '../../../Other_Files/shared/publicUrl';
import type {
  AssistantPrefillDraft,
  AuthUser,
  Grievance,
  GrievanceStatus,
  IntakeDraftResponse,
  LanguageCode,
} from '../../../Other_Files/shared/types';
import type { Answer } from '../../../Other_Files/shared/workflow';
import {
  ISSUES,
  L,
  LANG_LABEL,
  STATUS_COPY,
  TALUKA_SUGGESTIONS,
  UI,
  type IssueDef,
  type IssueKind,
  type LocalText,
} from '../design/copy';
import { VARIANT_MAP, trackAbEvent, type VariantId } from '../design/variants';
import { CaseWork, Questions } from './CaseWork';
import { CitizenFeedbackPanel } from './CitizenFeedbackPanel';
import { CitizenReceiptCard } from './CitizenReceiptCard';
import { canConfirm, canManageTicket, canRespond, CitizenRepairDraft, focusRepairDecision } from './CitizenRepairDraft';
import { CitizenRepairHistory } from './CitizenRepairHistory';
import { useCitizenTracker } from './useCitizenTracker';
import { GrievanceJourneyTimeline } from './GrievanceJourneyTimeline';
import { CaseThreadPanel } from './CaseThreadPanel';
import type { LiveToolActionEvent, PortalNavDestination } from './LiveVoiceFallback';

const LiveVoiceFallback = lazy(() =>
  import('./LiveVoiceFallback').then((m) => ({ default: m.LiveVoiceFallback }))
);
import {
  EmptyArt,
  GuideAvatar,
  HeroScene,
  IssueArt,
  OfflinePouchArt,
  OfficerVikramPose,
  SuccessArt,
  TrackArt,
} from './illustrations/NyayaArt';
import { SketchBackdrop } from './illustrations/SketchBackdrop';
import {
  type CompressedSafeImage,
  formatBytesCompact,
  validateAndCompressImage,
} from '../utils/imageSecurity';

interface SimpleCitizenFlowProps {
  grievances: Grievance[];
  selectedId: string | null;
  onSelectGrievance: (id: string) => void;
  onRefreshAll: () => Promise<void>;
  onGrievanceUpdated?: (g: Grievance, replaceId?: string) => void;
  onRemoveGrievance?: (id: string) => void;
  authUser?: AuthUser | null;
  variant: VariantId;
  lang?: LanguageCode;
  onLangChange?: (lang: LanguageCode) => void;
  prefillDraft?: AssistantPrefillDraft | null;
  prefillNonce?: number;
}

type Step = 'home' | 'describe' | 'review' | 'done' | 'track';
type TrackFilter = 'ALL' | 'PENDING' | 'RESOLVED' | 'ESCALATED';

function isSubmittingStatus(status: GrievanceStatus | string): boolean {
  return status === 'SUBMITTING';
}

function buildOptimisticSubmission(
  entry: Pending,
  draft: IntakeDraftResponse | null,
  citizenName: string,
  citizenPhone: string,
  authUser: AuthUser | null
): Grievance {
  const now = new Date().toISOString();
  const localId = `LOCAL-${entry.key.slice(0, 8).toUpperCase()}`;
  const payload = entry.payload;
  const originalText = String(payload.original_text ?? draft?.original_text ?? '');
  const taluka = String(payload.taluka ?? draft?.taluka ?? 'Unspecified');
  const locality = String(payload.locality ?? draft?.locality ?? 'Unspecified');
  return {
    id: localId,
    citizen_session_id: authUser?.user_id ?? 'local-session',
    citizen_name_masked: citizenName.trim() || authUser?.full_name || 'Citizen',
    citizen_contact_masked: citizenPhone.trim() || 'Local device',
    original_text: originalText,
    normalized_english_query: String(
      payload.normalized_english_query ?? draft?.normalized_english_query ?? originalText
    ),
    ai_summary: String(payload.ai_summary ?? draft?.ai_summary ?? originalText.slice(0, 140)),
    language: (payload.language as LanguageCode) ?? draft?.language ?? 'mr',
    category_id: (payload.category_id as string | null) ?? draft?.proposed_category_id ?? null,
    category_name: draft?.proposed_category_name ?? 'Submitting…',
    subcategory_name: draft?.proposed_subcategory ?? '',
    department_id: null,
    department_name: draft?.proposed_department_name ?? 'Routing…',
    taluka,
    locality,
    landmark: (payload.landmark as string | null) ?? draft?.landmark ?? null,
    urgency: String(payload.urgency ?? draft?.urgency ?? 'MEDIUM'),
    sentiment: (payload.sentiment as Grievance['sentiment']) ?? draft?.sentiment ?? 'CONCERNED',
    confidence: Number(payload.confidence ?? draft?.confidence ?? 0.8),
    priority_score: 0.5,
    priority_band: 'P3',
    priority_breakdown: {
      severity_score: 0.5,
      urgency_score: 0.5,
      population_score: 0.2,
      total_score: 0.5,
      band: 'P3',
      floor_applied: false,
      distinct_citizens: 1,
      hazard_cues: [],
      reasons: ['Submitting to control plane…'],
    },
    status: 'SUBMITTING' as GrievanceStatus,
    policy_decision: 'ALLOW',
    policy_rule_id: 'PENDING_SUBMISSION',
    sensitive: false,
    identity_hiding: false,
    ai_auto_closed: false,
    resolution_actor: null,
    resolution_notes: null,
    copilot_draft: null,
    incident_id: null,
    submitted_at: now,
    due_at: now,
    case_version: 0,
    trace_id: `trace-pending-${entry.key.slice(0, 8)}`,
    spans: [],
  };
}

function isPendingG(g: Grievance): boolean {
  return (
    isSubmittingStatus(g.status) ||
    g.status === 'SUBMITTED' ||
    g.status === 'IN_PROGRESS' ||
    g.status === 'PENDING_HUMAN_REVIEW' ||
    g.status === 'WORK_ORDER_DISPATCHED'
  );
}

function isEscalatedG(g: Grievance): boolean {
  return (
    g.status === 'REOPENED_DISPUTE' ||
    g.sensitive ||
    g.policy_decision === 'DENY' ||
    g.policy_decision === 'MANUAL_ONLY'
  );
}

function speakText(text: string, lang: LanguageCode): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = LANG_LABEL[lang].speak;
    utter.rate = 0.92;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

const StatusIcon: React.FC<{ g: Grievance }> = ({ g }) => {
  if (g.status === 'RESOLVED') {
    return (
      <span className="nf-track-icon" style={{ background: 'var(--nf-success-soft)', color: '#1C7A4C' }}>
        <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
      </span>
    );
  }
  if (g.status === 'REOPENED_DISPUTE' || g.sensitive) {
    return (
      <span className="nf-track-icon" style={{ background: 'var(--nf-danger-soft)', color: '#b91c1c' }}>
        <AlertTriangle className="w-6 h-6" aria-hidden="true" />
      </span>
    );
  }
  if (g.status === 'PENDING_HUMAN_REVIEW') {
    return (
      <span className="nf-track-icon" style={{ background: 'var(--nf-warn-soft)', color: '#1E1E1C' }}>
        <Clock3 className="w-6 h-6" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="nf-track-icon" style={{ background: 'var(--nf-accent-soft)', color: 'var(--nf-accent)' }}>
      <Send className="w-6 h-6" aria-hidden="true" />
    </span>
  );
};

const JOURNEY_STEPS: { Icon: LucideIcon; label: LocalText }[] = [
  { Icon: Mic, label: { mr: 'बोला', hi: 'बोलिए', en: 'Speak' } },
  { Icon: Sparkles, label: { mr: 'AI समजते', hi: 'AI समझता है', en: 'AI understands' } },
  { Icon: Users, label: { mr: 'अधिकारी पाहतात', hi: 'अधिकारी देखते हैं', en: 'Officer reviews' } },
  { Icon: CheckCircle2, label: { mr: 'समाधान', hi: 'समाधान', en: 'Resolved' } },
];

const MARQUEE_TEXT: LocalText = {
  mr: 'फक्त बोलायचे ✦ कोई फॉर्म नहीं ✦ ३ भाषा — मराठी · हिंदी · English ✦ ऑफलाइनही चालते ✦ QR पावती ✦ अधिकारी थेट पाहतात ✦ 112 मदत',
  hi: 'बस बोलिए ✦ कोई फॉर्म नहीं ✦ 3 भाषाएँ — मराठी · हिंदी · English ✦ ऑफलाइन भी चलता है ✦ QR रसीद ✦ अधिकारी सीधे देखते हैं ✦ 112 मदद',
  en: 'Just speak ✦ No forms ✦ 3 languages — मराठी · हिंदी · English ✦ Works offline ✦ QR receipt ✦ Officers see it live ✦ 112 help',
};

export const SimpleCitizenFlow: React.FC<SimpleCitizenFlowProps> = ({
  grievances,
  selectedId,
  onSelectGrievance,
  onRefreshAll,
  onGrievanceUpdated,
  onRemoveGrievance,
  authUser = null,
  variant,
  lang: controlledLang,
  onLangChange,
  prefillDraft = null,
  prefillNonce = 0,
}) => {
  const meta = VARIANT_MAP[variant];
  const isChat = variant === 'c';

  const [internalLang, setInternalLang] = useState<LanguageCode>('mr');
  const lang = controlledLang ?? internalLang;
  const setLang = useCallback(
    (next: LanguageCode) => {
      if (onLangChange) onLangChange(next);
      else setInternalLang(next);
    },
    [onLangChange]
  );
  const [linkedTicket] = useState(() => {
    if (typeof window === 'undefined' || window.location.pathname !== '/citizen' || prefillDraft) return null;
    const query = new URLSearchParams(window.location.search);
    const id = (query.get('ticket') ?? query.get('case'))?.trim().toUpperCase();
    return id && /^[A-Z0-9_-]{1,100}$/.test(id) ? id : null;
  });
  const [step, setStep] = useState<Step>(linkedTicket ? 'track' : 'home');
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    if (!prefillDraft || !prefillNonce) return;
    setComplaintText(prefillDraft.text);
    setDraft(null);
    setErrorMsg(null);
    setStep('describe');
  }, [prefillDraft, prefillNonce]);

  const [complaintText, setComplaintText] = useState('');
  const [draft, setDraft] = useState<IntakeDraftResponse | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcriptNeedsCheck, setTranscriptNeedsCheck] = useState(false);
  const [issueHint, setIssueHint] = useState<IssueKind | null>(null);
  const [followUpTurns, setFollowUpTurns] = useState(0);
  const [followUpText, setFollowUpText] = useState('');

  const [voiceRecorderOpen, setVoiceRecorderOpen] = useState(false);
  const [voiceStartTrigger, setVoiceStartTrigger] = useState(0);
  const [recording, setRecording] = useState(false);
  const [playingTts, setPlayingTts] = useState(false);

  const [evidencePhoto, setEvidencePhoto] = useState<CompressedSafeImage | null>(null);
  const [compressingPhoto, setCompressingPhoto] = useState(false);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [showProfile, setShowProfile] = useState(false);
  const [citizenName, setCitizenName] = useState(authUser?.full_name || '');
  const [citizenPhone, setCitizenPhone] = useState('');

  const [pending, setPending] = useState<Pending | undefined>(undefined);
  const [savedDraft, setSavedDraft] = useState(false);
  const [latestReceiptId, setLatestReceiptId] = useState<string | null>(null);
  const [createdGrievance, setCreatedGrievance] = useState<Grievance | null>(null);
  const [openReceiptId, setOpenReceiptId] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(linkedTicket ? null : selectedId);
  const [trackFilter, setTrackFilter] = useState<TrackFilter>('ALL');
  const [trackQuery, setTrackQuery] = useState(linkedTicket ?? '');
  const { timelineView, setTimelineView, lookup, clearLookup, trackedRows, updateDetail, refreshTracked } = useCitizenTracker();

  const sending = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const account = authUser?.user_id ?? 'demo';
  const pendingKey = `pending:${account}`;
  const draftKey = `draft:${account}`;
  const localDraft = { complaintText, language: lang, draft, answers, evidencePhoto };

  const t = useCallback((text: Parameters<typeof L>[1]) => L(lang, text), [lang]);
  const announceStep = useCallback((message: string) => setAnnounce(message), []);

  /* --------------------------- offline queue --------------------------- */

  const send = useCallback(
    async (entry: Pending, optimisticOverride?: Grievance) => {
      if (sending.current) return;
      sending.current = true;
      setSubmitting(true);
      setErrorMsg(null);
      const optimistic =
        optimisticOverride ??
        buildOptimisticSubmission(entry, draft, citizenName, citizenPhone, authUser);
      if (!optimisticOverride) {
        onGrievanceUpdated?.(optimistic);
        setCreatedGrievance(optimistic);
        setLatestReceiptId(optimistic.id);
        setExpandedId(optimistic.id);
        onSelectGrievance(optimistic.id);
        setStep('done');
      }
      try {
        const created = await deliver(pendingKey, entry);
        setPending(undefined);
        setDraft(null);
        setComplaintText('');
        setEvidencePhoto(null);
        setAnswers({});
        setSavedDraft(false);
        await discardLocal(draftKey);
        if (onGrievanceUpdated) {
          onGrievanceUpdated(created, optimistic.id);
        } else {
          void onRefreshAll();
        }
        setLatestReceiptId(created.id);
        setCreatedGrievance(created);
        setOpenReceiptId(created.id);
        setExpandedId(created.id);
        trackAbEvent('submit', variant, created.id);
        onSelectGrievance(created.id);
        setStep('done');
        setAnnounce(L(lang, UI.successTitle));
      } catch (err) {
        onRemoveGrievance?.(optimistic.id);
        setCreatedGrievance(null);
        setLatestReceiptId(null);
        setOpenReceiptId(null);
        setErrorMsg(err instanceof Error ? err.message : 'Could not send. Retry when connected.');
      } finally {
        sending.current = false;
        setSubmitting(false);
      }
    },
    [
      authUser,
      citizenName,
      citizenPhone,
      draft,
      draftKey,
      lang,
      onGrievanceUpdated,
      onRefreshAll,
      onRemoveGrievance,
      onSelectGrievance,
      pendingKey,
      variant,
    ]
  );

  useEffect(() => {
    let mounted = true;
    Promise.all([loadLocal<Pending>(pendingKey), loadLocal<typeof localDraft>(draftKey)])
      .then(([entry, saved]) => {
        if (!mounted) return;
        if (saved) {
          setComplaintText(saved.complaintText ?? '');
          if (saved.language) setLang(saved.language);
          if (saved.draft) setDraft(saved.draft);
          if (saved.answers) setAnswers(saved.answers);
          if (saved.evidencePhoto) setEvidencePhoto(saved.evidencePhoto);
          setSavedDraft(true);
        }
        if (entry) {
          setPending(entry);
          if (!linkedTicket && navigator.onLine) void send(entry);
        }
      })
      .catch(() => {
        // Device storage unavailable — keep the session usable in memory.
      });
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKey]);

  useEffect(() => {
    if (!pending || (linkedTicket && step === 'track')) return;
    const retry = () => void send(pending);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [pending, send, linkedTicket, step]);

  useEffect(() => {
    if (!voiceRecorderOpen) return;
    const id = window.setTimeout(() => {
      document.getElementById('nf-voice-recorder')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => window.clearTimeout(id);
  }, [voiceRecorderOpen]);

  /* --------------------------- draft helpers --------------------------- */

  const saveDraft = async () => {
    try {
      await saveLocal(draftKey, localDraft);
      setSavedDraft(true);
      setAnnounce(L(lang, UI.draftSaved));
    } catch {
      setErrorMsg('Device storage unavailable. Keep this page open.');
    }
  };

  const resumeDraft = async () => {
    try {
      const saved = await loadLocal<typeof localDraft>(draftKey);
      if (saved) {
        setComplaintText(saved.complaintText ?? '');
        setLang(saved.language ?? 'mr');
        setDraft(saved.draft ?? null);
        setAnswers(saved.answers ?? {});
        setEvidencePhoto(saved.evidencePhoto ?? null);
        if (saved.draft) setStep('review');
      }
    } catch {
      setErrorMsg('Unable to read the saved report.');
    }
  };

  const deliverDraft = useCallback(
    (d: IntakeDraftResponse, text: string) => {
      setDraft(d);
      setComplaintText(text);
      setTranscriptNeedsCheck(false);
      setFollowUpTurns(0);
      setStep('review');
      trackAbEvent('draft', variant, d.proposed_category_id ?? 'unclassified');
      setAnnounce(L(lang, UI.reviewTitle));
    },
    [lang, variant]
  );

  const handleAnalyzeDraft = async (overrideText?: string) => {
    const targetText = (overrideText ?? complaintText).trim();
    if (!targetText) {
      setErrorMsg(`${L(lang, UI.speakHint)} / ${L(lang, UI.typeInstead)}`);
      return;
    }
    setErrorMsg(null);

    // Conversational status lookup if a grievance ID is spoken/typed.
    const refMatch = targetText.match(/\b(GRV-\d{4}-\d+)\b/i);
    const isTrackingIntent =
      Boolean(refMatch) &&
      (targetText.length <= 40 ||
        /status|track|update|timeline|check|where|स्थिती|स्टेटस|काय झाले|कहाँ तक|कहाँ|ट्रॅक/i.test(targetText));
    if (refMatch && isTrackingIntent) {
      setAnalyzing(true);
      try {
        const targetLookupId = refMatch![1].toUpperCase();
        const res = await lookup(targetLookupId);
        if (!res) return;
        setTrackFilter('ALL');
        setExpandedId(res.grievance_id);
        setTrackQuery(res.grievance_id);
        onSelectGrievance(res.grievance_id);
        setStep('track');
        announceStep(`${res.grievance_id} · ${res.status}`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Complaint ${refMatch[1]} was not found.`);
      } finally {
        setAnalyzing(false);
      }
      return;
    }

    setAnalyzing(true);
    try {
      const res = await api.draftIntake(targetText, lang);
      deliverDraft(res, targetText);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to understand the complaint. Please try again.');
    } finally {
      setAnalyzing(false);
    }
  };

  const addDetail = async (value: string) => {
    const v = value.trim();
    if (!v || analyzing) return;
    const combined = complaintText.includes(v) ? complaintText : `${complaintText.trim()} ${v}`.trim();
    setComplaintText(combined);
    setFollowUpText('');
    setFollowUpTurns((n) => n + 1);
    setErrorMsg(null);
    setAnalyzing(true);
    try {
      const knownTaluka =
        TALUKA_SUGGESTIONS.find((item) => item.toLowerCase() === v.toLowerCase()) ??
        (draft?.taluka && draft.taluka !== 'Unspecified' ? draft.taluka : undefined);
      const nextLocality =
        draft?.locality && draft.locality !== 'Unspecified'
          ? draft.locality
          : v;
      const res = await api.draftIntake(
        combined,
        lang,
        draft?.proposed_category_id
          ? {
              category_id: draft.proposed_category_id,
              taluka: knownTaluka ?? undefined,
              locality: nextLocality,
            }
          : undefined
      );
      const patched: IntakeDraftResponse = {
        ...res,
        taluka: !res.taluka || res.taluka === 'Unspecified' ? (knownTaluka ?? v) : res.taluka,
        locality: !res.locality || res.locality === 'Unspecified' ? v : res.locality,
        original_text: combined,
      };
      setDraft(patched);
    } catch {
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              taluka: prev.taluka === 'Unspecified' ? v : prev.taluka,
              locality: prev.locality === 'Unspecified' ? v : prev.locality,
              original_text: combined,
            }
          : prev
      );
    } finally {
      setAnalyzing(false);
    }
  };

  /* --------------------------- voice --------------------------- */

  const startVoice = () => {
    trackAbEvent('voice_start', variant, lang);
    setErrorMsg(null);
    setStep((prev) => (prev === 'describe' ? prev : 'describe'));
    setVoiceRecorderOpen(true);
    setVoiceStartTrigger((n) => n + 1);
  };

  const addVoiceTranscript = (transcript: string) => {
    setVoiceRecorderOpen(false);
    setStep('describe');
    setComplaintText((prev) => prev.trimEnd().endsWith(transcript) ? prev : `${prev.trimEnd()} ${transcript}`.trimStart());
    setDraft(null);
    setTranscriptNeedsCheck(true);
    setAnnounce(L(lang, UI.clarifyNote));
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  /* --------------------------- photo --------------------------- */

  const handlePhoto = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setCompressingPhoto(true);
    try {
      const safe = await validateAndCompressImage(file);
      setEvidencePhoto(safe);
    } catch (err) {
      setEvidencePhoto(null);
      setErrorMsg(err instanceof Error ? err.message : 'Photo rejected by security validator.');
    } finally {
      setCompressingPhoto(false);
    }
  };

  /* --------------------------- read aloud --------------------------- */

  const readbackText = draft
    ? lang === 'mr'
      ? draft.readback_mr
      : lang === 'hi'
        ? draft.readback_hi
        : draft.readback_en
    : '';

  const handlePlayReadback = async () => {
    if (!draft) return;
    trackAbEvent('listen', variant, 'review');
    setErrorMsg(null);
    setPlayingTts(true);
    try {
      const res = await api.synthesizeSpeech(readbackText, lang);
      const audio = new Audio(`data:${res.mime_type};base64,${res.audio_base64}`);
      audio.onended = () => setPlayingTts(false);
      audio.onerror = () => setPlayingTts(false);
      await audio.play();
      return;
    } catch {
      // fall through to browser speech
    }
    const ok = speakText(readbackText, lang);
    setPlayingTts(false);
    if (!ok) setErrorMsg('Read-back audio is unavailable in this browser.');
  };

  const listenStep = () => {
    trackAbEvent('listen', variant, step);
    let text = '';
    if (step === 'home') text = `${meta.hero[lang]} ${L(lang, UI.askSub)} ${L(lang, UI.speakHint)}`;
    else if (step === 'describe') text = `${L(lang, UI.describeTitle)}. ${L(lang, UI.describeSub)}`;
    else if (step === 'review') text = readbackText || L(lang, UI.reviewTitle);
    else if (step === 'done') text = `${L(lang, UI.successTitle)}. ${createdGrievance?.id ?? latestReceiptId ?? ''}`;
    else text = `${L(lang, UI.trackTitle)}. ${L(lang, UI.trackSub)}`;
    if (!speakText(text, lang)) setErrorMsg('Read-aloud is unavailable in this browser.');
  };

  /* --------------------------- submit --------------------------- */

  const handleConfirmSubmit = async () => {
    if (!draft || pending || submitting) return;
    setErrorMsg(null);
    const entry: Pending = {
      key: crypto.randomUUID(),
      payload: {
        citizen_confirmed: true,
        draft_receipt: draft.draft_receipt,
        answers,
        citizen_name: citizenName,
        citizen_contact: citizenPhone,
        original_text: draft.original_text,
        normalized_english_query: draft.normalized_english_query,
        ai_summary: draft.ai_summary,
        language: draft.language,
        category_id: draft.proposed_category_id,
        taluka: draft.taluka,
        locality: draft.locality,
        landmark: draft.landmark,
        urgency: draft.urgency,
        sentiment: draft.sentiment,
        confidence: draft.confidence,
        missing_fields: draft.missing_fields,
        intake_model_used: draft.model_used,
        used_deterministic_fallback: draft.model_used.includes('deterministic-local-fallback'),
        use_gemini_copilot: true,
        ...(evidencePhoto
          ? {
              evidence_photo_base64: evidencePhoto.base64,
              evidence_photo_mime: evidencePhoto.mimeType,
            }
          : {}),
      },
    };
    const optimistic = buildOptimisticSubmission(
      entry,
      draft,
      citizenName,
      citizenPhone,
      authUser
    );
    // 0ms optimistic feedback: insert into list and show receipt status immediately
    onGrievanceUpdated?.(optimistic);
    setCreatedGrievance(optimistic);
    setLatestReceiptId(optimistic.id);
    setExpandedId(optimistic.id);
    onSelectGrievance(optimistic.id);
    setStep('done');
    setSubmitting(true);

    try {
      await saveLocal(pendingKey, entry);
      setPending(entry);
      if (navigator.onLine) {
        await send(entry, optimistic);
      } else {
        onRemoveGrievance?.(optimistic.id);
        setCreatedGrievance(null);
        setLatestReceiptId(null);
        setSubmitting(false);
      }
    } catch (err) {
      onRemoveGrievance?.(optimistic.id);
      setCreatedGrievance(null);
      setLatestReceiptId(null);
      setErrorMsg(err instanceof Error ? err.message : 'Submission failed.');
      setSubmitting(false);
    }
  };

  /* --------------------------- tracking --------------------------- */

  const handleLookupTimeline = async (targetId: string, exact = false) => {
    const match = exact ? targetId : targetId.match(/GRV-\d{4}-\d+/i)?.[0]?.toUpperCase() || targetId.trim().toUpperCase();
    if (!match) return;
    setErrorMsg(null);
    try {
      const res = await lookup(match);
      if (!res) return;
      setTrackFilter('ALL');
      setExpandedId(match);
      setTrackQuery(match);
      onSelectGrievance(match);
      trackAbEvent('track', variant, match);
    } catch (err) {
      if (err instanceof ApiHttpError && [401, 403, 404].includes(err.status)) {
        clearLookup();
        setExpandedId(null);
        setErrorMsg(t({
          mr: 'हे तिकीट उपलब्ध नाही. क्रमांक तपासा किंवा तक्रार नोंदवलेल्या खात्याने लॉग इन करा.',
          hi: 'यह टिकट उपलब्ध नहीं है। नंबर जाँचें या शिकायत दर्ज करने वाले खाते से साइन इन करें।',
          en: 'This ticket is unavailable. Check the ID or sign in with the account that filed it.',
        }));
      } else setErrorMsg(err instanceof Error ? err.message : `Reference ${match} not found.`);
    }
  };

  // Public trace links open the owner's tracker through the same access-checked lookup.
  useEffect(() => {
    if (!linkedTicket) return;
    void handleLookupTimeline(linkedTicket, true);
    return clearLookup;
    // Read the entry URL once; feed updates must not overwrite the user's selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedTicket]);

  const announceRepairDecision = (updated: Grievance) => {
    updateDetail(updated);
    if (trackFilter === 'PENDING' || trackFilter === 'RESOLVED') setTrackFilter('ALL');
    const message = updated.status === 'RESOLVED'
      ? {
          mr: 'धन्यवाद. तुमची पुष्टी नोंदवली आहे.',
          hi: 'धन्यवाद। आपकी पुष्टि दर्ज हो गई है।',
          en: 'Thank you. Your confirmation is recorded.',
        }
      : {
          mr: 'तक्रार पुन्हा उघडली आहे. अधिकारी पुन्हा तपासणी करतील.',
          hi: 'शिकायत फिर से खोल दी गई है। अधिकारी फिर जांच करेंगे।',
          en: 'Complaint reopened. An officer will review it again.',
        };
    setAnnounce(`${updated.id} · ${L(lang, message)}`);
  };

  /* --------------------------- navigation --------------------------- */

  const goHome = () => {
    setStep('home');
    setVoiceRecorderOpen(false);
    setErrorMsg(null);
    announceStep('');
  };

  const goBack = () => {
    if (step === 'describe') goHome();
    else if (step === 'review') setStep('describe');
    else if (step === 'done') goHome();
    else if (step === 'track') goHome();
  };

  const pickLanguage = (next: LanguageCode) => {
    setLang(next);
    trackAbEvent('lang', variant, next);
    announceStep(LANG_LABEL[next].native);
  };

  const pickIssue = (issue: IssueDef) => {
    trackAbEvent('issue_pick', variant, issue.kind);
    setIssueHint(issue.kind);
    setErrorMsg(null);
    const sample = L(lang, issue.sample);
    if (sample) {
      setComplaintText(sample);
      setDraft(null);
      setTranscriptNeedsCheck(false);
      setStep('describe');
      setAnnounce(`${L(lang, issue.title)} — ${sample}`);
      window.setTimeout(() => {
        textareaRef.current?.focus();
        document.getElementById('nf-describe')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 90);
    } else {
      setStep('describe');
      window.setTimeout(() => startVoice(), 60);
    }
  };

  const startTyping = () => {
    trackAbEvent('type_start', variant, lang);
    setStep('describe');
    window.setTimeout(() => {
      textareaRef.current?.focus();
      document.getElementById('nf-describe')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const resetForAnother = () => {
    setStep('home');
    setDraft(null);
    setComplaintText('');
    setEvidencePhoto(null);
    setAnswers({});
    setIssueHint(null);
    setLatestReceiptId(null);
    setCreatedGrievance(null);
    setOpenReceiptId(null);
    setTranscriptNeedsCheck(false);
    setFollowUpTurns(0);
    setErrorMsg(null);
  };

  /* --------------------------- derived --------------------------- */

  const receiptGrievance = useMemo(
    () => createdGrievance ?? (latestReceiptId ? grievances.find((g) => g.id === latestReceiptId) ?? null : null),
    [createdGrievance, grievances, latestReceiptId]
  );

  const availableTalukas = useMemo(
    () => Array.from(new Set(grievances.map((g) => g.taluka))).filter((x) => x && x !== 'Unspecified'),
    [grievances]
  );

  const statusCounts = useMemo(
    () => ({
      ALL: grievances.length,
      PENDING: grievances.filter(isPendingG).length,
      RESOLVED: grievances.filter((g) => g.status === 'RESOLVED').length,
      ESCALATED: grievances.filter(isEscalatedG).length,
    }),
    [grievances]
  );

  const filteredGrievances = useMemo(() => {
    return grievances.filter((g) => {
      if (trackFilter === 'PENDING' && !isPendingG(g)) return false;
      if (trackFilter === 'RESOLVED' && g.status !== 'RESOLVED') return false;
      if (trackFilter === 'ESCALATED' && !isEscalatedG(g)) return false;
      return true;
    });
  }, [grievances, trackFilter]);

  const stepIndex = step === 'home' ? 0 : step === 'describe' ? 1 : step === 'review' ? 2 : step === 'done' ? 3 : -1;

  /* --------------------------- shared UI pieces --------------------------- */

  const micButton = (extraClass = '') => (
    <button
      type="button"
      className={`nf-mic-btn ${extraClass}`}
      onClick={startVoice}
      aria-label={L(lang, UI.speakBig)}
    >
      <span className="nf-mic-icon">
        <Mic className="w-7 h-7" strokeWidth={2.4} aria-hidden="true" />
      </span>
      <span>{L(lang, meta.cta)}</span>
      <span className="nf-mic-halo" aria-hidden="true" />
    </button>
  );

  const quickLinks = (
    <div className="nf-quick-links">
      <button type="button" className="nf-btn nf-btn--secondary" onClick={startTyping}>
        <Pencil className="w-4 h-4" aria-hidden="true" /> {L(lang, UI.typeInstead)}
      </button>
      <button
        type="button"
        className="nf-btn nf-btn--secondary"
        onClick={() => {
          setStep('track');
          trackAbEvent('track', variant, 'open');
        }}
      >
        <Search className="w-4 h-4" aria-hidden="true" /> {L(lang, UI.trackMine)}
      </button>
    </div>
  );

  const stamps = (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs nf-muted">
      <span>{L(lang, UI.stamp1)}</span>
      <span aria-hidden="true">·</span>
      <span>{L(lang, UI.stamp2)}</span>
      <span aria-hidden="true">·</span>
      <span>{L(lang, UI.stamp3)}</span>
    </div>
  );

  const langPills = (dark = false) => (
    <div
      className="nf-lang-row"
      role="group"
      aria-label="Choose language"
      style={
        dark
          ? { background: 'rgba(255,255,255,0.14)', borderColor: 'rgba(255,255,255,0.25)' }
          : undefined
      }
    >
      {(['mr', 'hi', 'en'] as LanguageCode[]).map((code) => (
        <button
          key={code}
          type="button"
          className="nf-lang-btn"
          aria-pressed={lang === code}
          onClick={() => pickLanguage(code)}
          style={
            dark
              ? lang === code
                ? { background: '#ffffff', color: '#075e54' }
                : { color: '#f2fff8' }
              : undefined
          }
        >
          {LANG_LABEL[code].native}
        </button>
      ))}
    </div>
  );

  const issueGrid = (compact = false) => (
    <div className="nf-issue-grid">
      {ISSUES.map((issue) => (
        <button
          key={issue.kind}
          type="button"
          className="nf-issue-tile nf-reveal"
          onClick={() => pickIssue(issue)}
          aria-label={`${L(lang, issue.title)} — ${L(lang, issue.hint)}`}
        >
          <IssueArt kind={issue.kind} variant={variant} />
          <span>{L(lang, issue.title)}</span>
          {!compact && <small>{L(lang, issue.hint)}</small>}
        </button>
      ))}
    </div>
  );

  /* --------------------------- step: home --------------------------- */

  const renderHome = () => {
    const heroTitle = meta.hero[lang];

    if (isChat) {
      return (
        <div className="nf-bubble nf-bubble--guide">
          <GuideAvatar variant={variant} size={34} />
          <div>
            <div>{L(lang, UI.chatHello)}</div>
            <span className="nf-bubble-time">{L(lang, UI.guideName)} · {L(lang, UI.online)}</span>
          </div>
        </div>
      );
    }

    if (variant === 'b') {
      return (
        <div className="nf-arch">
          <div className="text-center max-w-2xl mx-auto">
            <span className="nf-kicker">Rangoli Utsav · नांदेड</span>
            <h1 className="nf-home-title">{heroTitle}</h1>
            <p className="nf-lede mx-auto">{L(lang, UI.askSub)}</p>
            <div className="nf-mic-wrap justify-center mt-4">{micButton()}</div>
            <p className="text-sm nf-muted mt-2">{L(lang, UI.speakHint)}</p>
            <div className="nf-quick-links justify-center">{quickLinks}</div>
          </div>
          <div className="max-w-2xl mx-auto mt-4">
            <HeroScene variant="b" />
          </div>
          <div className="nf-stamps justify-center">{stamps}</div>
        </div>
      );
    }

    if (variant === 'd') {
      return (
        <>
          <div className="nf-poster-top">
            <div className="nf-poster-band" aria-hidden="true">
              <div className="nf-ticker-track">
                <span>बोलो · आम्ही सोडवू · कोई फॉर्म नहीं · न्याय आपल्या बोटांवर · बोलो · आम्ही सोडवू · कोई फॉर्म नहीं ·</span>
                <span>बोलो · आम्ही सोडवू · कोई फॉर्म नहीं · न्याय आपल्या बोटांवर · बोलो · आम्ही सोडवू · कोई फॉर्म नहीं ·</span>
              </div>
            </div>
            <div className="nf-poster-split">
              <div className="p-5 sm:p-7">
                <span className="nf-kicker">Nagar Poster · 01 / Nanded</span>
                <h1 className="nf-home-title">{heroTitle}</h1>
                <p className="nf-lede">{L(lang, UI.askSub)}</p>
                <div className="mt-4">{micButton()}</div>
                <p className="text-sm nf-muted mt-2">{L(lang, UI.speakHint)}</p>
                {quickLinks}
                {stamps}
              </div>
              <div className="relative" style={{ borderLeft: '3px solid #101010' }}>
                <HeroScene variant="d" />
              </div>
            </div>
            <div className="nf-poster-strip">
              <div className="nf-poster-step">
                <b>1</b>
                {L(lang, UI.steps1)}
              </div>
              <div className="nf-poster-step">
                <b>2</b>
                {L(lang, UI.steps2)}
              </div>
              <div className="nf-poster-step">
                <b>3</b>
                {L(lang, UI.steps3)}
              </div>
            </div>
          </div>
        </>
      );
    }

    if (variant === 'e') {
      return (
        <div className="nf-card p-5 sm:p-8 text-center">
          <span className="nf-kicker">Ratri Deep · रात्री दीप</span>
          <h1 className="nf-home-title">{heroTitle}</h1>
          <p className="nf-lede mx-auto">{L(lang, UI.askSub)}</p>
          <div className="nf-halo max-w-xl mx-auto my-3">
            <HeroScene variant="e" />
          </div>
          <div className="nf-mic-wrap justify-center">{micButton()}</div>
          <p className="text-sm nf-muted mt-2">{L(lang, UI.speakHint)}</p>
          <div className="nf-quick-links justify-center">{quickLinks}</div>
          <div className="nf-stamps justify-center">{stamps}</div>
        </div>
      );
    }

    // Variant A (default) & any unknown fallback — clean editorial layout
    return (
      <div className="nf-paper-frame p-6 sm:p-8">
        <div className="nf-hero-grid">
          <div>
            <span className="nf-kicker">नांदेड जिल्हा · NyayaFlow · संवाद सेवा</span>
            <h1 className="nf-home-title">{heroTitle}</h1>
            <p className="nf-lede">{L(lang, UI.askSub)}</p>
            <div className="mt-5">{micButton()}</div>
            <p className="text-xs nf-muted mt-2.5">{L(lang, UI.speakHint)}</p>
            {quickLinks}
            {stamps}
          </div>
          <div className="relative">
            <HeroScene variant="a" />
          </div>
        </div>
      </div>
    );
  };

  const awaitConfirmList = useMemo(
    () => grievances.filter((g) => canConfirm(g) && canManageTicket(g, authUser)),
    [grievances, authUser]
  );

  const recentlyClosedList = useMemo(
    () => grievances.filter((g) => g.status === 'RESOLVED' && canManageTicket(g, authUser)),
    [grievances, authUser]
  );

  const jumpToRepair = (g: Grievance) => {
    if (timelineView?.grievance_id !== g.id) clearLookup();
    setExpandedId(g.id);
    onSelectGrievance(g.id);
    setTrackFilter('ALL');
    setStep('track');
    trackAbEvent('track', variant, canConfirm(g) ? 'confirm_jump' : 'reopen_jump');
    window.requestAnimationFrame(() => focusRepairDecision(g.id));
  };

  const homeExtras = () => {
    const confirmBanner = awaitConfirmList.length > 0 ? (
      <div
        className="nf-card p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3"
        style={{ background: '#F0FDFA', borderColor: '#99F6E4' }}
      >
        <div className="min-w-0">
          <div className="text-xs font-bold uppercase tracking-wider" style={{ color: '#0F766E' }}>
            {t({
              mr: `${awaitConfirmList.length} दुरुस्ती पूर्ण — पुष्टी बाकी`,
              hi: `${awaitConfirmList.length} मरम्मत पूरी — पुष्टि बाकी`,
              en: `${awaitConfirmList.length} repair completed — review & respond`,
            })}
          </div>
          <div className="text-xs mt-0.5" style={{ color: '#115E59' }}>
            {awaitConfirmList[0].id} · {awaitConfirmList[0].department_name}
          </div>
        </div>
        <button
          type="button"
          className="nf-btn nf-btn--primary"
          style={{ minHeight: 44, fontSize: '0.84rem' }}
          onClick={() => jumpToRepair(awaitConfirmList[0])}
        >
          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
          {t({ mr: 'तपासा आणि बंद करा', hi: 'जाँचें और बंद करें', en: 'Review & close' })}
        </button>
      </div>
    ) : recentlyClosedList.length > 0 ? (
      <div
        role="region"
        aria-label={t({ mr: 'बंद केलेल्या तक्रारी', hi: 'बंद की गई शिकायतें', en: 'Closed complaints — reopen option' })}
        className="nf-card p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3"
        style={{ background: '#F4F8F5', borderColor: '#BFE3CD' }}
      >
        <div className="min-w-0">
          <div className="text-xs font-bold" style={{ color: '#14532D' }}>
            {t({
              mr: `${recentlyClosedList.length} तक्रार बंद — समस्या बाकी असल्यास पुन्हा उघडा`,
              hi: `${recentlyClosedList.length} शिकायत बंद — समस्या बाकी हो तो फिर से खोलें`,
              en: `${recentlyClosedList.length} closed ticket${recentlyClosedList.length === 1 ? '' : 's'} — still have an issue?`,
            })}
          </div>
          <div className="text-xs mt-0.5" style={{ color: '#2C3D3A' }}>
            {recentlyClosedList[0].id} · {t({
              mr: 'नवीन तक्रार न करता हेच तिकीट पुढे न्या.',
              hi: 'नई शिकायत किए बिना यही टिकट आगे बढ़ाएँ।',
              en: 'Reopen to continue the same ticket without filing a new one.',
            })}
          </div>
        </div>
        <button
          type="button"
          className="nf-btn nf-btn--secondary"
          style={{ minHeight: 44, fontSize: '0.84rem' }}
          aria-label={t({
            mr: `तिकीट ${recentlyClosedList[0].id} पहा किंवा पुन्हा उघडा`,
            hi: `टिकट ${recentlyClosedList[0].id} देखें या फिर से खोलें`,
            en: `View or reopen ticket ${recentlyClosedList[0].id}`,
          })}
          onClick={() => jumpToRepair(recentlyClosedList[0])}
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          {t({ mr: 'पुन्हा उघडा', hi: 'फिर खोलें', en: 'View / Reopen' })}
        </button>
      </div>
    ) : null;

    if (isChat) {
      return (
        <>
          {confirmBanner}
          <div className="nf-bubble" style={{ maxWidth: '100%' }}>
            <div className="text-xs font-bold tracking-normal" style={{ color: '#0b7a55' }}>
              {L(lang, UI.chooseIssue)}
            </div>
            <p className="text-xs mb-2 mt-0.5" style={{ color: '#537065' }}>
              {L(lang, UI.chooseIssueHint)}
            </p>
            {issueGrid(true)}
          </div>
          <div
            className="nf-bubble"
            style={{ maxWidth: '100%', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
          >
            <button
              type="button"
              className="nf-btn nf-btn--secondary"
              style={{ minHeight: 44, fontSize: '0.85rem' }}
              onClick={() => {
                setStep('track');
                trackAbEvent('track', variant, 'open');
              }}
            >
              <Search className="w-4 h-4" aria-hidden="true" />
              {L(lang, UI.trackMine)}
            </button>
            <span className="text-xs" style={{ color: '#537065' }}>
              {L(lang, UI.secure)}
            </span>
          </div>
        </>
      );
    }
    return (
      <>
        {variant === 'b' && (
          <div className="nf-marquee-band" aria-hidden="true">
            <div className="nf-marquee-track">
              <span>{L(lang, MARQUEE_TEXT)}</span>
              <span>{L(lang, MARQUEE_TEXT)}</span>
            </div>
          </div>
        )}
        <div className="nf-journey-strip" role="list" aria-label="How your complaint travels">
          {JOURNEY_STEPS.map((step, i) => {
            const Icon = step.Icon;
            return (
              <React.Fragment key={step.label.en}>
                <div className="nf-journey-step nf-reveal" role="listitem" style={{ animationDelay: `${i * 80}ms` }}>
                  <span className="nf-journey-icon">
                    <Icon className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <span>{L(lang, step.label)}</span>
                </div>
                {i < JOURNEY_STEPS.length - 1 && <span className="nf-journey-link" aria-hidden="true" />}
              </React.Fragment>
            );
          })}
        </div>
        <div className="nf-section space-y-5">
          {confirmBanner}
          <div className="nf-section-head">
            <div>
              <h2 className="nf-section-title">{L(lang, UI.chooseIssue)}</h2>
            </div>
            <span className="text-sm nf-muted max-w-xs">{L(lang, UI.chooseIssueHint)}</span>
          </div>
          {issueGrid()}
        </div>
      </>
    );
  };

  /* --------------------------- step: describe --------------------------- */

  const renderDescribe = () => {
    const inner = (
      <>
        <div className="nf-vikram-strip mb-3">
          {variant !== 'e' ? (
            <OfficerVikramPose
              pose={recording ? 'listen' : evidencePhoto ? 'camera' : 'welcome'}
              size={isChat ? 64 : 84}
            />
          ) : (
            <GuideAvatar variant={variant} pose={recording ? 'listen' : evidencePhoto ? 'camera' : 'welcome'} size={isChat ? 40 : 56} />
          )}
          <div className="min-w-0">
            <span className="nf-kicker" style={{ marginBottom: 4 }}>
              {lang === 'mr' ? 'पायरी १ / ३' : lang === 'hi' ? 'चरण 1 / 3' : 'Step 1 of 3'}
            </span>
            <h2 className={isChat ? 'text-base font-bold' : 'nf-section-title'}>{L(lang, UI.describeTitle)}</h2>
            <p className={isChat ? 'text-sm' : 'nf-lede text-sm mt-1'}>{L(lang, UI.describeSub)}</p>
          </div>
        </div>

        {!isChat && (
          <div className="mt-4">{micButton()}</div>
        )}

        {isChat && complaintText && (
          <div className="nf-bubble nf-bubble--user mt-3" style={{ maxWidth: '100%' }}>
            {complaintText}
          </div>
        )}

        <div className={isChat ? 'mt-3' : 'mt-4'}>
          <label htmlFor="nf-complaint" className="block text-sm font-bold mb-1.5">
            {L(lang, UI.transcriptLabel)}
          </label>
          <textarea
            ref={textareaRef}
            id="nf-complaint"
            rows={isChat ? 3 : 4}
            value={complaintText}
            onChange={(e) => {
              setComplaintText(e.target.value);
              setTranscriptNeedsCheck(false);
            }}
            placeholder={t({
              mr: 'उदा. वजीराबाद, नांदेड येथे नळातून गढूळ पाणी येत आहे...',
              hi: 'जैसे: मुदखेड में नल से गंदा पानी आ रहा है...',
              en: 'e.g. Turbid water is coming from the tap in Vazirabad, Nanded...',
            })}
            className="nf-input"
            style={{ minHeight: 128, fontSize: '1.1rem' }}
          />
          {transcriptNeedsCheck && (
            <div className="nf-alert nf-alert--warn mt-2 text-sm" role="status">
              {L(lang, UI.clarifyNote)}
            </div>
          )}
        </div>

        {/* Photo evidence */}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            aria-label={t(UI.photoTitle)}
            onChange={(e) => {
              void handlePhoto(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="nf-btn nf-btn--secondary"
            disabled={compressingPhoto}
            onClick={() => photoInputRef.current?.click()}
          >
            <Camera className="w-5 h-5" aria-hidden="true" />
            {compressingPhoto
              ? '…'
              : evidencePhoto
                ? L(lang, UI.changePhoto)
                : L(lang, UI.photoTitle)}
          </button>
          <span className="text-xs nf-muted">{L(lang, UI.photoHint)}</span>
        </div>

        {evidencePhoto && (
          <div className="nf-recessed p-2.5 mt-2 flex items-center gap-3">
            <img
              src={evidencePhoto.dataUrl}
              alt={L(lang, UI.photoAlt)}
              className="w-16 h-16 rounded-lg object-cover border"
              style={{ borderColor: 'var(--nf-line)' }}
            />
            <div className="min-w-0 flex-1 text-xs">
              <div className="font-semibold truncate">{evidencePhoto.originalName}</div>
              <div className="nf-muted font-mono mt-0.5">
                {formatBytesCompact(evidencePhoto.originalBytes)} → {formatBytesCompact(evidencePhoto.compressedBytes)} (-
                {evidencePhoto.savingsPct}%) · EXIF stripped
              </div>
            </div>
            <button
              type="button"
              className="nf-btn nf-btn--ghost"
              style={{ minHeight: 40, padding: '0.4rem 0.7rem' }}
              onClick={() => setEvidencePhoto(null)}
              aria-label={`${L(lang, UI.remove)} ${L(lang, UI.photoAlt)}`}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Citizen contact details */}
        <div className="mt-3">
          <button
            type="button"
            className="nf-btn nf-btn--ghost"
            style={{ minHeight: 40, padding: '0.4rem 0.7rem', fontSize: '0.82rem' }}
            aria-expanded={showProfile}
            onClick={() => setShowProfile((v) => !v)}
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            {L(lang, UI.secure)} · {citizenName}
            {showProfile ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
          </button>
          {showProfile && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
              <label className="block text-xs font-semibold">
                Name
                <input
                  className="nf-input mt-1"
                  style={{ minHeight: 48 }}
                  value={citizenName}
                  onChange={(e) => setCitizenName(e.target.value)}
                />
              </label>
              <label className="block text-xs font-semibold">
                Phone number
                <input
                  className="nf-input mt-1"
                  style={{ minHeight: 48 }}
                  value={citizenPhone}
                  onChange={(e) => setCitizenPhone(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>

        {/* Draft actions */}
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <button
            type="button"
            className="nf-btn nf-btn--ghost"
            style={{ fontSize: '0.84rem' }}
            disabled={!complaintText.trim()}
            onClick={() => void saveDraft()}
          >
            {L(lang, UI.saveDraft)}
          </button>
          {savedDraft && (
            <>
              <button
                type="button"
                className="nf-btn nf-btn--ghost"
                style={{ fontSize: '0.84rem', textDecoration: 'underline' }}
                onClick={() => void resumeDraft()}
              >
                {L(lang, UI.resumeDraft)}
              </button>
              <button
                type="button"
                className="nf-btn nf-btn--ghost"
                style={{ fontSize: '0.84rem' }}
                onClick={() => {
                  void discardLocal(draftKey).then(() => setSavedDraft(false));
                }}
              >
                {L(lang, UI.deleteDraft)}
              </button>
            </>
          )}
        </div>

        {/* Primary next action */}
        <div className="flex flex-col sm:flex-row gap-2.5 mt-4">
          <button
            type="button"
            className="nf-btn nf-btn--primary nf-btn--xl flex-1"
            disabled={analyzing || !complaintText.trim()}
            onClick={() => void handleAnalyzeDraft()}
          >
            {analyzing ? (
              <>
                <RotateCcw className="w-5 h-5 animate-spin" aria-hidden="true" />
                {L(lang, UI.analyzing)}
              </>
            ) : (
              <>
                <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                {L(lang, UI.checkBtn)}
              </>
            )}
          </button>
          <button type="button" className="nf-btn nf-btn--secondary" onClick={goHome}>
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            {L(lang, UI.back)}
          </button>
        </div>
      </>
    );

    if (isChat) {
      return (
        <>
          <div className="nf-bubble nf-bubble--guide">
            <GuideAvatar variant={variant} size={34} />
            <div>
              {L(lang, UI.describeSub)}
            </div>
          </div>
          <div className="nf-card p-3.5">{inner}</div>
        </>
      );
    }
    return (
      <div id="nf-describe" className="nf-card p-4 sm:p-6">
        {inner}
      </div>
    );
  };

  /* --------------------------- step: review --------------------------- */

  const renderReview = () => {
    if (!draft) return null;
    const categoryTitle = draft.proposed_category_name || draft.proposed_category_id || '—';
    const deptTitle = draft.proposed_department_name || draft.proposed_category_id || '—';
    const placeMissing =
      !draft.taluka || draft.taluka === 'Unspecified' || !draft.locality || draft.locality === 'Unspecified';
    const confident = draft.confidence >= 0.72;

    const inner = (
      <>
        <div className="nf-vikram-strip mb-3">
          {variant !== 'e' ? (
            <OfficerVikramPose pose={placeMissing ? 'alert' : 'receipt'} size={isChat ? 64 : 84} />
          ) : (
            <GuideAvatar variant={variant} pose={placeMissing ? 'alert' : 'receipt'} size={isChat ? 40 : 56} />
          )}
          <div className="min-w-0">
            <span className="nf-kicker" style={{ marginBottom: 4 }}>
              {lang === 'mr' ? 'पायरी २ / ३' : lang === 'hi' ? 'चरण 2 / 3' : 'Step 2 of 3'}
            </span>
            <h2 className={isChat ? 'text-base font-bold' : 'nf-section-title'}>{L(lang, UI.reviewTitle)}</h2>
            <p className={isChat ? 'text-sm' : 'nf-lede text-sm mt-1'}>{L(lang, UI.reviewSub)}</p>
          </div>
        </div>

        {/* Read aloud */}
        <div className="flex flex-wrap items-center gap-3 mt-4">
          <button
            type="button"
            className="nf-btn nf-btn--secondary"
            disabled={playingTts}
            onClick={() => void handlePlayReadback()}
          >
            <Volume2 className="w-5 h-5" aria-hidden="true" />
            {playingTts ? L(lang, UI.listening) : L(lang, UI.listen)}
          </button>
          <span className={`nf-badge ${confident ? 'nf-badge--ok' : 'nf-badge--warn'}`}>
            {confident ? L(lang, UI.understood) : L(lang, UI.partially)}
          </span>
        </div>

        <div className="nf-recessed p-3.5 mt-3">
          <div className="nf-kicker mb-1">{L(lang, UI.readbackLabel)}</div>
          <p className="text-lg leading-relaxed" lang={lang}>
            {readbackText}
          </p>
        </div>

        {/* Recognition tiles */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-3">
          <div className="nf-recessed p-3">
            <div className="flex items-center gap-2 text-xs nf-muted font-semibold">
              <span>{L(lang, UI.issueLabel)}</span>
            </div>
            <div className="font-bold mt-1">{categoryTitle}</div>
            <div className="text-xs nf-muted">{draft.proposed_subcategory || '—'}</div>
          </div>
          <div className="nf-recessed p-3">
            <div className="flex items-center gap-2 text-xs nf-muted font-semibold">
              <span>{L(lang, UI.deptLabel)}</span>
            </div>
            <div className="font-bold mt-1">{deptTitle}</div>
          </div>
          <div className="nf-recessed p-3">
            <div className="flex items-center gap-2 text-xs nf-muted font-semibold">
              <span>{L(lang, UI.placeLabel)}</span>
            </div>
            <div className="font-bold mt-1">
              {placeMissing ? '—' : `${draft.taluka} / ${draft.locality}`}
            </div>
          </div>
        </div>

        {evidencePhoto && (
          <div className="nf-recessed p-2.5 mt-3 flex items-center gap-3">
            <img
              src={evidencePhoto.dataUrl}
              alt={L(lang, UI.photoAlt)}
              className="w-14 h-14 rounded-lg object-cover border"
              style={{ borderColor: 'var(--nf-line)' }}
            />
            <span className="text-sm font-semibold">{L(lang, UI.photoDone)}</span>
          </div>
        )}

        {/* Location clarification */}
        {placeMissing && (
          <div className="nf-alert nf-alert--warn mt-3 space-y-2" role="region" aria-label={L(lang, UI.missingTitle)}>
            <div className="font-bold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" aria-hidden="true" />
              {L(lang, UI.missingTitle)}
            </div>
            <p className="text-sm">{L(lang, UI.missingSub)}</p>
            <div className="flex flex-wrap gap-1.5">
              {(availableTalukas.length >= 4 ? availableTalukas : TALUKA_SUGGESTIONS)
                .slice(0, 10)
                .map((taluka) => (
                  <button
                    key={taluka}
                    type="button"
                    className="nf-chip"
                    disabled={analyzing}
                    onClick={() => void addDetail(taluka)}
                  >
                    {taluka}
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                className="nf-input"
                style={{ minHeight: 48 }}
                value={followUpText}
                onChange={(e) => setFollowUpText(e.target.value)}
                placeholder={t(UI.detailPlaceholder)}
                aria-label={L(lang, UI.missingTitle)}
              />
              <button
                type="button"
                className="nf-btn nf-btn--primary"
                disabled={!followUpText.trim() || analyzing}
                onClick={() => void addDetail(followUpText)}
              >
                {L(lang, UI.addDetail)}
              </button>
            </div>
          </div>
        )}

        {/* Missing fields (non-location) */}
        {!placeMissing && draft.missing_fields.length > 0 && followUpTurns < 3 && (
          <div className="nf-alert nf-alert--warn mt-3 space-y-2">
            <div className="text-sm font-semibold">
              {draft.missing_fields.join(', ')}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                className="nf-input"
                style={{ minHeight: 48 }}
                value={followUpText}
                onChange={(e) => setFollowUpText(e.target.value)}
                placeholder={t(UI.detailPlaceholder)}
                aria-label="Add missing details"
              />
              <button
                type="button"
                className="nf-btn nf-btn--primary"
                disabled={!followUpText.trim() || analyzing}
                onClick={() => void addDetail(followUpText)}
              >
                {L(lang, UI.addDetail)}
              </button>
            </div>
          </div>
        )}

        {/* Policy follow-up questions */}
        {draft.proposed_category_id && (
          <details className="mt-3">
            <summary
              className="cursor-pointer text-sm font-semibold py-2"
              style={{ color: 'var(--nf-body)' }}
            >
              {L(lang, UI.moreQuestions)}
            </summary>
            <div className="nf-recessed p-3 mt-1 text-sm">
              <Questions
                id={draft.proposed_category_id}
                taluka={draft.taluka}
                answers={answers}
                change={setAnswers}
              />
            </div>
          </details>
        )}

        <p className="text-xs nf-muted mt-3">{L(lang, UI.safetyNote)}</p>

        <div className="flex flex-col sm:flex-row gap-2.5 mt-4">
          <button
            type="button"
            className="nf-btn nf-btn--success nf-btn--xl flex-1"
            disabled={submitting || !!pending}
            onClick={() => void handleConfirmSubmit()}
          >
            {submitting ? (
              <>
                <RotateCcw className="w-5 h-5 animate-spin" aria-hidden="true" />
                {L(lang, UI.sending)}
              </>
            ) : (
              <>
                <Check className="w-5 h-5" aria-hidden="true" />
                {L(lang, UI.confirmSend)}
              </>
            )}
          </button>
          <button
            type="button"
            className="nf-btn nf-btn--secondary"
            onClick={() => setStep('describe')}
            disabled={submitting}
          >
            {L(lang, UI.editText)}
          </button>
        </div>
      </>
    );

    if (isChat) {
      return (
        <>
          <div className="nf-bubble nf-bubble--guide">
            <GuideAvatar variant={variant} size={34} />
            <div>{L(lang, UI.chatReview)}</div>
          </div>
          <div className="nf-card p-3.5">{inner}</div>
        </>
      );
    }
    return <div className="nf-card p-4 sm:p-6">{inner}</div>;
  };

  /* --------------------------- step: done --------------------------- */

  const renderDone = () => {
    const g = receiptGrievance;
    const isOptimistic = Boolean(g && isSubmittingStatus(g.status));
    const inner = (
      <div className="text-center">
        <SuccessArt variant={variant} className="w-64 sm:w-80 mx-auto" />
        <h2 className="nf-home-title text-3xl sm:text-4xl">
          {isOptimistic ? L(lang, UI.sending) : L(lang, UI.successTitle)}
        </h2>
        <p className="nf-lede mx-auto text-sm">
          {isOptimistic
            ? t({
                mr: 'तुमची तक्रार सुरक्षितपणे नोंदवली जात आहे…',
                hi: 'आपकी शिकायत सुरक्षित रूप से दर्ज की जा रही है…',
                en: 'Submitting your complaint and generating official tracking ID…',
              })
            : L(lang, UI.successSub)}
        </p>
        {g && isOptimistic && (
          <div className="nf-alert nf-alert--warn mt-4 text-left space-y-1.5" role="status">
            <div className="flex items-center justify-between gap-2 font-mono text-xs">
              <span className="font-bold">{g.id}</span>
              <span>{L(lang, UI.sending)}</span>
            </div>
            <p className="text-sm">{g.ai_summary}</p>
            <p className="text-xs nf-muted">
              {g.taluka} · {g.department_name}
            </p>
          </div>
        )}
        {g && !isOptimistic && (
          <>
            <div
              className="nf-recessed inline-block mt-4 px-5 py-3"
              style={{ borderStyle: 'dashed' }}
            >
              <div className="nf-kicker">{L(lang, UI.trackTitle)}</div>
              <div className="font-mono font-bold text-2xl tracking-wider mt-1">{g.id}</div>
            </div>
            <div className="flex flex-wrap justify-center gap-2 mt-4">
              <button
                type="button"
                className="nf-btn nf-btn--secondary"
                onClick={() => {
                  trackAbEvent('listen', variant, 'receipt');
                  if (!speakText(`${L(lang, UI.successTitle)}. ${g.id}`, lang)) {
                    setErrorMsg('Read-aloud is unavailable in this browser.');
                  }
                }}
              >
                <Volume2 className="w-5 h-5" aria-hidden="true" />
                {L(lang, UI.successListen)}
              </button>
              <button
                type="button"
                className="nf-btn nf-btn--primary"
                onClick={() => {
                  setExpandedId(g.id);
                  clearLookup();
                  setTrackFilter('ALL');
                  onSelectGrievance(g.id);
                  setStep('track');
                  trackAbEvent('track', variant, g.id);
                }}
              >
                <Search className="w-4 h-4" aria-hidden="true" />
                {L(lang, UI.successTrack)}
              </button>
              <button type="button" className="nf-btn nf-btn--secondary" onClick={resetForAnother}>
                {L(lang, UI.fileAnother)}
              </button>
            </div>
            <div className="mt-4 text-left">
              <CitizenReceiptCard grievance={g} viewTraceLabel={L(lang, UI.publicTrace)} />
            </div>
          </>
        )}
        {!g && (
          <div className="nf-alert nf-alert--warn mt-4 text-left flex flex-wrap items-center justify-between gap-3">
            <div>
              <strong className="block">{L(lang, UI.offlineSaved)}</strong>
              <span className="text-sm">{L(lang, UI.offlineSub)}</span>
            </div>
            {pending && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  className="nf-btn nf-btn--primary"
                  style={{ minHeight: 40, fontSize: '0.84rem' }}
                  disabled={submitting}
                  onClick={() => void send(pending)}
                >
                  {submitting ? L(lang, UI.sending) : L(lang, UI.retryNow)}
                </button>
                <button
                  type="button"
                  className="nf-btn nf-btn--ghost"
                  style={{ minHeight: 40, fontSize: '0.84rem' }}
                  onClick={() => {
                    if (window.confirm('Remove this unsent complaint from this device?')) {
                      void discardLocal(pendingKey).then(() => setPending(undefined));
                    }
                  }}
                >
                  {L(lang, UI.remove)}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );

    if (isChat) {
      return (
        <>
          <div className="nf-bubble nf-bubble--guide">
            <GuideAvatar variant={variant} size={34} />
            <div>{L(lang, UI.chatDone)}</div>
          </div>
          <div className="nf-card p-3.5">{inner}</div>
        </>
      );
    }
    return <div className="nf-card p-4 sm:p-6">{inner}</div>;
  };

  /* --------------------------- step: track --------------------------- */

  const renderTimelineBlock = (g: Grievance) => {
    if (!timelineView || timelineView.grievance_id !== g.id) return null;
    return (
      <div className="nf-recessed p-3 mt-2 space-y-1.5 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono font-bold">{timelineView.grievance_id} · {timelineView.status}</span>
          <button
            type="button"
            className="text-xs font-semibold underline"
            onClick={clearLookup}
          >
            {L(lang, UI.close)}
          </button>
        </div>
        <div className="text-xs nf-muted">{timelineView.department_name}</div>
        <div className="divide-y" style={{ borderColor: 'var(--nf-line)' }}>
          {timelineView.timeline.map((item) => (
            <div key={item.log_id} className="py-1.5">
              <div className="flex justify-between font-mono text-[11px] nf-muted">
                <span>{item.operation}</span>
                <span>{item.rule_id}</span>
              </div>
              <p className="text-xs mt-0.5">{item.reasoning_summary}</p>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderTrack = () => {
    const shown = trackedRows(filteredGrievances);
    return (
      <div className="space-y-4">
        <div className="nf-card p-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <TrackArt variant={variant} className="w-full sm:w-80 h-auto shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="nf-kicker">03 · Track</span>
                {authUser && (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#DDF1E5] text-[#1C7A4C] border border-[#BFE3CD]">
                    My Complaints · {authUser.full_name}
                  </span>
                )}
              </div>
              <h2 className="nf-section-title">{L(lang, UI.trackTitle)}</h2>
              <p className="nf-lede text-sm mt-1">{L(lang, UI.trackSub)}</p>
            </div>
          </div>

          <form
            className="flex items-center gap-2 mt-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleLookupTimeline(trackQuery);
            }}
          >
            <input
              type="text"
              className="nf-input font-mono"
              value={trackQuery}
              onChange={(e) => setTrackQuery(e.target.value)}
              placeholder={t(UI.searchId)}
              aria-label={L(lang, UI.searchId)}
              style={{ minHeight: 52 }}
            />
            <button type="submit" className="nf-btn nf-btn--primary">
              <Search className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">{L(lang, UI.searchBtn)}</span>
            </button>
          </form>

          <div className="flex flex-wrap gap-2 mt-3" role="group" aria-label="Filter complaints">
            {(
              [
                { id: 'ALL', label: UI.all },
                { id: 'PENDING', label: UI.pending },
                { id: 'RESOLVED', label: UI.resolved },
                { id: 'ESCALATED', label: UI.escalated },
              ] as { id: TrackFilter; label: LocalText }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="nf-chip"
                aria-pressed={trackFilter === opt.id}
                onClick={() => { clearLookup(); setTrackFilter(opt.id); }}
              >
                {L(lang, opt.label)}
                <span className="font-mono text-xs opacity-75">({statusCounts[opt.id]})</span>
              </button>
            ))}
          </div>
        </div>

        {errorMsg && <p role="alert" className="nf-alert nf-alert--error">{errorMsg}</p>}
        {timelineView && !shown.some((g) => g.id === timelineView.grievance_id) && (
          <div className="nf-card p-4 space-y-2 nf-reveal">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-bold">
                {timelineView.grievance_id} · {timelineView.status}
              </span>
              <button
                type="button"
                className="nf-btn nf-btn--ghost"
                style={{ minHeight: 36, padding: '0.25rem 0.6rem', fontSize: '0.8rem' }}
                onClick={clearLookup}
              >
                {L(lang, UI.close)}
              </button>
            </div>
            <div className="text-xs nf-muted">{timelineView.department_name}</div>
            <div className="divide-y" style={{ borderColor: 'var(--nf-line)' }}>
              {timelineView.timeline.map((item) => (
                <div key={item.log_id} className="py-1.5">
                  <div className="flex justify-between font-mono text-[11px] nf-muted">
                    <span>{item.operation}</span>
                    <span>{item.rule_id}</span>
                  </div>
                  <p className="text-xs mt-0.5">{item.reasoning_summary}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {shown.length === 0 ? (
          <div className="nf-card p-6 text-center">
            <EmptyArt variant={variant} className="w-56 mx-auto" />
            <h3 className="nf-section-title mt-2">{L(lang, UI.noComplaints)}</h3>
            <p className="nf-lede text-sm mx-auto mt-1">{L(lang, UI.noComplaintsSub)}</p>
            <button type="button" className="nf-btn nf-btn--primary nf-btn--xl mt-3" onClick={goHome}>
              <Mic className="w-5 h-5" aria-hidden="true" />
              {L(lang, UI.speakBig)}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {shown.map((g) => {
              const isOpen = expandedId === g.id;
              const owner = canManageTicket(g, authUser);
              const statusText = L(
                lang,
                STATUS_COPY[g.status] ??
                  (isSubmittingStatus(g.status)
                    ? { mr: 'पाठवत आहे…', hi: 'भेजा जा रहा है…', en: 'Submitting…' }
                    : { mr: g.status, hi: g.status, en: g.status })
              );
              const danger = g.is_danger_case || (g.sensitive && g.priority_band === 'P1');
              return (
                <div key={g.id} className="nf-card overflow-hidden">
                  <div className="flex items-center gap-2 pr-2 sm:pr-3">
                    <button
                      type="button"
                      className="nf-track-card flex-1 min-w-0"
                      style={{ boxShadow: 'none', border: 'none', background: 'transparent' }}
                      aria-expanded={isOpen}
                      onClick={() => {
                        const next = isOpen ? null : g.id;
                        if (next && next !== timelineView?.grievance_id) clearLookup();
                        setExpandedId(next);
                        if (next) {
                          onSelectGrievance(g.id);
                          trackAbEvent('track', variant, 'open');
                        }
                      }}
                    >
                      <div className="flex items-center gap-3">
                        <StatusIcon g={g} />
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-base leading-snug truncate">
                            {g.category_name || g.category_id || 'Complaint'}
                          </div>
                          <div className="text-xs nf-muted mt-0.5">
                            <span className="font-mono font-semibold">{g.id}</span> · {g.taluka}
                            {g.locality && g.locality !== 'Unspecified' ? ` · ${g.locality}` : ''}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                            <span
                              className={`font-semibold ${
                                g.status === 'RESOLVED'
                                  ? 'text-[#1C7A4C]'
                                  : isEscalatedG(g)
                                    ? 'text-[#b91c1c]'
                                    : 'text-[#b45309]'
                              }`}
                            >
                              <span
                                className="nf-status-dot"
                                style={{
                                  background:
                                    g.status === 'RESOLVED' ? '#1C7A4C' : isEscalatedG(g) ? '#b91c1c' : '#1E1E1C',
                                }}
                              />
                              {statusText}
                            </span>
                            <span className="nf-muted" aria-hidden="true">·</span>
                            <span className="nf-muted">{g.department_name}</span>
                          </div>
                        </div>
                        {isOpen ? (
                          <ChevronUp className="w-5 h-5 nf-muted shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-5 h-5 nf-muted shrink-0" aria-hidden="true" />
                        )}
                      </div>
                    </button>
                    {owner && canRespond(g) && !isOpen && (
                      <button
                        type="button"
                        className="nf-btn nf-btn--secondary shrink-0"
                        style={{ minHeight: 44, paddingInline: 12, fontSize: '0.8rem' }}
                        aria-label={canConfirm(g) ? t({
                          mr: `तिकीट ${g.id} तपासा आणि बंद करा`,
                          hi: `टिकट ${g.id} जाँचें और बंद करें`,
                          en: `Review and close ticket ${g.id}`,
                        }) : t({
                          mr: `तिकीट ${g.id} पुन्हा उघडा`,
                          hi: `टिकट ${g.id} फिर से खोलें`,
                          en: `Reopen ticket ${g.id}`,
                        })}
                        onClick={() => jumpToRepair(g)}
                      >
                        {canConfirm(g) ? (
                          <><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />{t({ mr: 'तपासा आणि बंद करा', hi: 'जाँचें और बंद करें', en: 'Review & close' })}</>
                        ) : (
                          <><RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />{t({ mr: 'पुन्हा उघडा', hi: 'फिर खोलें', en: 'Reopen' })}</>
                        )}
                      </button>
                    )}
                  </div>

                  {isOpen && (
                    <div className="px-4 pb-4 space-y-3 nf-reveal">
                      <GrievanceJourneyTimeline grievance={g} compact />

                      {g.citizen_name_masked && g.citizen_name_masked !== 'Withheld' && (
                        <div className="text-xs text-[#2C3D3A] bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            Reporter: <strong className="font-semibold text-[#1E1E1C]">{g.citizen_name_masked}</strong>
                            {g.citizen_contact_masked && g.citizen_contact_masked !== 'Withheld'
                              ? ` · ${g.citizen_contact_masked}`
                              : ''}
                          </span>
                          <span className="text-[11px] text-[#55544F]">
                            Visible only to you, Officers &amp; Dev (anonymized on public trace)
                          </span>
                        </div>
                      )}

                      <p className="text-sm leading-relaxed" lang={g.language}>
                        {g.original_text}
                      </p>

                      {owner ? <CitizenRepairDraft
                        g={g}
                        lang={lang}
                        onRefreshAll={() => refreshTracked(onRefreshAll)}
                        onGrievanceUpdated={onGrievanceUpdated}
                        timelineView={timelineView}
                        setTimelineView={setTimelineView}
                        onRecorded={announceRepairDecision}
                      /> : canRespond(g) && (
                        <p className="text-sm nf-muted">{t({
                          mr: 'फक्त तक्रार नोंदवलेली व्यक्तीच तिकीट बंद किंवा पुन्हा उघडू शकते.',
                          hi: 'केवल शिकायत दर्ज करने वाला व्यक्ति ही टिकट बंद या फिर से खोल सकता है।',
                          en: 'Only the person who filed this ticket can close or reopen it.',
                        })}</p>
                      )}
                      <CitizenRepairHistory g={g} lang={lang} />

                      {g.status === 'PENDING_HUMAN_REVIEW' && (
                        <div className="nf-alert nf-alert--warn text-sm font-semibold">
                          {L(lang, STATUS_COPY.PENDING_HUMAN_REVIEW)}
                        </div>
                      )}

                      {danger && (
                        <div className="nf-alert nf-alert--error text-sm font-bold flex flex-wrap items-center justify-between gap-2" role="alert">
                          <span>{L(lang, UI.emergency)} — {L(lang, UI.emergencyNote)}</span>
                          <a
                            href="tel:112"
                            className="nf-btn nf-btn--danger"
                            style={{ background: '#b91c1c', color: '#fff', borderColor: '#b91c1c' }}
                          >
                            <Phone className="w-4 h-4" aria-hidden="true" /> {L(lang, UI.call112)}
                          </a>
                        </div>
                      )}

                      {g.workflow?.events?.some((ev) => /policy|superseded/i.test(ev.reason) || ev.version > 1) && (
                        <div className="p-3 rounded-xl border border-[#B2CFCB] bg-[#F1EFEA] text-xs space-y-1">
                          <div className="font-semibold text-[#1E1E1C]">
                            {lang === 'mr'
                              ? 'तुमची मुदत किंवा विभाग का बदलला?'
                              : lang === 'hi'
                                ? 'आपकी समय-सीमा या विभाग क्यों बदला?'
                                : 'Why did your deadline or department change?'}
                          </div>
                          {g.workflow.events
                            .filter((ev) => /policy|superseded/i.test(ev.reason) || ev.version > 1)
                            .slice(-2)
                            .map((ev, i) => (
                              <p key={i} className="text-[#2C3D3A] leading-snug">
                                <span className="font-mono font-semibold text-[#1E1E1C]">V{ev.version}</span> · {ev.reason}
                              </p>
                            ))}
                        </div>
                      )}

                      <CaseWork g={g} refresh={onRefreshAll} onGrievanceUpdated={onGrievanceUpdated} />

                      {renderTimelineBlock(g)}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className="nf-btn nf-btn--secondary"
                          style={{ minHeight: 42, fontSize: '0.84rem' }}
                          onClick={() =>
                            void handleLookupTimeline(g.id)
                          }
                        >
                          {lang === 'mr' ? 'तपशील पहा' : lang === 'hi' ? 'विवरण देखें' : 'View audit timeline'}
                        </button>
                        <button
                          type="button"
                          className="nf-btn nf-btn--secondary"
                          style={{ minHeight: 42, fontSize: '0.84rem' }}
                          aria-expanded={openReceiptId === g.id}
                          onClick={() => setOpenReceiptId((prev) => (prev === g.id ? null : g.id))}
                        >
                          {openReceiptId === g.id ? L(lang, UI.close) : 'QR'}
                        </button>
                        <a
                          href={tracePath(g.trace_id)}
                          className="nf-btn nf-btn--ghost"
                          style={{ minHeight: 42, fontSize: '0.84rem' }}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {L(lang, UI.publicTrace)} ↗
                        </a>
                      </div>

                      {openReceiptId === g.id && (
                        <CitizenReceiptCard grievance={g} viewTraceLabel={L(lang, UI.publicTrace)} compact />
                      )}

                      {(() => {
                        const latestOfficerReply = (g.messages ?? [])
                          .filter((m) => m.sender_role !== 'CITIZEN')
                          .at(-1);
                        if (!latestOfficerReply && !(g.followup_count && g.followup_count > 0)) return null;
                        return (
                          <div className="rounded-xl border border-[#B2CFCB] bg-[#F1EFEA] p-3 text-xs space-y-1">
                            {latestOfficerReply ? (
                              <>
                                <div className="font-semibold text-[#145F57]">
                                  Latest Officer Update ({latestOfficerReply.sender_label})
                                </div>
                                <p className="text-[#1E1E1C] leading-snug">{latestOfficerReply.body}</p>
                              </>
                            ) : (
                              <div className="font-semibold text-[#7A4F08]">
                                Follow-up requested ({g.followup_count}) · Awaiting officer review on {g.id}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      <CaseThreadPanel
                        grievance={g}
                        mode="citizen"
                        onGrievanceUpdated={(updated) => {
                          updateDetail(updated);
                          if (onGrievanceUpdated) onGrievanceUpdated(updated);
                          else void onRefreshAll();
                        }}
                      />

                      {owner && g.status !== 'DRAFT' && !isSubmittingStatus(g.status) && (
                        <CitizenFeedbackPanel
                          grievance={g}
                          lang={lang}
                          authUser={authUser}
                          onRefreshAll={onRefreshAll}
                          onGrievanceUpdated={onGrievanceUpdated}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  /* --------------------------- top bar & shell --------------------------- */

  const stepsBar = (
    <div className="nf-steps" aria-label="Steps">
      {(
        [
          { num: '1', label: UI.steps1, idx: 1 },
          { num: '2', label: UI.steps2, idx: 2 },
          { num: '3', label: UI.steps3, idx: 3 },
        ] as { num: string; label: LocalText; idx: number }[]
      ).map((item) => (
        <span
          key={item.num}
          className={`nf-step ${stepIndex === item.idx ? 'is-active' : stepIndex > item.idx ? 'is-done' : ''}`}
        >
          <span className="nf-step-num">{stepIndex > item.idx ? '✓' : item.num}</span>
          {L(lang, item.label)}
        </span>
      ))}
    </div>
  );

  const topTools = (
    <div className="flex items-center gap-2 flex-wrap">
      {langPills()}
      <button
        type="button"
        className="nf-btn nf-btn--ghost"
        style={{ minHeight: 38, padding: '0.35rem 0.65rem', fontSize: '0.82rem' }}
        onClick={listenStep}
        aria-label={L(lang, UI.listen)}
        title={L(lang, UI.listen)}
      >
        <Volume2 className="w-4 h-4" aria-hidden="true" />
        <span className="hidden sm:inline">{L(lang, UI.listen)}</span>
      </button>
    </div>
  );

  const sectionRef = useRef<HTMLElement | null>(null);

  const body = (
    <>
      {step === 'home' && (
        <>
          {renderHome()}
          {homeExtras()}
        </>
      )}
      {step === 'describe' && renderDescribe()}
      {step === 'review' && renderReview()}
      {step === 'done' && renderDone()}
      {step === 'track' && renderTrack()}
    </>
  );

  const chatComposer =
    isChat && (step === 'home' || step === 'describe') ? (
      <div className="nf-composer">
        <button
          type="button"
          className="flex-1 rounded-full bg-white px-4 text-left text-sm font-semibold border"
          style={{ minHeight: 48, borderColor: '#d3e3da', color: '#537065' }}
          onClick={step === 'home' ? startTyping : () => textareaRef.current?.focus()}
        >
          {L(lang, UI.typeInstead)}
        </button>
        <button
          type="button"
          className="nf-fab"
          onClick={startVoice}
          aria-label={L(lang, UI.speakBig)}
        >
          <Mic className="w-7 h-7" strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>
    ) : null;

  const shell = (
    <>
      {(!isChat || step !== 'home') && <div className="nf-flow-topbar">
        <div className="flex items-center gap-2 flex-wrap empty:hidden">
          {step !== 'home' && (
            <button
              type="button"
              className="nf-btn nf-btn--ghost"
              style={{ minHeight: 38, padding: '0.35rem 0.65rem', fontSize: '0.84rem' }}
              onClick={goBack}
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              {L(lang, UI.back)}
            </button>
          )}
          {!isChat && step !== 'home' && step !== 'track' && stepsBar}
        </div>
        {!isChat && topTools}
        {isChat && step !== 'home' && (
          <button
            type="button"
            className="nf-btn nf-btn--ghost"
            style={{ minHeight: 40, padding: '0.4rem 0.7rem', fontSize: '0.85rem', marginLeft: 'auto' }}
            onClick={goHome}
          >
            {L(lang, UI.goHome)}
          </button>
        )}
      </div>}

      {isChat ? (
        <div className="nf-phone">
          <div className="nf-phone-bar">
            {step !== 'home' ? (
              <button
                type="button"
                onClick={goBack}
                aria-label={L(lang, UI.back)}
                className="p-1.5 rounded-full"
                style={{ color: '#fff' }}
              >
                <ArrowLeft className="w-5 h-5" aria-hidden="true" />
              </button>
            ) : null}
            <GuideAvatar variant="c" size={38} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold truncate">{L(lang, UI.guideName)}</div>
              <div className="text-[11px] opacity-80 truncate">
                {L(lang, UI.online)} · {LANG_LABEL[lang].native}
              </div>
            </div>
            {langPills(true)}
            <button
              type="button"
              onClick={listenStep}
              aria-label={L(lang, UI.listen)}
              className="p-2 rounded-full"
              style={{ color: '#f2fff8' }}
            >
              <Volume2 className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          <div className="nf-phone-body">{body}</div>
          {chatComposer}
        </div>
      ) : (
        body
      )}
    </>
  );

  return (
    <section
      ref={sectionRef}
      className={`nf-citizen ${isChat ? 'nf-citizen--phone' : ''}`}
      aria-label="Simple citizen complaint portal"
      lang={lang}
    >
      <SketchBackdrop variant={variant} paused={step === 'describe'} />
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>

      {/* Pending offline report — Samvad Seva encrypted pouch state */}
      {pending && step !== 'done' && (
        <div className="nf-alert nf-alert--warn mb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3" role="status">
          <div className="flex items-center gap-3 min-w-0">
            <OfflinePouchArt className="hidden sm:block w-24 shrink-0" />
            <div className="min-w-0">
              <strong className="block">{L(lang, UI.offlineSaved)}</strong>
              <span className="text-sm">{L(lang, UI.offlineSub)}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="nf-btn nf-btn--primary"
              style={{ minHeight: 42, fontSize: '0.85rem' }}
              disabled={submitting}
              onClick={() => void send(pending)}
            >
              {submitting ? L(lang, UI.sending) : L(lang, UI.retryNow)}
            </button>
            <button
              type="button"
              className="nf-btn nf-btn--ghost"
              style={{ minHeight: 42, fontSize: '0.85rem' }}
              onClick={() => {
                if (window.confirm('Remove this unsent complaint from this device?')) {
                  void discardLocal(pendingKey).then(() => setPending(undefined));
                }
              }}
            >
              {L(lang, UI.remove)}
            </button>
          </div>
        </div>
      )}

      {shell}

      {/* Vocal complaint section — Anam AI Avatar + Gemini Live Call */}
      <div id="nf-voice-recorder" className="mt-4">
        {voiceRecorderOpen && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-xs font-semibold text-dim">
                Anam Live Call · Speak in Hindi, Marathi, or English to lodge a complaint or get updates on open complaints
              </span>
              <button
                type="button"
                onClick={() => setVoiceRecorderOpen(false)}
                className="tactile-btn-secondary h-8 px-3 text-xs shrink-0"
              >
                {L(lang, UI.close)}
              </button>
            </div>
            <Suspense
              fallback={
                <div className="p-4 rounded-2xl border border-[#D4DFDA] bg-[#F4F3F0] text-xs text-[#55544F]">
                  Loading live voice &amp; avatar assistant…
                </div>
              }
            >
            <LiveVoiceFallback
              language={lang}
              heroMode
              open
              autoStartTrigger={voiceStartTrigger}
              onToggleOpen={() => setVoiceRecorderOpen(false)}
              onUseTranscript={analyzing || submitting || pending ? undefined : addVoiceTranscript}
              onToolAction={(event: LiveToolActionEvent) => {
                if (!event.ok) return;
                if (
                  event.tool === 'submit_grievance' ||
                  event.tool === 'submit_missing_detail' ||
                  event.tool === 'confirm_or_dispute_resolution'
                ) {
                  const gid = typeof event.data?.grievance_id === 'string' ? event.data.grievance_id : '';
                  if (gid) {
                    onSelectGrievance(gid);
                  }
                  void onRefreshAll();
                }
              }}
              onNavigate={(destination: PortalNavDestination, payload?: { grievance_id?: string; trace_id?: string }) => {
                if (destination === 'track_status' || destination === 'receipt') {
                  setStep('track');
                  if (payload?.grievance_id) void handleLookupTimeline(payload.grievance_id, true);
                } else if (destination === 'public_trace') {
                  const target = tracePath(payload?.trace_id);
                  window.history.pushState({}, '', target);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                } else if (destination === 'officer_desk') {
                  window.history.pushState({}, '', '/officer');
                  window.dispatchEvent(new PopStateEvent('popstate'));
                } else if (destination === 'safety_lab') {
                  window.history.pushState({}, '', '/safety');
                  window.dispatchEvent(new PopStateEvent('popstate'));
                }
              }}
            />
            </Suspense>
          </div>
        )}
      </div>

      {errorMsg && step !== 'track' && (
        <div className="nf-alert nf-alert--error mt-3 flex items-center justify-between gap-3" role="alert">
          <div className="flex items-center gap-2.5 min-w-0">
            <GuideAvatar variant={variant} pose="alert" size={38} className="shrink-0" />
            <span className="min-w-0 break-words">{errorMsg}</span>
          </div>
          <button
            type="button"
            className="nf-btn nf-btn--ghost shrink-0"
            style={{ minHeight: 36, padding: '0.25rem 0.6rem', fontSize: '0.8rem' }}
            onClick={() => setErrorMsg(null)}
          >
            {L(lang, UI.close)}
          </button>
        </div>
      )}

      {/* Calm helpline strip */}
      {step === 'home' && (
        <div className="mt-8 pt-5 border-t flex flex-col sm:flex-row sm:items-center justify-between gap-4" style={{ borderColor: 'var(--nf-line)' }}>
          <div className="flex items-center gap-3 min-w-0">
            <GuideAvatar variant={variant} size={44} className="shrink-0" />
            <div className="min-w-0">
              <h3 className="font-semibold text-sm">{L(lang, UI.help)}</h3>
              <p className="text-xs nf-muted mt-0.5 leading-relaxed">{L(lang, UI.helpBody)}</p>
            </div>
          </div>
          <a
            href="tel:112"
            className="nf-btn nf-btn--secondary shrink-0"
            style={{ minHeight: 40, fontSize: '0.82rem', color: '#B91C1C', borderColor: '#FCA5A5' }}
          >
            <Phone className="w-4 h-4" aria-hidden="true" />
            {L(lang, UI.call112)}
          </a>
        </div>
      )}
    </section>
  );
};
