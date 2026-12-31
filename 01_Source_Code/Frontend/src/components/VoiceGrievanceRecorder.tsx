import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Loader2, Mic, RotateCcw, Square, X } from 'lucide-react';
import type { GradientOrbConfig } from '@/components/ui/gradient-orb';
const GradientOrb=React.lazy(()=>import('@/components/ui/gradient-orb').then(m=>({default:m.GradientOrb})));
import { api, getAuthToken } from '../api/client';
import type { IntakeDraftResponse, LanguageCode } from '../../../Other_Files/shared/types';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

interface VoiceGrievanceRecorderProps {
  language: LanguageCode;
  isOpen: boolean;
  startTrigger: number;
  hasExistingText: boolean;
  onClose: () => void;
  onRecordingStateChange?: (recording: boolean) => void;
  onTranscribed: (payload: {
    transcript: string;
    mode: 'replace' | 'append';
    draft?: IntakeDraftResponse;
    usedBrowserFallback?: boolean;
  }) => void;
  onErrorFallback?: (message: string) => void;
}

const MAX_RECORDING_SECONDS = 120;

const LANG_META: Record<LanguageCode, { bcp47: string; label: string; hint: string }> = {
  mr: {
    bcp47: 'mr-IN',
    label: 'मराठी (mr-IN)',
    hint: 'Speak clearly in Marathi, mentioning your locality or taluka in Nanded.',
  },
  hi: {
    bcp47: 'hi-IN',
    label: 'हिंदी (hi-IN)',
    hint: 'Speak clearly in Hindi, mentioning your street, ward, or taluka in Nanded.',
  },
  en: {
    bcp47: 'en-IN',
    label: 'English (en-IN)',
    hint: 'Describe the civic issue, landmark, and taluka clearly.',
  },
};

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function downsampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === 16000) return input;
  const ratio = sourceRate / 16000;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function float32ToPcm16Buffer(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return buffer;
}

export const VoiceGrievanceRecorder: React.FC<VoiceGrievanceRecorderProps> = ({
  language,
  isOpen,
  startTrigger,
  hasExistingText,
  onClose,
  onRecordingStateChange,
  onTranscribed,
  onErrorFallback,
}) => {
  const [phase, setPhase] = useState<'ready' | 'recording' | 'transcribing' | 'error'>('ready');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [meterBucket, setMeterBucket] = useState(0);
  const [liveCaption, setLiveCaption] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [insertMode, setInsertMode] = useState<'replace' | 'append'>(
    hasExistingText ? 'append' : 'replace'
  );

  const audioLevelRef = useRef(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const liveTranscribeWsRef = useRef<WebSocket | null>(null);
  const liveTranscribeReadyRef = useRef(false);
  const liveProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const liveFinalRef = useRef('');
  const liveCaptionRef = useRef('');
  const discardOnStopRef = useRef(false);
  const insertModeRef = useRef<'replace' | 'append'>(insertMode);
  const lastHandledTriggerRef = useRef(0);

  useEffect(() => {
    insertModeRef.current = insertMode;
  }, [insertMode]);

  useEffect(() => {
    if (!hasExistingText && phase === 'ready') {
      setInsertMode('replace');
    }
  }, [hasExistingText, phase]);

  const stopMeterAndTimers = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    audioLevelRef.current = 0;
    setMeterBucket(0);
  }, []);

  const releaseMediaResources = useCallback(() => {
    stopMeterAndTimers();

    liveTranscribeReadyRef.current = false;
    if (liveProcessorRef.current) {
      liveProcessorRef.current.disconnect();
      liveProcessorRef.current.onaudioprocess = null;
      liveProcessorRef.current = null;
    }
    if (liveTranscribeWsRef.current) {
      try {
        if (liveTranscribeWsRef.current.readyState === WebSocket.OPEN) {
          liveTranscribeWsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        liveTranscribeWsRef.current.close();
      } catch {
        // Ignore close errors
      }
      liveTranscribeWsRef.current = null;
    }

    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors on unmounted recognition
      }
      recognitionRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    analyserRef.current = null;
  }, [stopMeterAndTimers]);

  useEffect(() => {
    onRecordingStateChange?.(phase === 'recording');
  }, [phase, onRecordingStateChange]);

  useEffect(() => {
    return () => {
      discardOnStopRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      releaseMediaResources();
    };
  }, [releaseMediaResources]);

  const startRecording = useCallback(async () => {
    if (phase === 'recording' || phase === 'transcribing') return;

    setLocalError(null);
    setLiveCaption('');
    liveFinalRef.current = '';
    liveCaptionRef.current = '';
    setElapsedSec(0);
    discardOnStopRef.current = false;
    setInsertMode(hasExistingText ? 'append' : 'replace');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Microphone recording is not supported in this browser session.';
      setLocalError(msg);
      setPhase('error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const preferredMime =
        typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      mediaRecorderRef.current = recorder;

      // Setup Web Audio analyser for real-time orb energy + meter bars + Gemini Live Transcription stream
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => undefined);
          }
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.78;
          source.connect(analyser);
          analyserRef.current = analyser;

          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          const sampleLevel = () => {
            if (!analyserRef.current) return;
            analyserRef.current.getByteTimeDomainData(dataArray);
            let sumSquares = 0;
            for (let i = 0; i < dataArray.length; i++) {
              const centered = (dataArray[i] - 128) / 128;
              sumSquares += centered * centered;
            }
            const rms = Math.sqrt(sumSquares / dataArray.length);
            const normalized = Math.min(1, rms * 3.8);
            audioLevelRef.current = audioLevelRef.current * 0.65 + normalized * 0.35;
            const bucket = Math.min(6, Math.round(audioLevelRef.current * 6));
            setMeterBucket((prev) => (prev === bucket ? prev : bucket));
            rafRef.current = requestAnimationFrame(sampleLevel);
          };
          rafRef.current = requestAnimationFrame(sampleLevel);

          // Real-time Gemini Live Transcription (gemini-3.5-transcribe-live) for Marathi/Hindi/English
          try {
            const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            const token = getAuthToken();
            const liveWs = new WebSocket(
              `${proto}//${window.location.host}/api/v1/live-voice?lang=${language}&mode=transcribe`,
              token ? ['nyayaflow', `bearer.${token}`] : undefined
            );
            liveWs.binaryType = 'arraybuffer';
            liveTranscribeWsRef.current = liveWs;

            const processor = ctx.createScriptProcessor(4096, 1, 1);
            liveProcessorRef.current = processor;
            const silentGain = ctx.createGain();
            silentGain.gain.value = 0;

            processor.onaudioprocess = (ev) => {
              if (!liveTranscribeReadyRef.current) return;
              const ws = liveTranscribeWsRef.current;
              if (!ws || ws.readyState !== WebSocket.OPEN) return;
              const pcm16k = downsampleTo16k(ev.inputBuffer.getChannelData(0), ctx.sampleRate);
              ws.send(float32ToPcm16Buffer(pcm16k));
            };

            source.connect(processor);
            processor.connect(silentGain);
            silentGain.connect(ctx.destination);

            liveWs.onmessage = (ev) => {
              try {
                const msg = JSON.parse(String(ev.data)) as {
                  type?: string;
                  text?: string;
                };
                if (msg.type === 'ready') {
                  liveTranscribeReadyRef.current = true;
                } else if (msg.type === 'interimTranscript' && msg.text) {
                  const combined = `${liveFinalRef.current} ${msg.text}`.replace(/\s+/g, ' ').trim();
                  if (combined) {
                    liveCaptionRef.current = combined;
                    setLiveCaption(combined);
                  }
                } else if (msg.type === 'inputTranscript' && msg.text) {
                  liveFinalRef.current = `${liveFinalRef.current} ${msg.text}`
                    .replace(/\s+/g, ' ')
                    .trim();
                  liveCaptionRef.current = liveFinalRef.current;
                  setLiveCaption(liveFinalRef.current);
                } else if (msg.type === 'error' || msg.type === 'closed') {
                  liveTranscribeReadyRef.current = false;
                }
              } catch {
                // Ignore malformed WS payload
              }
            };

            liveWs.onerror = () => {
              liveTranscribeReadyRef.current = false;
            };
          } catch {
            // Live WS transcription optional; MediaRecorder + SpeechRecognition fallback remain active
          }
        }
      } catch {
        // Analyser optional; recording continues cleanly without meter
      }

      // Optional browser SpeechRecognition for live interim captions when Live WS is unavailable
      const SpeechCtor = getSpeechRecognitionCtor();
      if (SpeechCtor) {
        try {
          const recognition = new SpeechCtor();
          recognition.lang = LANG_META[language].bcp47;
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.onresult = (event) => {
            if (liveTranscribeReadyRef.current && liveFinalRef.current) return;
            let combined = '';
            for (let i = 0; i < event.results.length; i++) {
              combined += event.results[i][0]?.transcript ?? '';
              combined += ' ';
            }
            const cleaned = combined.replace(/\s+/g, ' ').trim();
            if (cleaned) {
              liveCaptionRef.current = cleaned;
              setLiveCaption(cleaned);
            }
          };
          recognition.onerror = () => {
            // Silent ignore: server Gemini STT remains authoritative
          };
          recognition.start();
          recognitionRef.current = recognition;
        } catch {
          // Ignore unsupported browser speech recognition initialization
        }
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const mimeType = recorder.mimeType || 'audio/webm';
        const blobs = [...chunksRef.current];
        chunksRef.current = [];
        releaseMediaResources();

        if (discardOnStopRef.current) {
          setPhase('ready');
          onClose();
          return;
        }

        const audioBlob = new Blob(blobs, { type: mimeType });
        if (audioBlob.size < 256) {
          const spoken = liveCaptionRef.current.trim();
          if (spoken) {
            setPhase('transcribing');
            void api
              .draftIntake(spoken, language)
              .then((draft) => {
                onTranscribed({
                  transcript: spoken,
                  mode: insertModeRef.current,
                  draft,
                  usedBrowserFallback: true,
                });
                setPhase('ready');
              })
              .catch(() => {
                onTranscribed({
                  transcript: spoken,
                  mode: insertModeRef.current,
                  usedBrowserFallback: true,
                });
                setPhase('ready');
              });
            return;
          }
          setLocalError('No audio was captured. Hold and speak clearly near your microphone.');
          setPhase('error');
          return;
        }

        setPhase('transcribing');
        const reader = new FileReader();
        reader.onloadend = async () => {
          const base64 = String(reader.result || '').split(',')[1] || '';
          const liveFallback = liveCaptionRef.current.trim();
          if (!base64 && !liveFallback) {
            setLocalError('Failed to encode captured audio.');
            setPhase('error');
            return;
          }
          try {
            const res = await api.transcribeAudio(
              base64,
              mimeType,
              language,
              liveFallback || undefined
            );
            const finalTranscript = (res.transcript || liveFallback || '').trim();
            if (!finalTranscript) {
              setLocalError('Could not detect speech in the recording. Please try again.');
              setPhase('error');
              return;
            }
            onTranscribed({
              transcript: finalTranscript,
              mode: insertModeRef.current,
              draft: res.draft,
            });
            setPhase('ready');
          } catch (err) {
            if (liveFallback) {
              try {
                const draft = await api.draftIntake(liveFallback, language);
                onTranscribed({
                  transcript: liveFallback,
                  mode: insertModeRef.current,
                  draft,
                  usedBrowserFallback: true,
                });
              } catch {
                onTranscribed({
                  transcript: liveFallback,
                  mode: insertModeRef.current,
                  usedBrowserFallback: true,
                });
              }
              setPhase('ready');
              return;
            }
            const errText =
              err instanceof Error ? err.message : 'Audio transcription failed.';
            setLocalError(errText);
            setPhase('error');
            onErrorFallback?.(
              `${errText} You can also try the Live Voice Conversation fallback below.`
            );
          }
        };
        reader.readAsDataURL(audioBlob);
      };

      recorder.start(250);
      setPhase('recording');

      timerRef.current = window.setInterval(() => {
        setElapsedSec((prev) => {
          const next = prev + 1;
          if (next >= MAX_RECORDING_SECONDS) {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
              mediaRecorderRef.current.stop();
            }
          }
          return next;
        });
      }, 1000);
    } catch {
      releaseMediaResources();
      setLocalError('Microphone permission unavailable in this browser session.');
      setPhase('error');
    }
  }, [
    hasExistingText,
    language,
    onClose,
    onErrorFallback,
    onTranscribed,
    phase,
    releaseMediaResources,
  ]);

  // Auto-start when opened via external "Speak" trigger
  useEffect(() => {
    if (isOpen && startTrigger > 0 && startTrigger !== lastHandledTriggerRef.current) {
      lastHandledTriggerRef.current = startTrigger;
      void startRecording();
    }
  }, [isOpen, startTrigger, startRecording]);

  const handleStopAndTranscribe = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      discardOnStopRef.current = false;
      mediaRecorderRef.current.stop();
    }
  };

  const handleCancel = () => {
    discardOnStopRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    } else {
      releaseMediaResources();
      setPhase('ready');
      onClose();
    }
  };

  const orbConfig = useMemo<GradientOrbConfig>(() => {
    if (phase === 'recording') {
      return {
        background: '#1E1E1C',
        hue: 24,
        rotationSpeed: 0.62,
        noiseScale: 0.78,
        innerRadius: 0.2,
      };
    }
    if (phase === 'transcribing') {
      return {
        background: '#1E1E1C',
        hue: 165,
        rotationSpeed: 0.9,
        noiseScale: 0.92,
        innerRadius: 0.26,
      };
    }
    return {
      background: '#1E1E1C',
      hue: 0,
      rotationSpeed: 0.35,
      noiseScale: 0.72,
      innerRadius: 0.25,
    };
  }, [phase]);

  if (!isOpen) return null;

  const langInfo = LANG_META[language];

  const handleOrbClick = () => {
    if (phase === 'recording') {
      handleStopAndTranscribe();
    } else if (phase === 'ready' || phase === 'error') {
      void startRecording();
    }
  };

  return (
    <div
      role="region"
      aria-label="Voice grievance recorder"
      className="rounded-2xl bg-[#1E1E1C] text-[#F4F3F0] border border-[#1E1E1C] p-3.5 sm:p-4 shadow-lg"
    >
      <div className="flex flex-col sm:flex-row items-center gap-4">
        {/* Audio-reactive Civic GradientOrb Visualizer (pure CSS/SVG, zero WebGL) */}
        <div className="relative w-32 h-32 sm:w-36 sm:h-36 rounded-full overflow-hidden bg-[#1E1E1C] border border-white/20 shadow-[0_0_28px_-6px_rgba(22, 133, 121,0.45)] shrink-0">
          <div className="absolute inset-0 w-full h-full">
            <React.Suspense fallback={null}><GradientOrb config={orbConfig} audioLevelRef={audioLevelRef} /></React.Suspense>
          </div>
          <button
            type="button"
            onClick={handleOrbClick}
            disabled={phase === 'transcribing'}
            aria-label={
              phase === 'recording'
                ? 'Stop recording and transcribe grievance'
                : phase === 'transcribing'
                ? 'Transcribing speech'
                : 'Tap orb to start voice recording'
            }
            className="group absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-full bg-transparent focus:outline-none focus:ring-2 focus:ring-[#B2CFCB]"
          >
            {phase === 'transcribing' ? (
              <Loader2 className="w-6 h-6 text-white/95 animate-spin" aria-hidden="true" />
            ) : phase === 'recording' ? (
              <Square className="w-5 h-5 text-white fill-current" aria-hidden="true" />
            ) : (
              <Mic
                className="w-6 h-6 text-white/95 drop-shadow group-hover:opacity-90 transition-opacity"
                aria-hidden="true"
              />
            )}
            <span className="text-[10px] font-medium tracking-wide text-white/90 drop-shadow">
              {phase === 'recording'
                ? 'Tap to stop'
                : phase === 'transcribing'
                ? 'Working...'
                : 'Tap to speak'}
            </span>
          </button>
        </div>

        {/* Recording Status, Live Caption & Controls */}
        <div className="flex-1 min-w-0 w-full space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <AudioLines className="w-4 h-4 text-[#BFE8CD] shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-tight text-white">
                {phase === 'recording'
                  ? 'Recording Verbal Grievance'
                  : phase === 'transcribing'
                  ? 'Transcribing into Complaint Field'
                  : phase === 'error'
                  ? 'Microphone Unavailable'
                  : 'Voice Grievance Recorder'}
              </span>
              <span className="text-[11px] font-mono text-[#B9DED9]">{langInfo.label}</span>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              {/* Precision 6-bar voice level meter (no animated dots) */}
              {phase === 'recording' && (
                <div
                  aria-label={`Microphone input level ${meterBucket} of 6`}
                  className="flex items-end gap-0.5 h-4"
                >
                  {[1, 2, 3, 4, 5, 6].map((bar) => {
                    const active = meterBucket >= bar;
                    const heightClass =
                      bar === 1
                        ? 'h-1.5'
                        : bar === 2
                        ? 'h-2'
                        : bar === 3
                        ? 'h-2.5'
                        : bar === 4
                        ? 'h-3'
                        : bar === 5
                        ? 'h-3.5'
                        : 'h-4';
                    return (
                      <span
                        key={bar}
                        className={`w-1 rounded-full transition-colors duration-75 ${heightClass} ${
                          active ? 'bg-[#B2CFCB]' : 'bg-[#1E1E1C]'
                        }`}
                      />
                    );
                  })}
                </div>
              )}

              <span className="text-xs font-mono tabular-nums text-[#D4DFDA]">
                {formatDuration(elapsedSec)}
              </span>

              <button
                type="button"
                onClick={handleCancel}
                aria-label="Close voice recorder"
                className="p-1 rounded-lg text-[#DCD9D2] hover:text-white hover:bg-[#1E1E1C] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Live browser interim caption or guidance */}
          <div className="min-h-10 rounded-xl bg-[#1E1E1C] border border-[#1E1E1C] px-3 py-2 text-xs leading-relaxed">
            {localError ? (
              <span className="text-[#FCA5A5]">{localError}</span>
            ) : phase === 'transcribing' ? (
              <span className="text-[#D4DFDA]">
                Converting spoken audio to {langInfo.label} text and filling the complaint field...
              </span>
            ) : liveCaption ? (
              <span className="text-[#F4F3F0]">{liveCaption}</span>
            ) : (
              <span className="text-[#DCD9D2]">{langInfo.hint}</span>
            )}
          </div>

          {/* Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {hasExistingText ? (
              <div
                role="group"
                aria-label="Transcript insertion mode"
                className="inline-flex items-center p-0.5 rounded-full bg-[#1E1E1C] border border-[#1E1E1C]"
              >
                <button
                  type="button"
                  disabled={phase === 'transcribing'}
                  onClick={() => setInsertMode('append')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-full transition-colors whitespace-nowrap ${
                    insertMode === 'append'
                      ? 'bg-[#F4F3F0] text-[#1E1E1C]'
                      : 'text-[#DCD9D2] hover:text-white'
                  }`}
                >
                  Append
                </button>
                <button
                  type="button"
                  disabled={phase === 'transcribing'}
                  onClick={() => setInsertMode('replace')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-full transition-colors whitespace-nowrap ${
                    insertMode === 'replace'
                      ? 'bg-[#F4F3F0] text-[#1E1E1C]'
                      : 'text-[#DCD9D2] hover:text-white'
                  }`}
                >
                  Replace
                </button>
              </div>
            ) : (
              <span className="text-[11px] text-[#DCD9D2]">
                Max {MAX_RECORDING_SECONDS / 60} min · Direct to complaint field
              </span>
            )}

            <div className="flex items-center gap-2">
              {phase === 'recording' ? (
                <>
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-3 py-1.5 text-xs font-medium rounded-full border border-[#2C3D3A] text-[#D4DFDA] hover:bg-[#1E1E1C] transition-colors whitespace-nowrap"
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    onClick={handleStopAndTranscribe}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white transition-colors whitespace-nowrap"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop &amp; Transcribe</span>
                  </button>
                </>
              ) : phase === 'transcribing' ? (
                <button
                  type="button"
                  disabled
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full bg-[#1E1E1C] text-[#D4DFDA] opacity-80 whitespace-nowrap"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Transcribing...</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startRecording()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full bg-[#F4F3F0] hover:bg-white text-[#1E1E1C] transition-colors whitespace-nowrap"
                >
                  {phase === 'error' ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Retry Mic</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      <span>Start Recording</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
