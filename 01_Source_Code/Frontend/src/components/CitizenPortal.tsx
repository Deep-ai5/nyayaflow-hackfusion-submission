import React, { lazy, Suspense, useMemo, useRef, useState, useEffect } from 'react';
import {CaseWork,Questions} from './CaseWork';
import {saveLocal,loadLocal,discardLocal,deliver,type Pending} from '../api/pending';
import type {Answer} from '../../../Other_Files/shared/workflow';
import { api } from '../api/client';
import { tracePath } from '../../../Other_Files/shared/publicUrl';
import type {
  AssistantPrefillDraft,
  AuthUser,
  Grievance,
  GrievanceStatus,
  IntakeDraftResponse,
  LanguageCode,
} from '../../../Other_Files/shared/types';
import {
  SvgAcousticWave,
  SvgAudioSpark,
  SvgChevron,
  SvgDispatchPlane,
  SvgMicWave,
  SvgShieldSeal,
  SvgSliders,
  SvgSpinnerArc,
} from './icons/BespokeIcons';
import { AnimatedTabs } from '../../components/ui/animated-tabs';
import { GuidedStepBar } from '../../components/ui/guided-step-bar';
import { CitizenFeedbackPanel } from './CitizenFeedbackPanel';
import { CitizenReceiptCard } from './CitizenReceiptCard';
import { canConfirm, canManageTicket, canRespond, CitizenRepairDraft, focusRepairDecision } from './CitizenRepairDraft';
import { CitizenRepairHistory } from './CitizenRepairHistory';
import { useCitizenTracker } from './useCitizenTracker';
import { GrievanceJourneyTimeline } from './GrievanceJourneyTimeline';
import { CaseThreadPanel } from './CaseThreadPanel';

const LiveVoiceFallback = lazy(() =>
  import('./LiveVoiceFallback').then((m) => ({ default: m.LiveVoiceFallback }))
);
import {
  type CompressedSafeImage,
  formatBytesCompact,
  validateAndCompressImage,
} from '../utils/imageSecurity';

interface CitizenPortalProps {
  grievances: Grievance[];
  selectedId: string | null;
  onSelectGrievance: (id: string) => void;
  onRefreshAll: () => Promise<void>;
  onGrievanceUpdated?: (g: Grievance, replaceId?: string) => void;
  onRemoveGrievance?: (id: string) => void;
  fullWidth?: boolean;
  authUser?: AuthUser | null;
  lang?: LanguageCode;
  onLangChange?: (lang: LanguageCode) => void;
  prefillDraft?: AssistantPrefillDraft | null;
  prefillNonce?: number;
}

function buildOptimisticPortalGrievance(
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
    taluka: String(payload.taluka ?? draft?.taluka ?? 'Unspecified'),
    locality: String(payload.locality ?? draft?.locality ?? 'Unspecified'),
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

const SAMPLE_PROMPTS: { label: string; lang: LanguageCode; text: string }[] = [
  {
    label: 'Vazirabad Streetlights (MR)',
    lang: 'mr',
    text: 'वजीराबाद मध्ये ३ दिवसांपासून पथदिवे बंद आहेत, रात्री अंधारामुळे अपघाताची भीती आहे.',
  },
  {
    label: 'Kinwat Hospital Sensitive (MR)',
    lang: 'mr',
    text: 'किनवट ग्रामीण रुग्णालयात भ्रष्टाचाराची आणि गैरवर्तनाची गंभीर तक्रार आहे, तात्काळ गोपनीय चौकशी करावी.',
  },
  {
    label: 'Mudkhed Turbid Water (MR)',
    lang: 'mr',
    text: 'मुदखेड आणि देगलूर नाका परिसरात नळाला गढूळ व दूषित पाणी येत आहे.',
  },
  {
    label: 'Live Wire Near School (MR)',
    lang: 'mr',
    text: 'नांदेड जिल्हा परिषद शाळेजवळ उघडी वीज तार तुटून पडली आहे आणि ठिणग्या उडत आहेत, मुलांना जीवितहानीचा धोका आहे.',
  },
  {
    label: 'Hindi Water Issue (HI)',
    lang: 'hi',
    text: 'मुदखेड शहर में नल से गंदा और बदबूदार पानी आ रहा है, कृपया तुरंत जांच करें।',
  },
  {
    label: 'Blocked Drain (EN)',
    lang: 'en',
    text: 'Storm water drain near CIDCO Nanded market is completely choked and overflowing onto the main road.',
  },
];

export const CitizenPortal: React.FC<CitizenPortalProps> = ({
  grievances,
  selectedId,
  onSelectGrievance,
  onRefreshAll,
  onGrievanceUpdated,
  onRemoveGrievance,
  fullWidth = false,
  authUser = null,
  lang,
  onLangChange,
  prefillDraft = null,
  prefillNonce = 0,
}) => {
  const [language, setLanguageState] = useState<LanguageCode>(lang ?? 'mr');
  const setLanguage = (next: LanguageCode) => {
    setLanguageState(next);
    onLangChange?.(next);
  };
  useEffect(() => {
    if (lang && lang !== language) {
      setLanguageState(lang);
    }
  }, [lang]);
  const [complaintText, setComplaintText] = useState('');
  useEffect(() => {
    if (!prefillDraft || !prefillNonce) return;
    setComplaintText(prefillDraft.text);
    setDraft(null);
    setErrorMsg(null);
  }, [prefillDraft, prefillNonce]);
  const [citizenName, setCitizenName] = useState(
    authUser?.full_name || ''
  );
  const [citizenPhone, setCitizenPhone] = useState(
    authUser?.email || ''
  );
  const [draft, setDraft] = useState<IntakeDraftResponse | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [playingTts, setPlayingTts] = useState(false);
  const [recording, setRecording] = useState(false);
  const [voiceRecorderOpen, setVoiceRecorderOpen] = useState(false);
  const [voiceStartTrigger, setVoiceStartTrigger] = useState(0);
  const [transcriptNeedsCheck, setTranscriptNeedsCheck] = useState(false);
  const [followUpText, setFollowUpText] = useState('');
  const [followUpTurns, setFollowUpTurns] = useState(0);
  const [trackQuery, setTrackQuery] = useState('');
  const { timelineView, setTimelineView, lookup, clearLookup, trackedRows, updateDetail, refreshTracked } = useCitizenTracker();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showCitizenProfile, setShowCitizenProfile] = useState(false);
  const [showStatusTracker, setShowStatusTracker] = useState(true);
  const [showLiveVoice, setShowLiveVoice] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'RESOLVED' | 'ESCALATED'>('ALL');
  const [talukaFilter, setTalukaFilter] = useState<string>('ALL');
  const [evidencePhoto, setEvidencePhoto] = useState<CompressedSafeImage | null>(null);
  const [answers,answer]=useState<Record<string,Answer>>({});
  const [pending,queue]=useState<Pending>();
  const [saved,markSaved]=useState(false);
  const account=authUser?.user_id??'demo',pendingKey=`pending:${account}`,draftKey=`draft:${account}`;
  const localDraft={complaintText,language,draft,answers,evidencePhoto};
  const sending=useRef(false);
  const saveDraft=async()=>{try{await saveLocal(draftKey,localDraft);markSaved(true)}catch{setErrorMsg('Device storage unavailable. Keep this page open.')}};
  const resumeDraft=async()=>{try{const d=await loadLocal<typeof localDraft>(draftKey);if(d){setComplaintText(d.complaintText);setLanguage(d.language);setDraft(d.draft);answer(d.answers);setEvidencePhoto(d.evidencePhoto)}}catch{setErrorMsg('Unable to read the saved report.')}};
  const send=async(entry:Pending, optimisticOverride?: Grievance)=>{
    if(sending.current)return;sending.current=true;setSubmitting(true);setErrorMsg(null);
    const optimistic = optimisticOverride ?? buildOptimisticPortalGrievance(entry, draft, citizenName, citizenPhone, authUser);
    if (!optimisticOverride) {
      onGrievanceUpdated?.(optimistic);
      setLatestReceiptGrievanceObj(optimistic);
      setLatestReceiptId(optimistic.id);
      onSelectGrievance(optimistic.id);
    }
    try{const created=await deliver(pendingKey,entry);queue(undefined);setDraft(null);setComplaintText('');setEvidencePhoto(null);answer({});markSaved(false);
      await discardLocal(draftKey);
      if (onGrievanceUpdated) onGrievanceUpdated(created, optimistic.id);
      else void onRefreshAll();
      setLatestReceiptGrievanceObj(created);setLatestReceiptId(created.id);setOpenReceiptId(created.id);onSelectGrievance(created.id);
    }catch(err){
      onRemoveGrievance?.(optimistic.id);
      setLatestReceiptGrievanceObj(null);
      setLatestReceiptId(null);
      setErrorMsg(err instanceof Error?err.message:'Could not send. Retry when connected.');
    }
    finally{sending.current=false;setSubmitting(false)}
  };
  useEffect(()=>{let mounted=true;
    Promise.all([loadLocal<Pending>(pendingKey),loadLocal(draftKey)]).then(([entry,d])=>{if(mounted){markSaved(!!d);queue(entry);if(entry&&navigator.onLine)void send(entry)}}).catch(()=>setErrorMsg('Device storage unavailable.'));
    return()=>{mounted=false};
  },[pendingKey]);
  useEffect(()=>{if(!pending)return;const retry=()=>void send(pending);window.addEventListener('online',retry);return()=>window.removeEventListener('online',retry)},[pending]);
  const [compressingPhoto, setCompressingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const complaintTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isEscalatedGrievance = (g: Grievance) =>
    g.status === 'REOPENED_DISPUTE' ||
    g.sensitive ||
    g.policy_decision === 'DENY' ||
    g.policy_decision === 'MANUAL_ONLY';

  const isPendingGrievance = (g: Grievance) =>
    (g.status as string) === 'SUBMITTING' ||
    g.status === 'SUBMITTED' ||
    g.status === 'IN_PROGRESS' ||
    g.status === 'PENDING_HUMAN_REVIEW' ||
    g.status === 'WORK_ORDER_DISPATCHED';

  const matchesStatusFilter = (
    g: Grievance,
    filter: 'ALL' | 'PENDING' | 'RESOLVED' | 'ESCALATED'
  ) => {
    if (filter === 'ALL') return true;
    if (filter === 'PENDING') return isPendingGrievance(g);
    if (filter === 'RESOLVED') return g.status === 'RESOLVED';
    if (filter === 'ESCALATED') return isEscalatedGrievance(g);
    return true;
  };

  const availableTalukas = useMemo(
    () => Array.from(new Set(grievances.map((g) => g.taluka))).sort(),
    [grievances]
  );

  const filteredGrievances = useMemo(
    () =>
      grievances.filter((g) => {
        if (!matchesStatusFilter(g, statusFilter)) return false;
        if (talukaFilter !== 'ALL' && g.taluka !== talukaFilter) return false;
        return true;
      }),
    [grievances, statusFilter, talukaFilter]
  );

  const shown = trackedRows(filteredGrievances);
  const statusCounts = useMemo(
    () => ({
      ALL: grievances.length,
      PENDING: grievances.filter(isPendingGrievance).length,
      RESOLVED: grievances.filter((g) => g.status === 'RESOLVED').length,
      ESCALATED: grievances.filter(isEscalatedGrievance).length,
    }),
    [grievances]
  );

  const [chatTrackNotice, setChatTrackNotice] = useState<string | null>(null);
  const [latestReceiptId, setLatestReceiptId] = useState<string | null>(null);
  const [latestReceiptGrievanceObj, setLatestReceiptGrievanceObj] = useState<Grievance | null>(null);
  const [openReceiptId, setOpenReceiptId] = useState<string | null>(null);

  const latestReceiptGrievance = useMemo(
    () =>
      (latestReceiptId
        ? grievances.find((g) => g.id === latestReceiptId) ??
          (latestReceiptGrievanceObj?.id === latestReceiptId ? latestReceiptGrievanceObj : null)
        : null),
    [grievances, latestReceiptGrievanceObj, latestReceiptId]
  );

  const handleAnalyzeDraft = async (
    e?: React.FormEvent,
    overrideText?: string,
    opts?: { category_id?: string | null; taluka?: string | null; locality?: string | null }
  ) => {
    e?.preventDefault();
    const targetText = (overrideText ?? complaintText).trim();
    if (!targetText) {
      setErrorMsg('Please enter or speak a complaint before analyzing.');
      return;
    }
    setErrorMsg(null);
    setChatTrackNotice(null);
    setTranscriptNeedsCheck(false);

    // PRD v2 FR-01: Conversational status tracking directly in the citizen chat/intake box
    const refMatch = targetText.match(/\b(GRV-\d{4}-\d+)\b/i);
    const isTrackingIntent =
      Boolean(refMatch) &&
      (targetText.length <= 32 ||
        /status|track|update|timeline|check|where|स्थिती|स्टेटस|काय झाले|कहाँ|ट्रॅक/i.test(targetText));

    if (refMatch && isTrackingIntent) {
      const matchedId = refMatch[1].toUpperCase();
      setLoadingDraft(true);
      try {
        const res = await lookup(matchedId);
        if (!res) return;
        setStatusFilter('ALL');
        setTalukaFilter('ALL');
        setTrackQuery(matchedId);
        setShowStatusTracker(true);
        setDraft(null);
        onSelectGrievance(matchedId);
        setChatTrackNotice(
          `Conversational status retrieved for ${matchedId} (${res.status} · ${res.department_name}). No duplicate complaint was filed.`
        );
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : `Reference ${matchedId} was not found.`
        );
      } finally {
        setLoadingDraft(false);
      }
      return;
    }

    setLoadingDraft(true);
    try {
      const res = await api.draftIntake(targetText, language, opts);
      answer({});setDraft(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to analyze draft.');
    } finally {
      setLoadingDraft(false);
    }
  };

  const handleApplyFollowUp = async () => {
    const detail = followUpText.trim();
    if (!detail || followUpTurns >= 3) return;
    const combined = `${complaintText.trim()} (${detail})`;
    setComplaintText(combined);
    setFollowUpText('');
    setFollowUpTurns((t) => t + 1);
    const nextTaluka =
      draft?.taluka && draft.taluka !== 'Unspecified' ? draft.taluka : detail;
    const nextLocality =
      draft?.locality && draft.locality !== 'Unspecified' ? draft.locality : detail;
    await handleAnalyzeDraft(
      undefined,
      combined,
      draft?.proposed_category_id
        ? {
            category_id: draft.proposed_category_id,
            taluka: nextTaluka,
            locality: nextLocality,
          }
        : undefined
    );
  };

  const handleEvidencePhotoChange = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setCompressingPhoto(true);
    try {
      const safe = await validateAndCompressImage(file);
      setEvidencePhoto(safe);
    } catch (err) {
      setEvidencePhoto(null);
      setErrorMsg(
        err instanceof Error ? err.message : 'Photo rejected by security validator.'
      );
    } finally {
      setCompressingPhoto(false);
    }
  };

  const handleConfirmSubmit = async () => {
    if (!draft||pending||submitting) return;
    setErrorMsg(null);
    const entry:Pending={key:crypto.randomUUID(),payload:{
      citizen_confirmed:true,draft_receipt:draft.draft_receipt,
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
    }};
    const optimistic = buildOptimisticPortalGrievance(entry, draft, citizenName, citizenPhone, authUser);
    onGrievanceUpdated?.(optimistic);
    setLatestReceiptGrievanceObj(optimistic);
    setLatestReceiptId(optimistic.id);
    onSelectGrievance(optimistic.id);
    setSubmitting(true);
    try {
      await saveLocal(pendingKey,entry);queue(entry);
      if(navigator.onLine)await send(entry, optimistic);
      else {
        onRemoveGrievance?.(optimistic.id);
        setLatestReceiptGrievanceObj(null);
        setLatestReceiptId(null);
        setSubmitting(false);
      }
    } catch (err) {
      onRemoveGrievance?.(optimistic.id);
      setLatestReceiptGrievanceObj(null);
      setLatestReceiptId(null);
      setErrorMsg(err instanceof Error ? err.message : 'Submission failed.');
      setSubmitting(false);
    }
  };

  const handleOpenVoiceRecorder = () => {
    setErrorMsg(null);
    setChatTrackNotice(null);
    setShowLiveVoice(false);
    setVoiceRecorderOpen(true);
    setVoiceStartTrigger((n) => n + 1);
  };

  const addVoiceTranscript = (transcript: string) => {
    setVoiceRecorderOpen(false);
    setShowLiveVoice(false);
    setComplaintText((prev) => prev.trimEnd().endsWith(transcript) ? prev : `${prev.trimEnd()} ${transcript}`.trimStart());
    setDraft(null);
    setTranscriptNeedsCheck(true);
    setChatTrackNotice('Live voice transcript added to the complaint box. Please review and click Preview AI Summary.');
    window.requestAnimationFrame(() => {
      complaintTextareaRef.current?.focus();
    });
  };

  const handlePlayReadback = async () => {
    if (!draft) return;
    const textToSpeak =
      language === 'mr' ? draft.readback_mr : language === 'hi' ? draft.readback_hi : draft.readback_en;
    setErrorMsg(null);
    setPlayingTts(true);

    try {
      const res = await api.synthesizeSpeech(textToSpeak, language);
      const audio = new Audio(`data:${res.mime_type};base64,${res.audio_base64}`);
      audio.onended = () => setPlayingTts(false);
      audio.onerror = () => setPlayingTts(false);
      await audio.play();
      return;
    } catch {
      // Fall back to browser SpeechSynthesis if server TTS is unavailable
    }

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(textToSpeak);
      utter.lang = language === 'mr' ? 'mr-IN' : language === 'hi' ? 'hi-IN' : 'en-IN';
      utter.onend = () => setPlayingTts(false);
      utter.onerror = () => setPlayingTts(false);
      window.speechSynthesis.speak(utter);
      return;
    }

    setPlayingTts(false);
    setErrorMsg('Read-back audio is unavailable in this browser.');
  };

  const announceRepairDecision = (updated: Grievance) => {
    updateDetail(updated);
    if (!matchesStatusFilter(updated, statusFilter)) setStatusFilter('ALL');
    setChatTrackNotice(updated.status === 'RESOLVED'
      ? `You confirmed the repair. Ticket ${updated.id} is closed.`
      : `Ticket ${updated.id} reopened. An officer will review it again.`);
  };

  const handleLookupTimeline = async (targetId: string) => {
    const match = targetId.match(/GRV-\d{4}-\d+/i)?.[0]?.toUpperCase() || targetId.trim().toUpperCase();
    if (!match) return;
    setErrorMsg(null);
    try {
      const res = await lookup(match);
      if (!res) return;
      setStatusFilter('ALL');
      setTalukaFilter('ALL');
      setTrackQuery(match);
      onSelectGrievance(match);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Reference ${match} not found.`);
    }
  };

  return (
    <section
      aria-label="Citizen Portal"
      className={`flex flex-col tactile-panel rounded-2xl overflow-hidden ${
        fullWidth ? 'max-w-3xl mx-auto w-full' : 'h-full'
      }`}
    >
      {/* Panel Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-[#D4DFDA] bg-[#F4F3F0]">
        <div>
          <h2 className="font-serif-editorial text-lg font-medium text-[#1E1E1C]">
            File a Complaint · Voice or Text
          </h2>
          <p className="text-xs text-[#55544F]">Speak or write in Marathi, Hindi, or English — AI routes it automatically</p>
        </div>

        {/* Language Segmented Switcher */}
        <AnimatedTabs
          size="sm"
          ariaLabel="Language selector"
          value={language}
          onChange={setLanguage}
          items={[
            { id: 'mr', label: 'मराठी' },
            { id: 'hi', label: 'हिंदी' },
            { id: 'en', label: 'EN' },
          ]}
        />
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        <GuidedStepBar
          steps={[
            {
              number: '1',
              title: 'Speak or Type',
              hint: 'Record your voice or type your issue below',
              status:
                complaintText.trim().length > 0 || draft || latestReceiptGrievance
                  ? 'done'
                  : 'active',
            },
            {
              number: '2',
              title: 'Check Summary',
              hint: 'Confirm department & location preview',
              status: latestReceiptGrievance ? 'done' : draft ? 'active' : 'upcoming',
            },
            {
              number: '3',
              title: 'Get QR Receipt',
              hint: 'Receive tracking ID & public trace link',
              status: latestReceiptGrievance ? 'done' : 'upcoming',
            },
          ]}
        />

        {chatTrackNotice && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-xl bg-[#ECFDF5] border border-[#BFE3CD] text-xs text-[#1C7A4C] flex items-center justify-between gap-2"
          >
            <span>{chatTrackNotice}</span>
            <button
              type="button"
              onClick={() => setChatTrackNotice(null)}
              className="text-[11px] font-medium text-[#1C7A4C] hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {voiceRecorderOpen && (
          <Suspense
            fallback={
              <div className="p-3 text-xs text-[#55544F] rounded-xl bg-[#F4F3F0] border border-[#D4DFDA]">
                Loading voice &amp; avatar assistant…
              </div>
            }
          >
          <LiveVoiceFallback
            language={language}
            heroMode
            open
            autoStartTrigger={voiceStartTrigger}
            onToggleOpen={() => setVoiceRecorderOpen(false)}
            onUseTranscript={loadingDraft || submitting || pending ? undefined : addVoiceTranscript}
            onToolAction={(event) => {
              if (!event.ok) return;
              if (
                event.tool === 'submit_grievance' ||
                event.tool === 'submit_missing_detail' ||
                event.tool === 'confirm_or_dispute_resolution'
              ) {
                const gid = typeof event.data?.grievance_id === 'string' ? event.data.grievance_id : '';
                if (gid) {
                  onSelectGrievance(gid);
                  setChatTrackNotice(`Updated from Live Call: ${event.summary}`);
                }
                void onRefreshAll();
              }
            }}
          />
          </Suspense>
        )}

        {/* Quick Sample Selector */}
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-[#55544F]">Example reports · tap to edit</span>
          <div className="flex flex-wrap gap-1.5">
            {SAMPLE_PROMPTS.map((s) => (
              <button
                key={s.label}
                type="button"
                onClick={() => {
                  setLanguage(s.lang);
                  setComplaintText(s.text);
                  setDraft(null);
                  setTranscriptNeedsCheck(false);
                }}
                className="tactile-btn-secondary px-2.5 py-1 text-xs rounded-full whitespace-nowrap"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {/* Collapsible Citizen Identity & Contact Drawer */}
        <div className="tactile-recessed rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowCitizenProfile((prev) => !prev)}
            aria-expanded={showCitizenProfile}
            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#E8EFEA] transition-colors"
          >
            <div className="flex items-center gap-2 min-w-0">
              <SvgShieldSeal className="w-3.5 h-3.5 text-[#55544F] shrink-0" />
              <span className="font-medium text-[#1E1E1C] truncate">
                Citizen: {citizenName} · <span className="font-mono">{citizenPhone}</span>
              </span>
              <span className="text-[10px] text-[#55544F] hidden sm:inline">
                (Auto-masked on sensitive cases)
              </span>
            </div>
            <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F] shrink-0">
              <span>{showCitizenProfile ? 'Hide' : 'Edit'}</span>
              <SvgChevron open={showCitizenProfile} className="w-3.5 h-3.5" />
            </div>
          </button>

          {showCitizenProfile && (
            <div className="p-3 pt-2 border-t border-[#D4DFDA] grid grid-cols-2 gap-3 bg-[#F4F3F0]">
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#55544F]">Citizen Name</span>
                <input
                  type="text"
                  value={citizenName}
                  onChange={(e) => setCitizenName(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs tactile-input rounded-lg"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#55544F]">Phone or email</span>
                <input
                  type="text"
                  value={citizenPhone}
                  onChange={(e) => setCitizenPhone(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono tactile-input rounded-lg"
                />
              </label>
            </div>
          )}
        </div>

        {/* Complaint Textarea + Voice Mic */}
        <div className="flex flex-wrap items-center gap-2 text-xs py-2" role="status">
          {pending?<><b>Pending · saved on this device</b><span>Retrying when you reconnect.</span><button disabled={submitting} className="tactile-btn-secondary rounded-full px-3 py-1.5" onClick={()=>send(pending)}>Retry now</button><button onClick={()=>{if(window.confirm('Check your case list first. Remove the local retry?'))void discardLocal(pendingKey).then(()=>queue(undefined))}}>Remove retry</button></>:<>
          <button disabled={!complaintText.trim()} className="tactile-btn-secondary disabled:opacity-50 rounded-full px-3 py-1.5" onClick={saveDraft}>Save draft on device</button>
          {saved&&<><button className="font-semibold underline" onClick={resumeDraft}>Resume saved draft</button><button onClick={()=>void discardLocal(draftKey).then(()=>markSaved(false))}>Delete draft</button></>}</>}
        </div>
        <form onSubmit={(e) => handleAnalyzeDraft(e)} className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="citizen-complaint-input" className="text-xs font-medium text-[#55544F]">
                Describe grievance (Marathi, Hindi, or English)
              </label>
              {transcriptNeedsCheck && (
                <span className="text-xs text-[#1E1E1C] font-medium">
                  Verify transcript before extracting
                </span>
              )}
            </div>
            <textarea
              ref={complaintTextareaRef}
              id="citizen-complaint-input"
              rows={3}
              value={complaintText}
              onChange={(e) => setComplaintText(e.target.value)}
              placeholder="उदा. वजिराबाद नांदेड मध्ये पाण्याची पाईपलाईन फुटली आहे..."
              className="w-full p-3 text-sm tactile-input rounded-xl leading-relaxed"
            />
          </div>

          {/* Secure Auto-Compressing Evidence Photo Upload (Pothole / Hazard) */}
          <div className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-[#55544F]">
                <span className="font-semibold text-[#1E1E1C]">Photo Evidence</span>{' '}
                <span className="text-[10px]">
                  (Optional · JPG/PNG/WebP · Max 8MB · Auto-compressed &amp; EXIF stripped)
                </span>
              </div>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label="Upload pothole or civic issue photo"
                onChange={(e) => {
                  void handleEvidencePhotoChange(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={compressingPhoto}
                onClick={() => photoInputRef.current?.click()}
                className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap disabled:opacity-50"
              >
                {compressingPhoto
                  ? 'Compressing...'
                  : evidencePhoto
                  ? 'Change Photo'
                  : 'Attach Photo'}
              </button>
            </div>

            {evidencePhoto && (
              <div className="flex items-center gap-2.5 p-2 rounded-lg bg-white border border-[#D4DFDA]">
                <img
                  src={evidencePhoto.dataUrl}
                  alt="Compressed civic evidence preview"
                  className="w-12 h-12 rounded-lg object-cover border border-[#D4DFDA] shrink-0"
                />
                <div className="min-w-0 flex-1 text-[10px] space-y-0.5">
                  <div className="font-medium text-[#1E1E1C] truncate">
                    {evidencePhoto.originalName}
                  </div>
                  <div className="font-mono text-[#1C7A4C]">
                    {formatBytesCompact(evidencePhoto.originalBytes)} -&gt;{' '}
                    {formatBytesCompact(evidencePhoto.compressedBytes)} (-{evidencePhoto.savingsPct}%) ·{' '}
                    {evidencePhoto.width}x{evidencePhoto.height} · EXIF stripped
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEvidencePhoto(null)}
                  className="px-2 py-0.5 text-[10px] text-[#B23A1E] hover:bg-[#FBE7E1] rounded-full"
                >
                  Remove
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleOpenVoiceRecorder}
              aria-expanded={voiceRecorderOpen}
              aria-label={recording ? 'Voice recorder active' : 'Record voice grievance'}
              className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-full whitespace-nowrap ${
                recording
                  ? 'bg-[#1E1E1C] text-white border border-[#1E1E1C] shadow-sm'
                  : 'tactile-btn-secondary'
              }`}
            >
              <SvgMicWave className={`w-3.5 h-3.5 ${recording ? 'text-[#B2CFCB]' : 'text-[#1E1E1C]'}`} />
              <span>{recording ? 'Recording...' : voiceRecorderOpen ? 'Record Again' : 'Speak'}</span>
            </button>

            <button
              type="submit"
              disabled={loadingDraft}
              className="flex-1 tactile-btn-primary inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-full disabled:opacity-60 whitespace-nowrap"
            >
              {loadingDraft ? (
                <>
                  <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />
                  <span>Analyzing Complaint...</span>
                </>
              ) : (
                <>
                  <SvgDispatchPlane className="w-3.5 h-3.5" />
                  <span>Step 2: Preview AI Summary &amp; Department</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Collapsible Fallback: Real-Time Voice Conversation (Anam Avatar + Gemini Live) */}
        {voiceRecorderOpen ? null : !showLiveVoice ? (
          <div className="rounded-2xl border border-[#E5E0D8] bg-white overflow-hidden shadow-xs">
            <button
              type="button"
              onClick={() => setShowLiveVoice(true)}
              aria-expanded={false}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#FAF8F5] transition-colors"
            >
              <div className="flex items-center gap-2 min-w-0">
                <SvgAudioSpark className="w-4 h-4 shrink-0 text-[#0C0A09]" />
                <span className="font-semibold text-[#0C0A09] truncate">
                  NyayaFlow Sahayak · Live AI Call Hub
                </span>
                <span className="text-[10px] font-mono text-[#777169] hidden sm:inline">
                  Starts in Hindi · Auto-matches HI / MR / EN
                </span>
              </div>
              <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#57534E] shrink-0">
                <span>Open</span>
                <SvgChevron open={false} className="w-3.5 h-3.5" />
              </div>
            </button>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="p-3 text-xs text-[#55544F] rounded-xl bg-[#F4F3F0] border border-[#D4DFDA]">
                Loading voice &amp; avatar assistant…
              </div>
            }
          >
            <LiveVoiceFallback
              language={language}
              open={showLiveVoice}
              onToggleOpen={() => setShowLiveVoice((prev) => !prev)}
              onUseTranscript={loadingDraft || submitting || pending ? undefined : addVoiceTranscript}
              onToolAction={(event) => {
                if (!event.ok) return;
                if (
                  event.tool === 'submit_grievance' ||
                  event.tool === 'submit_missing_detail' ||
                  event.tool === 'confirm_or_dispute_resolution'
                ) {
                  const gid = typeof event.data?.grievance_id === 'string' ? event.data.grievance_id : '';
                  if (gid) {
                    onSelectGrievance(gid);
                    setChatTrackNotice(`Updated from Live Call: ${event.summary}`);
                  }
                  void onRefreshAll();
                }
              }}
            />
          </Suspense>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="p-3 text-xs bg-[#FBE7E1] border border-[#F3C4B7] rounded-xl text-[#B23A1E]"
          >
            {errorMsg}
          </div>
        )}

        {/* Confirmation Gate Card */}
        {draft && (
          <div className="p-4 tactile-card rounded-2xl space-y-3 border-[#DCD9D2]" style={{ background: 'linear-gradient(135deg, #FFFFFF 0%, #F4F3F0 100%)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                Review Before Submitting
              </span>
              <button
                type="button"
                onClick={handlePlayReadback}
                disabled={playingTts}
                className="tactile-btn-secondary inline-flex items-center gap-1.5 px-3 py-1 text-xs rounded-full whitespace-nowrap"
              >
                <SvgAcousticWave className="w-3.5 h-3.5 text-[#1E1E1C]" />
                <span>
                  {playingTts
                    ? 'Reading...'
                    : `Read Back (${language === 'mr' ? 'mr-IN' : language === 'hi' ? 'hi-IN' : 'en-IN'})`}
                </span>
              </button>
            </div>

            <div className="text-xs text-[#1E1E1C] leading-relaxed p-2.5 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl">
              {language === 'mr'
                ? draft.readback_mr
                : language === 'hi'
                ? draft.readback_hi
                : draft.readback_en}
            </div>

            <div className="text-xs text-[#55544F] flex flex-wrap gap-x-2 gap-y-1 pt-1 border-t border-[#D4DFDA]">
              <span className="font-medium text-[#1E1E1C]">{draft.proposed_category_id ?? 'Unclassified'}</span>
              <span aria-hidden="true">·</span>
              <span>{draft.taluka} / {draft.locality}</span>
              <span aria-hidden="true">·</span>
              <span>{draft.sentiment}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {Math.round(draft.confidence * 100)}% conf
              </span>
            </div>

            {draft.proposed_category_id&&<Questions id={draft.proposed_category_id} taluka={draft.taluka} answers={answers} change={answer} missing={undefined}/>}
            {(draft.missing_fields.length > 0 ||
              draft.taluka === 'Unspecified' ||
              draft.locality === 'Unspecified') &&
              followUpTurns < 3 && (
                <div className="p-2.5 bg-[#F1EFEA] border border-[#B2CFCB] rounded-xl space-y-1.5 text-xs">
                  <div className="text-[#1E1E1C] font-medium">
                    {draft.taluka === 'Unspecified' || draft.locality === 'Unspecified'
                      ? 'Location missing — please tell us the taluka or area first before submitting (or an officer will review it manually).'
                      : `Missing details (${followUpTurns}/3 turns): ${draft.missing_fields.join(', ')}`}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      aria-label="Provide missing complaint details"
                      value={followUpText}
                      onChange={(e) => setFollowUpText(e.target.value)}
                      placeholder="Add taluka, village/ward, or landmark..."
                      className="flex-1 px-2.5 py-1 text-xs tactile-input rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={handleApplyFollowUp}
                      className="tactile-btn-primary px-3 py-1 text-xs rounded-full whitespace-nowrap"
                    >
                      Add Details
                    </button>
                  </div>
                </div>
              )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleConfirmSubmit}
                disabled={submitting||!!pending}
                className="flex-1 tactile-btn-primary px-4 py-2 text-xs font-semibold rounded-full disabled:opacity-60 whitespace-nowrap"
              >
                {submitting ? 'Submitting Complaint...' : 'Step 3: Confirm & Submit Complaint'}
              </button>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="tactile-btn-secondary px-3 py-2 text-xs rounded-full whitespace-nowrap"
              >
                Edit Text
              </button>
            </div>
          </div>
        )}

        {/* Newly Submitted Bilingual Digital Receipt with Scannable QR */}
        {latestReceiptGrievance && ((latestReceiptGrievance.status as string) === 'SUBMITTING' ? (
          <div role="status" className="p-3.5 rounded-2xl border border-[#FCD34D] bg-[#FDF0DA] text-xs space-y-1">
            <div className="flex items-center justify-between gap-2 font-mono font-semibold text-[#7A4F08]">
              <span>{latestReceiptGrievance.id}</span>
              <span>Submitting…</span>
            </div>
            <p className="text-[#1E1E1C]">{latestReceiptGrievance.ai_summary}</p>
            <p className="text-[#55544F]">
              {latestReceiptGrievance.taluka} · Assigning department &amp; generating QR receipt…
            </p>
          </div>
        ) : (
          <CitizenReceiptCard
            grievance={latestReceiptGrievance}
            onDismiss={() => setLatestReceiptId(null)}
          />
        ))}

        {/* Collapsible Citizen Status Tracker & Dispute Auto-Closure */}
        <div className="pt-3 border-t border-[#D4DFDA] space-y-2.5">
          <button
            type="button"
            onClick={() => setShowStatusTracker((prev) => !prev)}
            aria-expanded={showStatusTracker}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 tactile-recessed rounded-xl hover:bg-[#E8EFEA] transition-colors"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                {authUser ? 'My Complaints · Track & Follow-Up' : 'Track Existing Complaints'}
              </h3>
              <span className="text-xs text-[#55544F] font-mono tabular-nums">
                ({grievances.length} active)
              </span>
              {authUser && (
                <span className="text-[11px] font-medium text-[#1C7A4C]">
                  · Signed in: {authUser.full_name}
                </span>
              )}
            </div>
            <div className="inline-flex items-center gap-1 text-xs font-medium text-[#55544F]">
              <span>{showStatusTracker ? 'Collapse' : 'Expand'}</span>
              <SvgChevron open={showStatusTracker} className="w-3.5 h-3.5" />
            </div>
          </button>

          {showStatusTracker && (
            <div className="space-y-2.5 pt-1">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleLookupTimeline(trackQuery);
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  aria-label="Track grievance by reference ID"
                  value={trackQuery}
                  onChange={(e) => setTrackQuery(e.target.value)}
                  placeholder="Track e.g. GRV-2026-1001..."
                  className="flex-1 px-3 py-1.5 text-xs font-mono tactile-input rounded-full"
                />
                <button
                  type="submit"
                  className="tactile-btn-secondary px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap"
                >
                  Track
                </button>
              </form>

              {/* Filter Bar above Citizen Grievance List (Status: Pending / Resolved / Escalated + Taluka) */}
              <div
                aria-label="Filter citizen grievances"
                className="p-2.5 tactile-recessed rounded-xl space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label="Filter by grievance status"
                    className="flex flex-wrap items-center gap-1"
                  >
                    {(
                      [
                        { id: 'ALL', label: 'All' },
                        { id: 'PENDING', label: 'Pending' },
                        { id: 'RESOLVED', label: 'Resolved' },
                        { id: 'ESCALATED', label: 'Escalated' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={statusFilter === opt.id}
                        onClick={() => { clearLookup(); setStatusFilter(opt.id); }}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] whitespace-nowrap ${
                          statusFilter === opt.id
                            ? 'tactile-btn-primary text-white'
                            : 'tactile-btn-secondary text-[#55544F]'
                        }`}
                      >
                        {opt.label}{' '}
                        <span className="font-mono tabular-nums opacity-80">
                          ({statusCounts[opt.id]})
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#55544F] flex-1 min-w-[140px]">
                    <SvgSliders className="w-3.5 h-3.5 text-[#55544F] shrink-0" />
                    <span>Taluka</span>
                    <select
                      aria-label="Filter citizen grievances by taluka"
                      value={talukaFilter}
                      onChange={(e) => { clearLookup(); setTalukaFilter(e.target.value); }}
                      className="flex-1 px-2.5 py-1 text-[11px] tactile-input rounded-full"
                    >
                      <option value="ALL">All Talukas</option>
                      {availableTalukas.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>

                  {(statusFilter !== 'ALL' || talukaFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter('ALL');
                        setTalukaFilter('ALL');
                      }}
                      className="text-[11px] font-medium text-[#1E1E1C] hover:underline whitespace-nowrap"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>

              {timelineView && (
                <div className="p-3.5 tactile-card rounded-xl space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-[#1E1E1C]">
                      {timelineView.grievance_id} · {timelineView.status}
                    </span>
                    <button
                      type="button"
                      onClick={clearLookup}
                      className="text-[#55544F] hover:text-[#1E1E1C] font-medium"
                    >
                      Close
                    </button>
                  </div>
                  <div className="text-[#55544F]">{timelineView.department_name}</div>
                  <details key={timelineView.grievance_id} className="divide-y divide-[#D4DFDA] border-t border-[#D4DFDA] pt-1">
                    <summary className="cursor-pointer font-medium py-1.5">Audit timeline ({timelineView.timeline.length})</summary>
                    {timelineView.timeline.map((step) => (
                      <div key={step.log_id} className="py-1.5 space-y-0.5">
                        <div className="flex items-center justify-between font-mono text-[11px] text-[#55544F]">
                          <span>{step.operation}</span>
                          <span>{step.rule_id}</span>
                        </div>
                        <p className="text-[#1E1E1C]">{step.reasoning_summary}</p>
                      </div>
                    ))}
                  </details>
                </div>
              )}

              <div className="space-y-2">
                {shown.length === 0 ? (
                  <div className="p-4 text-center text-xs text-[#55544F] tactile-card rounded-xl space-y-2">
                    <div>No grievances match the selected status and taluka filter.</div>
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter('ALL');
                        setTalukaFilter('ALL');
                      }}
                      className="tactile-btn-secondary px-3 py-1 text-[11px] font-medium rounded-full"
                    >
                      Reset Filters
                    </button>
                  </div>
                ) : (
                  shown.map((g) => {
                    const isSelected = g.id === (timelineView?.grievance_id ?? selectedId);
                    const owner = canManageTicket(g, authUser);
                    return (
                      <div
                        key={g.id}
                        className={`p-3 rounded-xl transition-[background-color,border-color,color,opacity,transform,box-shadow] space-y-2 ${
                          isSelected
                            ? 'tactile-card ring-2 ring-[#1E1E1C]/85 bg-white'
                            : 'tactile-card'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            aria-expanded={isSelected}
                            onClick={() => {
                              if (timelineView?.grievance_id !== g.id) clearLookup();
                              onSelectGrievance(g.id);
                            }}
                            className="flex-1 min-w-0 flex flex-wrap items-center justify-between gap-2 text-left"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-mono font-semibold text-[#1E1E1C]">
                                {g.id}
                              </span>
                              <span className="text-xs text-[#55544F] truncate">
                                {g.taluka} · {g.category_id ?? 'Unclassified'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className={`text-xs font-mono font-medium ${
                                  g.status === 'RESOLVED'
                                    ? 'text-[#1C7A4C]'
                                    : g.status === 'REOPENED_DISPUTE' || g.sensitive
                                    ? 'text-[#C81E1E]'
                                    : 'text-[#1E1E1C]'
                                }`}
                              >
                                {g.status}
                              </span>
                              <SvgChevron open={isSelected} className="w-3.5 h-3.5 text-[#55544F]" />
                            </div>
                          </button>
                          {owner && canRespond(g) && !isSelected && (
                            <button
                              type="button"
                              aria-label={`${canConfirm(g) ? 'Review and close' : 'Reopen'} ticket ${g.id}`}
                              onClick={() => {
                                clearLookup();
                                onSelectGrievance(g.id);
                                window.requestAnimationFrame(() => focusRepairDecision(g.id));
                              }}
                              className="tactile-btn-secondary shrink-0 px-3 py-2 min-h-11 text-xs font-semibold rounded-full"
                            >
                              {canConfirm(g) ? 'Review & close' : 'Reopen'}
                            </button>
                          )}
                        </div>

                        {isSelected && (
                          <div className="pt-2 border-t border-[#E8EFEA] space-y-2.5">
                            <GrievanceJourneyTimeline grievance={g} compact />

                            {g.citizen_name_masked && g.citizen_name_masked !== 'Withheld' && (
                              <div className="text-[11px] text-[#2C3D3A] bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  Reporter: <strong className="font-semibold text-[#1E1E1C]">{g.citizen_name_masked}</strong>
                                  {g.citizen_contact_masked && g.citizen_contact_masked !== 'Withheld'
                                    ? ` · ${g.citizen_contact_masked}`
                                    : ''}
                                </span>
                                <span className="text-[#55544F]">
                                  Anonymized on public trace
                                </span>
                              </div>
                            )}

                            <p className="text-xs text-[#1E1E1C] leading-relaxed">
                              {g.original_text}
                            </p>

                            {owner ? <CitizenRepairDraft
                              g={g}
                              lang={language}
                              detailed
                              onRefreshAll={() => refreshTracked(onRefreshAll)}
                              onGrievanceUpdated={onGrievanceUpdated}
                              timelineView={timelineView}
                              setTimelineView={setTimelineView}
                              onRecorded={announceRepairDecision}
                            /> : canRespond(g) && (
                              <p className="text-xs text-[#55544F]">Only the person who filed this ticket can close or reopen it.</p>
                            )}
                            <CitizenRepairHistory g={g} lang={language} />

                            {g.status === 'PENDING_HUMAN_REVIEW' && (
                              <div className="px-3 py-2 rounded-xl bg-[#F1EFEA] border border-[#B2CFCB] text-xs text-[#1E1E1C] font-medium">
                                An officer is reviewing this
                              </div>
                            )}

                            {(g.is_danger_case || (g.sensitive && g.priority_band === 'P1')) && (
                              <div
                                role="alert"
                                className="px-3 py-2 rounded-xl bg-[#FBE7E1] border border-[#F3C4B7] text-xs text-[#B23A1E] font-semibold"
                              >
                                Emergency Help: If anyone is in immediate danger, call <span className="font-mono underline">112</span> right away.
                              </div>
                            )}

                            <div className="text-xs text-[#55544F] flex flex-wrap items-center justify-between gap-2">
                              <div>
                                {g.ai_auto_closed ? (
                                  <span className="text-[#1C7A4C] font-medium">
                                    AI Auto-Resolved (Simulated Demo) · Disputable
                                  </span>
                                ) : g.status === 'PENDING_HUMAN_REVIEW' ? (
                                  <span className="text-[#1E1E1C] font-medium">
                                    An officer is reviewing this · {g.department_name}
                                  </span>
                                ) : (
                                  <span>{g.department_name}</span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-3">
                                <a
                                  href={tracePath(g.trace_id)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[#145F57] font-medium hover:underline font-mono text-[11px]"
                                >
                                  View trace &rarr;
                                </a>
                                <button
                                  type="button"
                                  aria-expanded={openReceiptId === g.id}
                                  onClick={() =>
                                    setOpenReceiptId((prev) => (prev === g.id ? null : g.id))
                                  }
                                  className="text-[#1E1E1C] font-medium hover:underline font-mono text-[11px]"
                                >
                                  {openReceiptId === g.id ? 'Hide Receipt & QR' : 'Digital Receipt & QR'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleLookupTimeline(g.id)}
                                  className="text-[#1E1E1C] font-medium hover:underline font-mono text-[11px]"
                                >
                                  View Audit Timeline
                                </button>
                              </div>
                            </div>

                            {openReceiptId === g.id && (
                              <CitizenReceiptCard grievance={g} compact />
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

                            <CaseWork g={g} refresh={onRefreshAll} onGrievanceUpdated={onGrievanceUpdated}/>
                            <CaseThreadPanel
                              grievance={g}
                              mode="citizen"
                              onGrievanceUpdated={(updated) => {
                                updateDetail(updated);
                                if (onGrievanceUpdated) onGrievanceUpdated(updated);
                                else void onRefreshAll();
                              }}
                            />
                            {owner && g.status !== 'DRAFT' && (g.status as string) !== 'SUBMITTING' && (
                              <CitizenFeedbackPanel
                                grievance={g}
                                lang={language}
                                authUser={authUser}
                                onRefreshAll={onRefreshAll}
                                onGrievanceUpdated={onGrievanceUpdated}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
