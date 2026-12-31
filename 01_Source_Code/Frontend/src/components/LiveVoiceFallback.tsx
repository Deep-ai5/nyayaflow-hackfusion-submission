import React, { useEffect, useRef, useState } from 'react';
import { AnamEvent, createClient, type AnamClient } from '@anam-ai/js-sdk';
import { api, getAuthToken } from '../api/client';
import {
  computeRmsLevel,
  downsampleTo16k,
  float32ToPcm16ArrayBuffer,
  float32ToPcm16Base64,
  mergeStreamTranscriptChunk,
} from '../../../Other_Files/shared/liveAudioUtils';
import {
  formatFallbackClipboardText,
  handoffToFormHelper,
  probeFormHelperExtension,
  type FormHelperProbeResult,
} from '../utils/formHelperBridge';
import type { LanguageCode } from '../../../Other_Files/shared/types';
import {
  SvgAudioSpark,
  SvgChevron,
  SvgMicStop,
  SvgSpinnerArc,
} from './icons/BespokeIcons';

export type PortalNavDestination =
  | 'track_status'
  | 'receipt'
  | 'public_trace'
  | 'officer_desk'
  | 'safety_lab'
  | 'voice_hub';

export interface LiveToolActionEvent {
  tool: string;
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
}

interface LiveVoiceFallbackProps {
  language?: LanguageCode;
  heroMode?: boolean;
  open: boolean;
  autoStartTrigger?: number;
  onToggleOpen: () => void;
  onUseTranscript?: (transcript: string) => void;
  onToolAction?: (event: LiveToolActionEvent) => void;
  onNavigate?: (
    destination: PortalNavDestination,
    payload?: { grievance_id?: string; trace_id?: string }
  ) => void;
}

interface LiveCaptionTurn {
  id: string;
  role: 'citizen' | 'assistant' | 'system';
  text: string;
}

interface PendingPortalHandoff {
  form_id: string;
  portal_name: string;
  portal_title: string;
  portal_url: string;
  values: Record<string, string>;
  auto_fill: boolean;
  summary: string;
  state: 'syncing' | 'synced' | 'fallback';
  message: string;
}

const ANAM_VIDEO_ELEMENT_ID = 'nyaya-anam-avatar-video';

function greetingPromptForLang(lang: LanguageCode): string {
  if (lang === 'mr') {
    return 'नागरिक आता कॉलवर आले आहेत. नैसर्गिक मराठीत १–२ छोट्या वाक्यांत नमस्कार करा, स्वतःची ओळख "न्याय-फ़्लो सहायक" (उच्चार: Nyaay-flow — "नया-फ़्लो" नाही) अशी करून विचारा की तक्रार नोंदवायची आहे, स्टेटस पाहायचे आहे की दुसरा विभाग उघडायचा आहे. यापुढे नागरिक मराठी, मराठी-मिश्रित हिंदी किंवा इंग्रजी ज्या भाषेत बोलेल त्याच भाषेत उत्तर द्या.';
  }
  if (lang === 'en') {
    return 'The citizen just joined the call. Greet them warmly in 1–2 short sentences introducing yourself as "Nyaay-flow Sahayak" (always pronounce it "Nyaay-flow", from Nyaay meaning justice — never "Naya-flow"), and ask whether they want to file a complaint, check a Case ID status, or open another section. From the next turn onward, automatically detect and respond in whichever language (Hindi including Marathi-accented Hindi, Marathi, or English) they use.';
  }
  return 'नागरिक अभी कॉल पर जुड़े हैं। स्वाभाविक, विनम्र हिंदी में 1–2 छोटे वाक्यों में नमस्ते कहें, अपना परिचय "न्याय-फ़्लो सहायक" (उच्चार: "Nyaay-flow", न्याय यानी justice — "नया-फ़्लो" बिल्कुल नहीं) के रूप में दें, और पूछें कि नई शिकायत दर्ज करनी है, किसी शिकायत का स्टेटस देखना है, या किसी दूसरे सेक्शन (जैसे Officer Desk या Public Traces) पर जाना है। आगे से नागरिक जिस भी भाषा में बात करें — शुद्ध हिंदी, मराठी लहजे वाली हिंदी (Maharashtrian Hindi का जवाब हिंदी में ही दें), मराठी, या इंग्लिश — तुरंत उसी भाषा में जवाब दें।';
}

function decodePcm16Base64ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export const LiveVoiceFallback: React.FC<LiveVoiceFallbackProps> = ({
  language = 'hi',
  heroMode = false,
  open,
  autoStartTrigger = 0,
  onToggleOpen,
  onUseTranscript,
  onToolAction,
  onNavigate,
}) => {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const [micStatus, setMicStatus] = useState<'off' | 'live' | 'unavailable'>('off');
  const [micMuted, setMicMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [speechFocus, setSpeechFocus] = useState<'auto' | 'mr'>('auto');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [turns, setTurns] = useState<LiveCaptionTurn[]>([]);
  const [lastAction, setLastAction] = useState<LiveToolActionEvent | null>(null);
  const [liveTextInput, setLiveTextInput] = useState('');
  const [anamConfigured, setAnamConfigured] = useState(false);
  const [anamStatusLoaded, setAnamStatusLoaded] = useState(false);
  const [avatarImageUrl, setAvatarImageUrl] = useState<string | null>(null);
  const [avatarEnabled, setAvatarEnabled] = useState(true);
  const lastAutoStartRef = useRef<number>(0);
  const [avatarState, setAvatarState] = useState<'off' | 'connecting' | 'ready' | 'error'>('off');
  const [extensionProbe, setExtensionProbe] = useState<FormHelperProbeResult>({
    installed: false,
    portals: [],
  });
  const [probingExtension, setProbingExtension] = useState(false);
  const [pendingPortalHandoff, setPendingPortalHandoff] = useState<PendingPortalHandoff | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const callKey = useRef('');
  const retryRef = useRef<{ key: string; payload: Record<string, unknown> } | null>(null);
  const [submittedCase, setSubmittedCase] = useState<{
    id: string;
    department: string;
    status: string;
    due_date?: string;
  } | null>(null);
  const submittedCaseRef = useRef<string | null>(null);

  const jottedComplaint = turns
    .filter((t) => t.role === 'citizen')
    .map((t) => t.text.trim())
    .filter(Boolean)
    .join(' ');
  const liveJotPreview = interimTranscript
    ? jottedComplaint
      ? `${jottedComplaint} ${interimTranscript}`
      : interimTranscript
    : jottedComplaint;

  const effectiveLang: LanguageCode = speechFocus === 'mr' ? 'mr' : language;

  const wsRef = useRef<WebSocket | null>(null);
  const finishingWsRef = useRef<WebSocket | null>(null);
  const isLiveRef = useRef(false);
  const greetedRef = useRef(false);
  const wsReadyRef = useRef(false);
  const micMutedRef = useRef(false);
  const lastLevelUpdateRef = useRef(0);
  const binaryPcmSupportedRef = useRef(false);
  const openStreamRoleRef = useRef<'citizen' | 'assistant' | null>(null);
  const effectiveLangRef = useRef<LanguageCode>(effectiveLang);
  effectiveLangRef.current = effectiveLang;
  const greetingTimerRef = useRef<number | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const anamClientRef = useRef<AnamClient | null>(null);
  const anamAudioStreamRef = useRef<ReturnType<AnamClient['createAgentAudioInputStream']> | null>(null);
  const turnsEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    const bearer = getAuthToken();
    void fetch('/api/v1/anam/status', {
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { configured?: boolean; avatar_image_url?: string | null } | null) => {
        if (!active || !d) return;
        if (d.configured) setAnamConfigured(true);
        if (d.avatar_image_url) setAvatarImageUrl(d.avatar_image_url);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setAnamStatusLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    turnsEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [turns]);

  const runExtensionProbe = async () => {
    setProbingExtension(true);
    try {
      const res = await probeFormHelperExtension(700);
      setExtensionProbe(res);
      return res;
    } finally {
      setProbingExtension(false);
    }
  };

  useEffect(() => {
    void runExtensionProbe();
  }, []);

  const triggerLivePortalHandoff = async (handoff: {
    form_id: string;
    portal_name: string;
    portal_title: string;
    portal_url: string;
    values: Record<string, string>;
    auto_fill: boolean;
    summary: string;
  }) => {
    setPendingPortalHandoff({
      ...handoff,
      state: 'syncing',
      message: `Sending ${Object.keys(handoff.values).length} field(s) to Form Helper for ${handoff.portal_name}...`,
    });
    const res = await handoffToFormHelper({
      form_id: handoff.form_id,
      values: handoff.values,
      auto_fill: handoff.auto_fill,
      context: {
        portal_name: handoff.portal_name,
        summary: handoff.summary,
        source: 'nyayaflow-anam-live-call',
      },
    });
    if (res.ok) {
      const okMsg = res.auto_fill_scheduled
        ? `Form Helper synced ${res.saved_keys.length} field(s), opened ${handoff.portal_name}, and scheduled automatic form fill! Switch to the new tab to review, enter CAPTCHA/OTP, and Submit.`
        : `Form Helper synced ${res.saved_keys.length} field(s) and opened ${handoff.portal_name}. Click Form Helper -> Fill this page.`;
      setExtensionProbe((prev) => ({ ...prev, installed: true }));
      setPendingPortalHandoff({ ...handoff, state: 'synced', message: okMsg });
      appendTurnBubble('system', okMsg);
    } else {
      const errMsg =
        res.error ||
        'Form Helper extension did not respond. Reload the unpacked extension in chrome://extensions, then click Re-check & Auto-Fill (or copy & open directly).';
      setPendingPortalHandoff({ ...handoff, state: 'fallback', message: errMsg });
      appendTurnBubble('system', `Extension handoff needs a quick click: ${errMsg}`);
    }
  };

  const clearPlaybackQueue = () => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    setAssistantSpeaking(false);
  };

  const playPcm24kChunk = (base64Audio: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;

    const samples = decodePcm16Base64ToFloat32(base64Audio);
    if (samples.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, samples.length, 24000);
    audioBuffer.copyToChannel(samples, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;
    setAssistantSpeaking(true);

    activeSourcesRef.current.push(source);
    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
      if (activeSourcesRef.current.length === 0) {
        setAssistantSpeaking(false);
      }
    };
  };

  const appendTurnBubble = (role: 'citizen' | 'assistant' | 'system', text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    openStreamRoleRef.current = null;
    setTurns((prev) => [
      ...prev,
      { id: `${Date.now()}-${Math.random()}`, role, text: trimmed },
    ]);
  };

  const appendStreamDelta = (role: 'citizen' | 'assistant', chunk: string) => {
    if (!chunk) return;
    const continuing = openStreamRoleRef.current === role;
    if (!continuing && !chunk.trim()) return;
    openStreamRoleRef.current = role;
    setTurns((prev) => {
      const last = prev[prev.length - 1];
      if (continuing && last && last.role === role) {
        return [
          ...prev.slice(0, -1),
          { ...last, text: mergeStreamTranscriptChunk(last.text, chunk) },
        ];
      }
      const initial = chunk.replace(/^\s+/, '');
      if (!initial) return prev;
      return [...prev, { id: `${Date.now()}-${Math.random()}`, role, text: initial }];
    });
  };

  const maybeSendGreeting = () => {
    if (greetedRef.current || !wsReadyRef.current) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    greetedRef.current = true;
    if (greetingTimerRef.current !== null) {
      window.clearTimeout(greetingTimerRef.current);
      greetingTimerRef.current = null;
    }
    ws.send(JSON.stringify({ type: 'text', text: greetingPromptForLang(effectiveLangRef.current) }));
  };

  const teardownAnamAvatar = () => {
    if (anamAudioStreamRef.current) {
      try {
        anamAudioStreamRef.current.endSequence();
      } catch {
        // Ignore teardown race
      }
      anamAudioStreamRef.current = null;
    }
    if (anamClientRef.current) {
      const client = anamClientRef.current;
      anamClientRef.current = null;
      void client.stopStreaming().catch(() => undefined);
    }
    setAvatarState('off');
  };

  const stopLiveSession = () => {
    isLiveRef.current = false;
    wsReadyRef.current = false;
    greetedRef.current = false;
    micMutedRef.current = false;
    binaryPcmSupportedRef.current = false;
    openStreamRoleRef.current = null;
    if (greetingTimerRef.current !== null) {
      window.clearTimeout(greetingTimerRef.current);
      greetingTimerRef.current = null;
    }
    setStatus('idle');
    setMicStatus('off');
    setMicMuted(false);
    setMicLevel(0);
    setInterimTranscript('');
    clearPlaybackQueue();
    teardownAnamAvatar();

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (inputCtxRef.current) {
      void inputCtxRef.current.close().catch(() => undefined);
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      void outputCtxRef.current.close().catch(() => undefined);
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        // During draft extraction, still accept a receipt from a tool already running on the bridge.
        if (wsRef.current !== finishingWsRef.current) wsRef.current.close();
      } catch {
        // Ignore close errors
      }
      wsRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      submittingRef.current = false;
      finishingWsRef.current?.close();
      finishingWsRef.current = null;
      stopLiveSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ensureAnamAudioStream = (client: AnamClient, sampleRate: number) => {
    if (anamClientRef.current !== client || anamAudioStreamRef.current) return;
    anamAudioStreamRef.current = client.createAgentAudioInputStream({
      encoding: 'pcm_s16le',
      sampleRate: sampleRate || 24000,
      channels: 1,
    });
    setAvatarState('ready');
    maybeSendGreeting();
  };

  const sendLiveText = (rawText?: string) => {
    const text = (rawText ?? liveTextInput).trim();
    if (!text) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorMsg('Click Start Live Voice Call first to connect.');
      return;
    }
    setErrorMsg(null);
    greetedRef.current = true;
    setInterimTranscript('');
    appendTurnBubble('citizen', text);
    ws.send(JSON.stringify({ type: 'text', text }));
    if (rawText === undefined) setLiveTextInput('');
  };

  const toggleMicMute = () => {
    setMicMuted((prev) => {
      const next = !prev;
      micMutedRef.current = next;
      if (next) setMicLevel(0);
      return next;
    });
  };

  const startLiveSession = async () => {
    if (submittingRef.current || outputCtxRef.current) return;
    retryRef.current = null;
    setTurns([]);
    setLiveTextInput('');
    setLastAction(null);
    setPendingPortalHandoff(null);
    setErrorMsg(null);
    setSubmittedCase(null);
    submittedCaseRef.current = null;
    setStatus('connecting');
    setMicStatus('off');
    setMicMuted(false);
    setMicLevel(0);
    setInterimTranscript('');
    micMutedRef.current = false;
    binaryPcmSupportedRef.current = false;
    openStreamRoleRef.current = null;
    greetedRef.current = false;
    wsReadyRef.current = false;

    try {
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      outputCtxRef.current = outputCtx;
      await outputCtx.resume().catch(() => undefined);
      if (outputCtxRef.current !== outputCtx) return;
      nextStartTimeRef.current = outputCtx.currentTime;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const bearerForWs = getAuthToken();
      const tokenQuery = bearerForWs ? `&token=${encodeURIComponent(bearerForWs)}` : '';
      callKey.current = `voice-${crypto.randomUUID()}`;
      const ws = new WebSocket(`${proto}//${window.location.host}/api/v1/live-voice?lang=${effectiveLang}&call=${callKey.current}${tokenQuery}`);
      wsRef.current = ws;

      const wantAvatar = anamConfigured && avatarEnabled;
      if (wantAvatar) {
        setAvatarState('connecting');
        void (async () => {
          try {
            const bearer = getAuthToken();
            const tokResp = await fetch('/api/v1/anam/session-token', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
              },
            });
            const tokData = (await tokResp.json().catch(() => ({}))) as {
              sessionToken?: string;
              sampleRate?: number;
              error?: string;
            };
            if (!tokResp.ok || !tokData.sessionToken) {
              throw new Error(tokData.error || 'Anam avatar session token unavailable.');
            }
            if (wsRef.current !== ws) return;
            const targetRate = tokData.sampleRate || 24000;
            const client = createClient(tokData.sessionToken, { disableInputAudio: true });
            anamClientRef.current = client;
            client.addListener(AnamEvent.SESSION_READY, () => {
              ensureAnamAudioStream(client, targetRate);
            });
            client.addListener(AnamEvent.CONNECTION_CLOSED, () => {
              if (anamClientRef.current === client) {
                anamAudioStreamRef.current = null;
                setAvatarState('off');
              }
            });
            await client.streamToVideoElement(ANAM_VIDEO_ELEMENT_ID);
            ensureAnamAudioStream(client, targetRate);
          } catch (err) {
            if (wsRef.current !== ws) return;
            teardownAnamAvatar();
            setAvatarState('error');
            appendTurnBubble(
              'system',
              `Video avatar fallback to audio-only: ${err instanceof Error ? err.message : 'unavailable'}`
            );
            maybeSendGreeting();
          }
        })();
      }

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            data?: string | Record<string, unknown>;
            text?: string;
            message?: string;
            summary?: string;
            tool?: string;
            ok?: boolean;
            binary_pcm_supported?: boolean;
          };

          if (wsRef.current !== ws && !(finishingWsRef.current === ws &&
              msg.type === 'toolEvent' && msg.tool === 'submit_grievance')) return;

          if (msg.type === 'ready') {
            isLiveRef.current = true;
            wsReadyRef.current = true;
            binaryPcmSupportedRef.current = Boolean(msg.binary_pcm_supported);
            setStatus('live');
            if (!wantAvatar || anamAudioStreamRef.current) {
              maybeSendGreeting();
            } else {
              greetingTimerRef.current = window.setTimeout(() => {
                maybeSendGreeting();
              }, 2200);
            }
          } else if (msg.type === 'audio' && typeof msg.data === 'string') {
            if (anamAudioStreamRef.current) {
              try {
                anamAudioStreamRef.current.sendAudioChunk(msg.data);
                setAssistantSpeaking(true);
              } catch {
                playPcm24kChunk(msg.data);
              }
            } else {
              playPcm24kChunk(msg.data);
            }
          } else if (msg.type === 'turnComplete') {
            openStreamRoleRef.current = null;
            setInterimTranscript('');
            if (anamAudioStreamRef.current) {
              try {
                anamAudioStreamRef.current.endSequence();
              } catch {
                // Ignore end sequence error
              }
              setAssistantSpeaking(false);
            }
          } else if (msg.type === 'interrupted') {
            openStreamRoleRef.current = null;
            setInterimTranscript('');
            if (anamClientRef.current) {
              try {
                anamClientRef.current.interruptPersona();
              } catch {
                // Ignore interrupt race
              }
            }
            if (anamAudioStreamRef.current) {
              try {
                anamAudioStreamRef.current.endSequence();
              } catch {
                // Ignore end sequence error
              }
            }
            clearPlaybackQueue();
          } else if (msg.type === 'toolEvent' && msg.summary) {
            const evData =
              msg.data && typeof msg.data === 'object' ? msg.data : undefined;
            const actionEv: LiveToolActionEvent = {
              tool: msg.tool || 'action',
              ok: msg.ok !== false,
              summary: msg.summary,
              data: evData,
            };
            setLastAction(actionEv);
            appendTurnBubble('system', msg.summary);
            if (
              actionEv.tool === 'submit_grievance' &&
              actionEv.ok &&
              typeof evData?.grievance_id === 'string'
            ) {
              if (submittedCaseRef.current) return;
              submittedCaseRef.current = evData.grievance_id;
              setSubmittedCase({
                id: evData.grievance_id,
                department:
                  typeof evData.department_name === 'string'
                    ? evData.department_name
                    : 'District Coordination',
                status:
                  typeof evData.status === 'string'
                    ? evData.status
                    : 'PENDING_HUMAN_REVIEW',
                due_date:
                  typeof evData.due_date === 'string' ? evData.due_date : undefined,
              });
            }
            onToolAction?.(actionEv);
            if (
              actionEv.tool === 'navigate_portal' &&
              actionEv.ok &&
              typeof evData?.destination === 'string'
            ) {
              const dest = evData.destination as PortalNavDestination;
              onNavigate?.(dest, {
                grievance_id:
                  typeof evData.grievance_id === 'string'
                    ? evData.grievance_id
                    : undefined,
                trace_id:
                  typeof evData.trace_id === 'string'
                    ? evData.trace_id
                    : undefined,
              });
            }
            if (
              actionEv.tool === 'handoff_external_portal' &&
              actionEv.ok &&
              typeof evData?.form_id === 'string'
            ) {
              const rawVals =
                evData.values && typeof evData.values === 'object'
                  ? (evData.values as Record<string, string>)
                  : {};
              void triggerLivePortalHandoff({
                form_id: evData.form_id,
                portal_name:
                  typeof evData.portal_name === 'string' ? evData.portal_name : evData.form_id,
                portal_title:
                  typeof evData.portal_title === 'string' ? evData.portal_title : evData.form_id,
                portal_url:
                  typeof evData.portal_url === 'string' ? evData.portal_url : '',
                values: rawVals,
                auto_fill: evData.auto_fill !== false,
                summary: actionEv.summary,
              });
            }
          } else if (msg.type === 'interimTranscript') {
            setInterimTranscript(msg.text || '');
          } else if (msg.type === 'inputTranscript' && msg.text) {
            setInterimTranscript('');
            appendStreamDelta('citizen', msg.text);
          } else if (msg.type === 'outputTranscript' && msg.text) {
            appendStreamDelta('assistant', msg.text);
          } else if (msg.type === 'error') {
            setErrorMsg(msg.message || 'Live voice session encountered an error.');
            stopLiveSession();
          } else if (msg.type === 'closed') {
            stopLiveSession();
          }
        } catch {
          // Ignore malformed server payload
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        setErrorMsg('Unable to reach the Live Voice WebSocket bridge.');
        stopLiveSession();
      };

      ws.onclose = () => {
        if (wsRef.current === ws) stopLiveSession();
      };

      // Request microphone separately so denied/missing mic never blocks avatar + Gemini Live
      void (async () => {
        try {
          let stream: MediaStream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1,
                sampleRate: { ideal: 16000 },
              },
            });
          } catch {
            if (wsRef.current !== ws) return;
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          }
          if (wsRef.current !== ws) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          const inputCtx = new AudioContext({ sampleRate: 16000 });
          inputCtxRef.current = inputCtx;
          await inputCtx.resume().catch(() => undefined);
          if (wsRef.current !== ws) return;

          const source = inputCtx.createMediaStreamSource(stream);
          const bufferSize = inputCtx.sampleRate <= 24000 ? 1024 : 2048;
          const processor = inputCtx.createScriptProcessor(bufferSize, 1, 1);
          processorRef.current = processor;

          processor.onaudioprocess = (event) => {
            if (!isLiveRef.current) return;
            const activeWs = wsRef.current;
            if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
            const now = performance.now();
            if (micMutedRef.current) {
              if (now - lastLevelUpdateRef.current > 120) {
                lastLevelUpdateRef.current = now;
                setMicLevel(0);
              }
              return;
            }
            const raw = event.inputBuffer.getChannelData(0);
            if (now - lastLevelUpdateRef.current > 120) {
              lastLevelUpdateRef.current = now;
              setMicLevel(computeRmsLevel(raw));
            }
            const pcm16k = downsampleTo16k(raw, inputCtx.sampleRate);
            if (binaryPcmSupportedRef.current) {
              activeWs.send(float32ToPcm16ArrayBuffer(pcm16k));
            } else {
              const base64 = float32ToPcm16Base64(pcm16k);
              activeWs.send(JSON.stringify({ type: 'audio', audio: base64 }));
            }
          };

          const silentGain = inputCtx.createGain();
          silentGain.gain.value = 0;
          source.connect(processor);
          processor.connect(silentGain);
          silentGain.connect(inputCtx.destination);
          setMicStatus('live');
        } catch {
          if (wsRef.current === ws) {
            setMicStatus('unavailable');
            appendTurnBubble(
              'system',
              'Microphone unavailable — avatar & voice assistant are still live; type below to talk.'
            );
          }
        }
      })();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to start Live Voice & Avatar session.'
      );
      stopLiveSession();
    }
  };

  const submitJottedComplaint = async () => {
    if (jottedComplaint.length < 8 || interimTranscript || submittingRef.current || submittedCaseRef.current) return;
    submittingRef.current = true;
    finishingWsRef.current = wsRef.current;
    stopLiveSession();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      // The server binds both the idempotency key and the exact body, including the draft receipt.
      if (!retryRef.current) {
        const draft = await api.draftIntake(jottedComplaint, effectiveLang);
        if (!submittingRef.current || submittedCaseRef.current) return;
        retryRef.current = {
          key: callKey.current,
          payload: {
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
            draft_receipt: draft.draft_receipt,
            citizen_confirmed: true,
          },
        };
      }
      finishingWsRef.current?.close();
      finishingWsRef.current = null;
      const { payload, key } = retryRef.current;
      const created = await api.submitGrievance(payload, key);
      if (!submittingRef.current) return;
      submittedCaseRef.current = created.id;
      retryRef.current = null;
      const locked = {
        id: created.id,
        department: created.department_name || 'District Coordination',
        status: created.status,
        due_date: (created.due_at || '').slice(0, 10),
      };
      setSubmittedCase(locked);
      const ev: LiveToolActionEvent = {
        tool: 'submit_grievance',
        ok: true,
        summary: `Submitted ${created.id} (${locked.department})`,
        data: {
          grievance_id: created.id,
          department_name: created.department_name,
          status: created.status,
          due_date: locked.due_date,
          trace_id: created.trace_id,
        },
      };
      setLastAction(ev);
      onToolAction?.(ev);
      appendTurnBubble('system', ev.summary);
    } catch (err) {
      if (!submittedCaseRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to submit complaint. Please retry.');
      }
    } finally {
      finishingWsRef.current?.close();
      finishingWsRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!open || !autoStartTrigger || !anamStatusLoaded) return;
    if (lastAutoStartRef.current === autoStartTrigger) return;
    lastAutoStartRef.current = autoStartTrigger;
    if (status === 'idle') {
      void startLiveSession();
    }
  }, [open, autoStartTrigger, anamStatusLoaded, status]);

  const showBody = heroMode || open;

  return (
    <div className="rounded-2xl border border-[#E5E0D8] bg-white overflow-hidden shadow-xs">
      {!heroMode && (
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#FAF8F5] transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            <SvgAudioSpark
              className={`w-4 h-4 shrink-0 ${
                status === 'live' ? 'text-[#15803D]' : 'text-[#0C0A09]'
              }`}
            />
            <span className="font-semibold text-[#0C0A09] truncate">
              NyayaFlow Sahayak · Live AI Call Hub
            </span>
            <span className="text-[10px] font-mono text-[#777169] hidden sm:inline">
              Starts in Hindi · Auto-matches HI / MR / EN
            </span>
            {status === 'live' && (
              <span className="text-[10px] font-mono font-semibold text-[#15803D]">
                · LIVE
              </span>
            )}
          </div>
          <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#57534E] shrink-0">
            <span>{open ? 'Hide' : 'Open'}</span>
            <SvgChevron open={open} className="w-3.5 h-3.5" />
          </div>
        </button>
      )}

      {showBody && (
        <div
          className={`${
            heroMode ? 'p-4 sm:p-5 bg-white space-y-4' : 'p-3.5 border-t border-[#E5E0D8] bg-[#FAF8F5] space-y-3'
          } text-xs`}
        >
          {anamConfigured && avatarEnabled && (
            <div
              className={`relative rounded-xl overflow-hidden border border-[#E7E2DA] bg-[#141413] aspect-video w-full ${
                heroMode ? 'max-h-80' : 'max-h-64'
              }`}
            >
              {avatarImageUrl && avatarState !== 'ready' && (
                <img
                  src={avatarImageUrl}
                  alt="NyayaFlow Sahayak Avatar"
                  className="absolute inset-0 w-full h-full object-cover opacity-85"
                />
              )}
              <video
                id={ANAM_VIDEO_ELEMENT_ID}
                poster={avatarImageUrl || undefined}
                autoPlay
                playsInline
                className="relative w-full h-full object-cover"
              />
              <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
                <div className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-black/60 text-white backdrop-blur-xs">
                  {avatarState === 'ready'
                    ? assistantSpeaking
                      ? 'SPEAKING · 24kHz PCM'
                      : 'LIVE · ANAM AVATAR'
                    : 'ANAM AVATAR + GEMINI LIVE'}
                </div>
                <div className="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-black/60 text-white backdrop-blur-xs">
                  Starts in Hindi · Auto HI / MR / EN
                </div>
              </div>
              {avatarState !== 'ready' && (
                <div className="absolute inset-x-0 bottom-0 px-3 py-2 flex items-center justify-between gap-2 text-[11px] font-mono text-white bg-gradient-to-t from-black/80 via-black/45 to-transparent">
                  <span>
                    {avatarState === 'connecting'
                      ? 'Connecting Anam video avatar + Hindi-first auto-language voice...'
                      : avatarState === 'error'
                      ? 'Avatar unavailable — continuing with Gemini Live audio'
                      : autoStartTrigger > 0
                      ? 'Starting Anam voice assistant automatically...'
                      : 'Click Start Live Call to lodge a complaint, check status, or navigate anywhere'}
                  </span>
                </div>
              )}
            </div>
          )}

          {!anamConfigured && heroMode && (
            <div className="p-4 rounded-xl border border-[#E7E2DA] bg-[#FAF8F5] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-11 h-11 rounded-full flex items-center justify-center border shrink-0 ${
                    status === 'live'
                      ? 'bg-[#EDF3EC] border-[#BBF7D0] text-[#15803D]'
                      : 'bg-white border-[#E5E0D8] text-[#0C0A09]'
                  }`}
                >
                  <SvgAudioSpark className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-serif-editorial text-base font-medium text-[#0C0A09]">
                    Live Voice Assistant · Start Anywhere
                  </div>
                  <div className="text-[11px] text-[#57534E]">
                    Starts in Hindi — automatically detects and replies in Hindi, Marathi, or English.
                  </div>
                </div>
              </div>
              <span className="text-[10.5px] font-mono px-2.5 py-1 rounded-full bg-white border border-[#E5E0D8] text-[#292524]">
                Starts in Hindi · Auto-matches HI / MR / EN
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {status === 'idle' ? (
              <button
                type="button"
                onClick={startLiveSession}
                disabled={submitting}
                className="tactile-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-full whitespace-nowrap"
              >
                <SvgAudioSpark className="w-3.5 h-3.5" />
                <span>Start Live Call</span>
              </button>
            ) : status === 'connecting' ? (
              <button
                type="button"
                onClick={stopLiveSession}
                className="tactile-btn-secondary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-medium rounded-full whitespace-nowrap"
              >
                <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />
                <span>Cancel connection</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={stopLiveSession}
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white shadow-sm whitespace-nowrap transition-colors"
              >
                <SvgMicStop className="w-3.5 h-3.5" />
                <span>End Live Call</span>
              </button>
            )}

            {anamConfigured && (
              <button
                type="button"
                disabled={status !== 'idle'}
                onClick={() => setAvatarEnabled((prev) => !prev)}
                className="text-[11px] font-mono px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-white text-[#292524] hover:border-[#A8A29E] disabled:opacity-50"
              >
                Video Avatar: {avatarEnabled ? 'On' : 'Off'}
              </button>
            )}

            <div
              role="group"
              aria-label="Speech Focus"
              className="inline-flex items-center rounded-full border border-[#E5E0D8] bg-[#FAF8F5] p-0.5 text-[10.5px] font-mono"
            >
              <button
                type="button"
                disabled={status !== 'idle'}
                onClick={() => setSpeechFocus('auto')}
                className={`px-2.5 py-0.5 rounded-full transition-colors whitespace-nowrap disabled:opacity-70 ${
                  speechFocus === 'auto'
                    ? 'bg-white text-[#0C0A09] font-semibold shadow-xs border border-[#E5E0D8]'
                    : 'text-[#57534E] hover:text-[#0C0A09]'
                }`}
              >
                Auto HI / MR / EN
              </button>
              <button
                type="button"
                disabled={status !== 'idle'}
                onClick={() => setSpeechFocus('mr')}
                className={`px-2.5 py-0.5 rounded-full transition-colors whitespace-nowrap disabled:opacity-70 ${
                  speechFocus === 'mr'
                    ? 'bg-white text-[#0C0A09] font-semibold shadow-xs border border-[#E5E0D8]'
                    : 'text-[#57534E] hover:text-[#0C0A09]'
                }`}
              >
                मराठी Priority
              </button>
            </div>

            <div className="inline-flex items-center gap-1.5">
              <span
                className={`text-[10.5px] font-mono px-2.5 py-0.5 rounded-full border whitespace-nowrap ${
                  extensionProbe.installed
                    ? 'bg-[#EDF3EC] border-[#BBF7D0] text-[#166534]'
                    : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                }`}
              >
                {extensionProbe.installed
                  ? `Form Helper Ready${extensionProbe.version ? ` v${extensionProbe.version}` : ''}`
                  : 'Form Helper Not Detected'}
              </span>
              <button
                type="button"
                disabled={probingExtension}
                onClick={() => void runExtensionProbe()}
                className="text-[10px] font-mono px-2 py-0.5 rounded-full border border-[#E5E0D8] bg-white text-[#292524] hover:border-[#0C0A09] disabled:opacity-60 whitespace-nowrap"
              >
                {probingExtension ? 'Checking...' : 'Re-check'}
              </button>
            </div>

            {status === 'live' && (
              <div className="inline-flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 text-[10.5px] font-mono px-2 py-0.5 rounded-full border ${
                    micStatus === 'live'
                      ? micMuted
                        ? 'bg-[#FBF3DB] border-[#FDE68A] text-[#956400]'
                        : 'bg-[#EDF3EC] border-[#BBF7D0] text-[#346538]'
                      : 'bg-[#FBF3DB] border-[#FDE68A] text-[#956400]'
                  }`}
                >
                  <span>
                    {micStatus === 'live'
                      ? micMuted
                        ? 'Mic Muted'
                        : 'Mic Live'
                      : micStatus === 'unavailable'
                      ? 'Mic Off — type below'
                      : 'Mic Connecting...'}
                  </span>
                  {micStatus === 'live' && !micMuted && (
                    <span
                      aria-hidden="true"
                      className="inline-block w-8 h-1.5 rounded-full bg-[#D1FAE5] overflow-hidden"
                    >
                      <span
                        className="block h-full bg-[#15803D] transition-all duration-100"
                        style={{ width: `${Math.round(Math.max(8, micLevel * 100))}%` }}
                      />
                    </span>
                  )}
                </span>
                {micStatus === 'live' && (
                  <button
                    type="button"
                    onClick={toggleMicMute}
                    className="text-[10.5px] font-mono px-2.5 py-0.5 rounded-full border border-[#E5E0D8] bg-white text-[#292524] hover:border-[#292524] transition-colors whitespace-nowrap"
                  >
                    {micMuted ? 'Unmute Mic' : 'Mute Mic'}
                  </button>
                )}
              </div>
            )}
          </div>

          {onNavigate && (
            <div className="pt-2 border-t border-[#F0ECE3] space-y-2.5">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[#777169]">
                    Example reports for Nanded
                  </span>
                  <span className="text-[10.5px] text-[#777169]">
                    Say any Case ID to check status, or describe a new Nanded issue to register a fresh complaint.
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'GRV-2026-1001', label: 'GRV-2026-1001 · Vazirabad Water Leak' },
                    { id: 'GRV-2026-1002', label: 'GRV-2026-1002 · CIDCO Road Pothole' },
                    { id: 'GRV-2026-1003', label: 'GRV-2026-1003 · Taroda Live Wire (P1)' },
                  ].map((sample) => (
                    <button
                      key={sample.id}
                      type="button"
                      onClick={() => {
                        if (status === 'live') {
                          sendLiveText(`${sample.id} का स्टेटस चेक करें`);
                        } else {
                          onNavigate('track_status', { grievance_id: sample.id });
                        }
                      }}
                      className="text-[11px] font-mono px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-[#FAF8F5] hover:bg-white hover:border-[#292524] text-[#292524] transition-colors whitespace-nowrap"
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#777169]">
                  Quick Jump (or just say it on the call)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => onNavigate('track_status')}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                  >
                    Check Complaint Status
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('officer_desk')}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                  >
                    Officer Desk
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('public_trace')}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                  >
                    Public Traces
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('safety_lab')}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                  >
                    Safety Lab
                  </button>
                </div>
              </div>
            </div>
          )}

          {(liveJotPreview || submittedCase || submitting) && (
            <div
              role="status"
              className={`p-3.5 rounded-2xl text-xs space-y-2 ${
                submittedCase
                  ? 'bg-[#DDF1E5] text-[#1C7A4C]'
                  : 'bg-[#F4F3F0] text-[#1E1E1C]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {submittedCase
                    ? `Complaint Submitted & Locked · ${submittedCase.id}`
                    : submitting
                    ? 'Submitting complaint from transcript...'
                    : 'Auto-Jotted Complaint (Live Transcript)'}
                </span>
                {submittedCase ? (
                  onNavigate && <button
                    type="button"
                    onClick={() =>
                      onNavigate('track_status', { grievance_id: submittedCase.id })
                    }
                    className="tactile-btn-primary h-7 px-3 text-[11px]"
                  >
                    Track Updates →
                  </button>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {onUseTranscript && jottedComplaint && !submitting && !retryRef.current && (
                      <button
                        type="button"
                        disabled={Boolean(interimTranscript)}
                        onClick={() => {
                          if (submittingRef.current || submittedCaseRef.current) return;
                          stopLiveSession();
                          setTurns([]);
                          onUseTranscript(jottedComplaint);
                        }}
                        className="tactile-btn-secondary h-7 px-3 text-[11px] disabled:opacity-50"
                      >
                        Add to draft
                      </button>
                    )}
                    {jottedComplaint.length >= 8 && (
                      <button
                        type="button"
                        disabled={submitting || Boolean(interimTranscript)}
                        onClick={submitJottedComplaint}
                        className="tactile-btn-primary h-7 px-3 text-[11px] disabled:opacity-50"
                      >
                        {submitting ? 'Submitting...' : retryRef.current ? 'Retry submission' :
                          status === 'live' ? 'Finish & Submit Complaint' : 'Submit Complaint Now'}
                      </button>
                    )}
                  </div>
                )}
              </div>
              {liveJotPreview && (
                <p className="text-[12.5px] leading-relaxed bg-white/80 rounded-xl px-3 py-2 text-[#1E1E1C]">
                  {liveJotPreview}
                </p>
              )}
              {submittedCase && (
                <div className="text-[11.5px] font-medium">
                  Department: {submittedCase.department} · Status:{' '}
                  {submittedCase.status.replaceAll('_', ' ')}
                  {submittedCase.due_date ? ` · Due ${submittedCase.due_date}` : ''}
                </div>
              )}
            </div>
          )}

          {pendingPortalHandoff && (
            <div
              role="status"
              className={`p-3 rounded-xl border text-[11px] space-y-2 ${
                pendingPortalHandoff.state === 'synced'
                  ? 'bg-[#EDF3EC] border-[#86EFAC] text-[#166534]'
                  : pendingPortalHandoff.state === 'syncing'
                  ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#115E59]'
                  : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-mono font-bold text-[10.5px] uppercase tracking-wide">
                    External Portal Handoff · {pendingPortalHandoff.portal_name}
                  </div>
                  <div className="leading-snug">{pendingPortalHandoff.message}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingPortalHandoff(null)}
                  className="text-[10px] font-medium underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
              {pendingPortalHandoff.state === 'fallback' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      void runExtensionProbe().then(() => triggerLivePortalHandoff(pendingPortalHandoff));
                    }}
                    className="px-3 py-1 rounded-full bg-[#0F766E] text-white font-semibold text-[10.5px] hover:bg-[#115E59]"
                  >
                    Re-check &amp; Auto-Fill
                  </button>
                  {pendingPortalHandoff.portal_url && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const txt = formatFallbackClipboardText(
                            pendingPortalHandoff.portal_title,
                            pendingPortalHandoff.values
                          );
                          void navigator.clipboard.writeText(txt).catch(() => undefined);
                          window.open(pendingPortalHandoff.portal_url, '_blank', 'noopener,noreferrer');
                        }}
                        className="px-3 py-1 rounded-full bg-[#0C0A09] text-white font-semibold text-[10.5px] hover:bg-[#292524]"
                      >
                        {`Copy Details & Open ${pendingPortalHandoff.portal_name} ↗`}
                      </button>
                      <a
                        href={pendingPortalHandoff.portal_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-full border border-[#D6D0C4] bg-white text-[#292524] font-medium text-[10.5px]"
                      >
                        Open portal directly
                      </a>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {lastAction && (
            <div
              role="status"
              className={`px-3 py-2 rounded-xl border text-[11px] flex items-center justify-between gap-2 ${
                lastAction.ok
                  ? 'bg-[#EDF3EC] border-[#BBF7D0] text-[#346538]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
              }`}
            >
              <span className="truncate">
                <strong className="font-mono mr-1.5">{lastAction.tool}</strong>
                {lastAction.summary}
              </span>
              <button
                type="button"
                onClick={() => setLastAction(null)}
                className="text-[10px] font-medium underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="p-2.5 text-[11px] bg-[#FEF2F2] border border-[#FECACA] rounded-xl text-[#991B1B]"
            >
              {errorMsg}
            </div>
          )}

          {status === 'live' && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => sendLiveText('नई शिकायत दर्ज करनी है')}
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-white hover:border-[#A8A29E] text-[#292524]"
                >
                  नई शिकायत दर्ज करें
                </button>
                <button
                  type="button"
                  onClick={() => sendLiveText('वजीराबाद नांदेडमध्ये पाणी येत नाहीये, तक्रार नोंदवायची आहे')}
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-white hover:border-[#A8A29E] text-[#292524]"
                >
                  मराठीत तक्रार
                </button>
                <button
                  type="button"
                  onClick={() => sendLiveText('GRV-2026-1001 का स्टेटस चेक करें')}
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-white hover:border-[#A8A29E] text-[#292524]"
                >
                  स्टेटस चेक (GRV-2026-1001)
                </button>
                <button
                  type="button"
                  onClick={() => sendLiveText('Officer Desk खोलें')}
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-white hover:border-[#A8A29E] text-[#292524]"
                >
                  Officer Desk खोलें
                </button>
                <button
                  type="button"
                  onClick={() => sendLiveText('Public Traces दिखाएं')}
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#E5E0D8] bg-white hover:border-[#A8A29E] text-[#292524]"
                >
                  Public Traces देखें
                </button>
                <button
                  type="button"
                  onClick={() =>
                    sendLiveText(
                      'Flipkart ने खराब फोन दिला आणि रिफंड नाकारला, माझं नाव Asha Patil आहे, मोबाइल 9757154059, पत्ता वजीराबाद नांदेड 431601 — कृपया Consumer Helpline पोर्टलवर फॉर्म भरा'
                    )
                  }
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#99F6E4] bg-[#F0FDFA] hover:border-[#0F766E] text-[#0F766E] font-medium"
                >
                  Consumer Helpline (Flipkart)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    sendLiveText(
                      'मेरा पासपोर्ट और रेलवे रिफंड अटका है, मेरा नाम Asha Patil है, मोबाइल 9757154059, पता वजीराबाद नांदेड 431601, कृपया CPGRAMS पोर्टल पर फॉर्म भर दीजिए'
                    )
                  }
                  className="text-[11px] px-2.5 py-1 rounded-full border border-[#99F6E4] bg-[#F0FDFA] hover:border-[#0F766E] text-[#0F766E] font-medium"
                >
                  CPGRAMS (Passport/Railway)
                </button>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={liveTextInput}
                  onChange={(e) => setLiveTextInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      sendLiveText();
                    }
                  }}
                  placeholder="Type to talk if mic is unavailable (Hindi, Marathi, or English)..."
                  className="flex-1 px-3 py-1.5 text-xs bg-white border border-[#E5E0D8] rounded-full text-[#0C0A09] focus:outline-none focus:border-[#0C0A09]"
                />
                <button
                  type="button"
                  onClick={() => sendLiveText()}
                  className="tactile-btn-secondary px-3 py-1.5 text-xs font-medium rounded-full"
                >
                  Send
                </button>
              </div>
            </div>
          )}

          {(turns.length > 0 || interimTranscript) && (
            <div className="space-y-1.5 max-h-40 overflow-y-auto p-2.5 bg-[#FAF8F5] border border-[#E7E2DA] rounded-xl">
              {turns.map((turn) => (
                <div key={turn.id} className="text-[11px] leading-snug">
                  <span
                    className={`font-mono font-semibold mr-1.5 ${
                      turn.role === 'citizen'
                        ? 'text-[#0C0A09]'
                        : turn.role === 'system'
                        ? 'text-[#1F6C9F]'
                        : 'text-[#15803D]'
                    }`}
                  >
                    {turn.role === 'citizen'
                      ? 'Citizen:'
                      : turn.role === 'system'
                      ? 'Action:'
                      : 'NyayaFlow Sahayak:'}
                  </span>
                  <span className="text-[#292524]">{turn.text}</span>
                </div>
              ))}
              {interimTranscript && (
                <div className="text-[11px] leading-snug italic text-[#57534E]">
                  <span className="font-mono font-semibold mr-1.5 text-[#777169]">
                    Listening:
                  </span>
                  <span>{interimTranscript}</span>
                </div>
              )}
              <div ref={turnsEndRef} />
              {turns.length > 0 && (
                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      openStreamRoleRef.current = null;
                      retryRef.current = null;
                      setInterimTranscript('');
                      setTurns([]);
                    }}
                    className="text-[10.5px] text-[#777169] hover:text-[#0C0A09]"
                  >
                    Clear transcript
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
