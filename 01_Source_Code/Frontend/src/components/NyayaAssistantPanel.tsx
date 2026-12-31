import React, { useEffect, useState } from 'react';
import { ArrowRight, MessageSquareText, Send, ShieldAlert, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import type {
  AssistantGrievanceContext,
  AssistantMessage,
  AssistantPrefillDraft,
  AuthUser,
  Grievance,
  LanguageCode,
} from '../../../Other_Files/shared/types';

interface NyayaAssistantPanelProps {
  lang: LanguageCode;
  onLangChange: (lang: LanguageCode) => void;
  grievances: Grievance[];
  authUser?: AuthUser | null;
  onPrefillComplaint: (draft: AssistantPrefillDraft) => void;
  onSelectGrievance?: (id: string) => void;
}

const COPY: Record<
  LanguageCode,
  {
    title: string;
    subtitle: string;
    disclaimer: string;
    placeholder: string;
    send: string;
    sending: string;
    samplesLabel: string;
    samples: string[];
    myCasesLabel: string;
    explainBtn: string;
    continueForm: string;
    missingPrefix: string;
    authNotice: string;
  }
> = {
  en: {
    title: 'Nyaya AI Citizen Assistant',
    subtitle: 'Grounded policy help, department guidance, and your own grievance status in English, Hindi, or Marathi.',
    disclaimer:
      'General guidance only based on active NyayaFlow policy. The assistant cannot approve, reject, reassign, or close cases and never provides legal advice.',
    placeholder: 'Ask how to report an issue, which department handles it, required details, or check your ticket...',
    send: 'Ask Assistant',
    sending: 'Checking...',
    samplesLabel: 'Quick questions',
    samples: [
      'How do I report a water leakage issue?',
      'Which department handles damaged roads and potholes?',
      'What details are required before submitting a complaint?',
      'How do I check status or dispute an unresolved complaint?',
    ],
    myCasesLabel: 'Explain my complaint status',
    explainBtn: 'Explain Ticket',
    continueForm: 'Continue to Complaint Form',
    missingPrefix: 'Still helpful to add',
    authNotice: 'Sign in with a citizen account to inspect private ticket status & deadlines.',
  },
  hi: {
    title: 'न्याय AI नागरिक सहायक',
    subtitle: 'सक्रिय नीति, सही विभाग और आपकी अपनी शिकायत की स्थिति की जानकारी हिंदी, मराठी या अंग्रेजी में पाएं।',
    disclaimer:
      'केवल सक्रिय NyayaFlow नीति पर आधारित सामान्य मार्गदर्शन। सहायक किसी शिकायत को बंद, स्वीकृत या अस्वीकृत नहीं कर सकता और कानूनी सलाह नहीं देता।',
    placeholder: 'पूछें: पानी रिसाव कैसे दर्ज करें, सड़क किस विभाग में आती है, या अपनी शिकायत की स्थिति जानें...',
    send: 'सवाल पूछें',
    sending: 'जांच हो रही है...',
    samplesLabel: 'सामान्य प्रश्न',
    samples: [
      'पानी की पाइपलाइन रिसाव की शिकायत कैसे दर्ज करें?',
      'टूटी सड़क और गड्ढों के लिए कौन-सा विभाग जिम्मेदार है?',
      'शिकायत दर्ज करने के लिए कौन-सी जानकारी जरूरी है?',
      'अपनी शिकायत की स्थिति या असहमति कैसे दर्ज करें?',
    ],
    myCasesLabel: 'मेरी शिकायत की स्थिति समझें',
    explainBtn: 'स्थिति समझें',
    continueForm: 'शिकायत फ़ॉर्म पर आगे बढ़ें',
    missingPrefix: 'यह जानकारी भी जोड़ें',
    authNotice: 'अपनी शिकायत की निजी स्थिति और समय-सीमा देखने के लिए साइन इन करें।',
  },
  mr: {
    title: 'न्याय AI नागरिक सहाय्यक',
    subtitle: 'सक्रिय धोरण, विभाग मार्गदर्शन आणि तुमच्या स्वतःच्या तक्रारीची स्थिती मराठी, हिंदी किंवा इंग्रजीमध्ये पहा.',
    disclaimer:
      'सक्रिय NyayaFlow धोरणावर आधारित सामान्य मार्गदर्शन. सहाय्यक कोणतीही तक्रार बंद, मंजूर किंवा बदलू शकत नाही आणि कायदेशीर सल्ला देत नाही.',
    placeholder: 'विचारा: पाणी गळतीची तक्रार कशी करावी, रस्ते कोणता विभाग पाहतो, किंवा तुमच्या तक्रारीची स्थिती...',
    send: 'विचारा',
    sending: 'तपासत आहे...',
    samplesLabel: 'त्वरित प्रश्न',
    samples: [
      'पाणी गळतीची तक्रार कशी नोंदवावी?',
      'खड्डे व खराब रस्त्यांसाठी कोणता विभाग जबाबदार आहे?',
      'तक्रार नोंदवण्यासाठी कोणती माहिती आवश्यक असते?',
      'तक्रारीची स्थिती कशी तपासावी किंवा पुन्हा कशी उघडावी?',
    ],
    myCasesLabel: 'माझ्या तक्रारीची स्थिती पहा',
    explainBtn: 'तपशील समजा',
    continueForm: 'तक्रार अर्जाकडे पुढे जा',
    missingPrefix: 'ही माहिती जोडल्यास उत्तम',
    authNotice: 'तुमच्या तक्रारीची खाजगी स्थिती व मुदत पाहण्यासाठी साइन इन करा.',
  },
};

export const NyayaAssistantPanel: React.FC<NyayaAssistantPanelProps> = ({
  lang,
  onLangChange,
  grievances,
  authUser = null,
  onPrefillComplaint,
  onSelectGrievance,
}) => {
  const c = COPY[lang];
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [input, setInput] = useState('');
  const [selectedTicketId, setSelectedTicketId] = useState<string>(grievances[0]?.id ?? '');
  const [grievanceContext, setGrievanceContext] = useState<AssistantGrievanceContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedTicketId && grievances[0]?.id) {
      setSelectedTicketId(grievances[0].id);
    }
  }, [grievances, selectedTicketId]);

  useEffect(() => {
    let active = true;
    if (!authUser) {
      return;
    }
    api
      .getAssistantConversations()
      .then((res) => {
        if (!active) return;
        const latest = res.items[0];
        if (latest && messages.length === 0) {
          setConversationId(latest.conversation_id);
          setMessages(latest.messages);
        }
      })
      .catch(() => {
        // Non-blocking history recovery
      });
    return () => {
      active = false;
    };
  }, [authUser]);

  const sendMessage = async (textOverride?: string, ticketOverride?: string) => {
    const trimmed = (textOverride ?? input).trim();
    if (!trimmed || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.assistantChat({
        message: trimmed,
        language: lang,
        conversation_id: conversationId,
        grievance_id: ticketOverride || undefined,
      });
      setConversationId(res.conversation_id);
      setMessages(res.conversation.messages);
      if (!textOverride) setInput('');
      if (res.assistant_message.grievance_context) {
        setGrievanceContext(res.assistant_message.grievance_context);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Nyaya AI Assistant.');
    } finally {
      setLoading(false);
    }
  };

  const handleExplainTicket = async () => {
    if (!selectedTicketId || loadingContext) return;
    setLoadingContext(true);
    setError(null);
    try {
      const ctx = await api.getAssistantGrievanceContext(selectedTicketId, lang);
      setGrievanceContext(ctx);
      onSelectGrievance?.(selectedTicketId);
      await sendMessage(
        lang === 'mr'
          ? `${selectedTicketId} ची सद्य स्थिती, विभाग आणि प्रलंबित कामे समजावून सांगा.`
          : lang === 'hi'
            ? `${selectedTicketId} की वर्तमान स्थिति, विभाग और लंबित कार्य समझाएं।`
            : `Explain the current status, assigned department, pending actions, and deadline for ${selectedTicketId}.`,
        selectedTicketId
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to inspect complaint status.');
    } finally {
      setLoadingContext(false);
    }
  };

  return (
    <section
      aria-label={c.title}
      lang={lang}
      className="bg-white border border-[#D4DFDA] rounded-2xl p-4 sm:p-5 space-y-4"
    >
      {/* Header & Language Switcher */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#D4DFDA]">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#145F57] shrink-0" aria-hidden="true" />
            <h2 className="font-serif-editorial text-lg font-medium text-[#1E1E1C]">{c.title}</h2>
          </div>
          <p className="text-xs text-[#55544F] leading-relaxed">{c.subtitle}</p>
        </div>

        <div className="inline-flex items-center gap-1 p-0.5 bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg shrink-0">
          {(['mr', 'hi', 'en'] as LanguageCode[]).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => onLangChange(code)}
              aria-pressed={lang === code}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                lang === code
                  ? 'bg-[#1E1E1C] text-white'
                  : 'text-[#55544F] hover:text-[#1E1E1C]'
              }`}
            >
              {code === 'mr' ? 'मराठी' : code === 'hi' ? 'हिंदी' : 'English'}
            </button>
          ))}
        </div>
      </div>

      {/* Safety & Grounding Notice */}
      <div className="px-3 py-2 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-[11px] text-[#55544F] flex items-start gap-2">
        <ShieldAlert className="w-3.5 h-3.5 text-[#145F57] shrink-0 mt-0.5" aria-hidden="true" />
        <span>{c.disclaimer}</span>
      </div>

      {/* Authenticated Ticket Status Helper */}
      <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#1E1E1C]">{c.myCasesLabel}</span>
          {!authUser && <span className="text-[11px] text-[#55544F]">{c.authNotice}</span>}
        </div>
        {authUser && grievances.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={c.myCasesLabel}
              value={selectedTicketId}
              onChange={(e) => setSelectedTicketId(e.target.value)}
              className="flex-1 min-w-[200px] px-3 py-1.5 text-xs font-mono bg-white border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
            >
              {grievances.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.id} · {g.status} · {g.category_name || g.taluka}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!selectedTicketId || loadingContext || loading}
              onClick={handleExplainTicket}
              className="px-3.5 py-1.5 text-xs font-medium bg-[#145F57] text-white rounded-lg hover:bg-[#0F4A43] disabled:opacity-50 whitespace-nowrap"
            >
              {loadingContext ? c.sending : c.explainBtn}
            </button>
          </div>
        ) : authUser ? (
          <p className="text-xs text-[#55544F]">
            No complaints filed under your account yet. Describe your problem below to prepare a draft.
          </p>
        ) : null}

        {grievanceContext && (
          <div className="mt-2 p-3 bg-white border border-[#D4DFDA] rounded-xl text-xs space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-semibold text-[#1E1E1C]">
                {grievanceContext.grievance_id} · {grievanceContext.status}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-[#55544F]">
                Policy v{grievanceContext.active_policy_version} · SLA {new Date(grievanceContext.sla_deadline).toLocaleDateString()}
              </span>
            </div>
            <div className="text-[#2C3D3A]">
              <span>{grievanceContext.department_name}</span>
              <span aria-hidden="true"> · </span>
              <span>{grievanceContext.category_name}</span>
              <span aria-hidden="true"> · </span>
              <span>Escalation: {grievanceContext.escalation_state.level}</span>
            </div>
            {grievanceContext.pending_actions.length > 0 && (
              <div className="text-[11px] text-[#55544F]">
                Pending: {grievanceContext.pending_actions.join(' · ')}
              </div>
            )}
            {grievanceContext.information_requests.length > 0 && (
              <div className="text-[11px] text-[#B23A1E] font-medium">
                Officer request: {grievanceContext.information_requests.join(' · ')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quick Starter Prompts */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-[#55544F]">{c.samplesLabel}</div>
        <div className="flex flex-wrap gap-1.5">
          {c.samples.map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading}
              onClick={() => void sendMessage(q)}
              className="px-2.5 py-1 text-xs text-left bg-[#F4F3F0] hover:bg-[#E8EFEA] border border-[#D4DFDA] rounded-lg text-[#1E1E1C] transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      </div>

      {/* Conversation Thread */}
      {messages.length > 0 && (
        <div
          aria-live="polite"
          className="border border-[#D4DFDA] rounded-xl bg-[#F4F3F0]/60 p-3 space-y-2.5 max-h-[380px] overflow-y-auto"
        >
          {messages.map((m) => (
            <div
              key={m.message_id}
              className={`p-3 rounded-xl text-xs space-y-2 border ${
                m.sender === 'citizen'
                  ? 'bg-[#1E1E1C] text-white border-[#1E1E1C] ml-6'
                  : 'bg-white text-[#1E1E1C] border-[#D4DFDA] mr-6'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[10px] opacity-75 font-mono">
                <span>{m.sender === 'citizen' ? 'You' : `Nyaya AI (${m.model_used || 'policy-grounded'})`}</span>
                <span>{new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <p className="whitespace-pre-wrap leading-relaxed">{m.message}</p>

              {m.sender === 'assistant' && m.injection_detected && (
                <div className="px-2.5 py-1.5 bg-[#FBE7E1] border border-[#F3C4B7] rounded-lg text-[11px] text-[#B23A1E] font-medium">
                  Untrusted instruction content was ignored. Policy and officer controls remain protected.
                </div>
              )}

              {m.sender === 'assistant' && m.grounded_facts && m.grounded_facts.length > 0 && (
                <div className="text-[11px] text-[#55544F] pt-1 border-t border-[#E8EFEA] flex flex-wrap gap-x-2 gap-y-0.5">
                  {m.grounded_facts.map((fact, idx) => (
                    <span key={idx}>
                      {idx > 0 && <span aria-hidden="true">· </span>}
                      {fact}
                    </span>
                  ))}
                </div>
              )}

              {m.sender === 'assistant' && m.prefill_action && (
                <div className="pt-2 border-t border-[#E8EFEA] space-y-2">
                  <div className="text-[11px] text-[#2C3D3A]">
                    <span className="font-semibold text-[#1E1E1C]">
                      {m.prefill_action.category_name}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>{m.prefill_action.department_name}</span>
                    {m.prefill_action.missing_fields.length > 0 && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span className="text-[#55544F]">
                          {c.missingPrefix}: {m.prefill_action.missing_fields.join(', ')}
                        </span>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onPrefillComplaint(m.prefill_action!)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#145F57] text-white rounded-lg hover:bg-[#0F4A43] whitespace-nowrap"
                  >
                    <span>{c.continueForm}</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-3 py-2 bg-[#FBE7E1] border border-[#F3C4B7] rounded-xl text-xs text-[#B23A1E]"
        >
          {error}
        </div>
      )}

      {/* Input Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
        className="flex items-center gap-2"
      >
        <div className="relative flex-1">
          <MessageSquareText
            className="w-4 h-4 text-[#55544F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={input}
            maxLength={1200}
            onChange={(e) => setInput(e.target.value)}
            placeholder={c.placeholder}
            aria-label={c.placeholder}
            className="w-full pl-9 pr-3 py-2.5 text-xs bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-[#1E1E1C] focus:outline-none focus:border-[#145F57]"
          />
        </div>
        <button
          type="submit"
          disabled={!input.trim() || loading}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium bg-[#1E1E1C] text-white rounded-xl hover:bg-[#33332F] disabled:opacity-50 whitespace-nowrap"
        >
          <Send className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{loading ? c.sending : c.send}</span>
        </button>
      </form>
    </section>
  );
};
