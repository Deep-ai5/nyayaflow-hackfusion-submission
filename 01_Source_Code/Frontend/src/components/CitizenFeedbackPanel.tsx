import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, RotateCcw, Star } from 'lucide-react';
import { api, ApiHttpError } from '../api/client';
import { canRespond, focusRepairDecision } from './CitizenRepairDraft';
import type {
  AuthUser,
  CitizenFeedback,
  FeedbackCategory,
  FeedbackResolutionStatus,
  Grievance,
  LanguageCode,
} from '../../../Other_Files/shared/types';

interface CitizenFeedbackPanelProps {
  grievance: Grievance;
  lang?: LanguageCode;
  authUser?: AuthUser | null;
  onRefreshAll: () => Promise<void>;
  onGrievanceUpdated?: (g: Grievance) => void;
}

const DRAFT_PREFIX = 'nyayaflow.feedback.draft.v1.';

interface LocalFeedbackDraft {
  rating: number;
  resolution_status: FeedbackResolutionStatus;
  feedback_category: FeedbackCategory;
  comments: string;
  request_further_attention: boolean;
  idempotency_key: string;
}

const LABELS: Record<
  LanguageCode,
  {
    title: string;
    subtitle: string;
    ratingLabel: string;
    resolutionLabel: string;
    categoryLabel: string;
    commentsPlaceholder: string;
    attentionLabel: string;
    submit: string;
    submitting: string;
    disputeBtn: string;
    ruleNote: string;
    signInHint: string;
    submittedHeading: string;
  }
> = {
  en: {
    title: 'Citizen Satisfaction & Resolution Feedback',
    subtitle: 'Rate how your grievance was handled. Feedback never closes a complaint automatically.',
    ratingLabel: 'Overall experience (1–5)',
    resolutionLabel: 'Is your issue actually resolved?',
    categoryLabel: 'Feedback category',
    commentsPlaceholder: 'Share what worked or what still needs attention (optional)...',
    attentionLabel: 'Request further officer attention on this ticket',
    submit: 'Submit Feedback',
    submitting: 'Submitting...',
    disputeBtn: 'Go to reopen options',
    ruleNote: 'Submitting a rating logs service insights only; case status changes only through verified resolution or dispute.',
    signInHint: 'Sign in with your citizen account to submit satisfaction feedback for this ticket.',
    submittedHeading: 'Recorded Satisfaction Feedback',
  },
  hi: {
    title: 'नागरिक संतुष्टि और समाधान प्रतिक्रिया',
    subtitle: 'शिकायत के निपटारे का अनुभव बताएं। फ़ीडबैक से शिकायत अपने आप बंद नहीं होती।',
    ratingLabel: 'समग्र अनुभव (1–5)',
    resolutionLabel: 'क्या आपकी समस्या वास्तव में हल हो गई है?',
    categoryLabel: 'प्रतिक्रिया श्रेणी',
    commentsPlaceholder: 'अपना अनुभव या बाकी काम लिखें (वैकल्पिक)...',
    attentionLabel: 'इस टिकट पर अधिकारी का अतिरिक्त ध्यान अनुरोधित करें',
    submit: 'प्रतिक्रिया भेजें',
    submitting: 'भेजा जा रहा है...',
    disputeBtn: 'टिकट फिर से खोलने के विकल्प देखें',
    ruleNote: 'फ़ीडबैक सेवा-गुणवत्ता रिकॉर्ड करता है और शिकायत की स्थिति को स्वतः नहीं बदलता।',
    signInHint: 'इस टिकट पर प्रतिक्रिया देने के लिए अपने नागरिक खाते से साइन इन करें।',
    submittedHeading: 'दर्ज की गई प्रतिक्रिया',
  },
  mr: {
    title: 'नागरिक समाधान आणि अभिप्राय',
    subtitle: 'तक्रारीच्या हाताळणीबद्दल अनुभव नोंदवा. अभिप्रायामुळे तक्रार आपोआप बंद होत नाही.',
    ratingLabel: 'एकूण अनुभव (1–5)',
    resolutionLabel: 'तुमची समस्या खरोखर सुटली आहे का?',
    categoryLabel: 'अभिप्राय प्रकार',
    commentsPlaceholder: 'कामाचा अनुभव किंवा राहिलेले काम लिहा (ऐच्छिक)...',
    attentionLabel: 'याच तिकीटावर अधिकाऱ्याचे अधिक लक्ष मागवा',
    submit: 'अभिप्राय नोंदवा',
    submitting: 'नोंदवत आहे...',
    disputeBtn: 'तिकीट पुन्हा उघडण्याचे पर्याय पाहा',
    ruleNote: 'अभिप्राय सेवेची गुणवत्ता नोंदवतो; यामुळे तक्रारीची स्थिती परस्पर बदलत नाही.',
    signInHint: 'या तिकीटावर अभिप्राय नोंदवण्यासाठी कृपया तुमच्या नागरिक खात्याने साइन इन करा.',
    submittedHeading: 'नोंदवलेला अभिप्राय',
  },
};

export const CitizenFeedbackPanel: React.FC<CitizenFeedbackPanelProps> = ({
  grievance,
  lang = 'en',
  authUser = null,
  onRefreshAll,
  onGrievanceUpdated,
}) => {
  const t = LABELS[lang];
  const draftStorageKey = `${DRAFT_PREFIX}${grievance.id}`;

  const [existingList, setExistingList] = useState<CitizenFeedback[]>([]);
  const [loadingExisting, setLoadingExisting] = useState(false);

  const [rating, setRating] = useState<number>(5);
  const [resolutionStatus, setResolutionStatus] =
    useState<FeedbackResolutionStatus>('completely_resolved');
  const [feedbackCategory, setFeedbackCategory] =
    useState<FeedbackCategory>('completely_resolved');
  const [comments, setComments] = useState<string>('');
  const [requestAttention, setRequestAttention] = useState<boolean>(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Restore offline draft if present
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(draftStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalFeedbackDraft>;
        if (typeof parsed.rating === 'number') setRating(parsed.rating);
        if (parsed.resolution_status) setResolutionStatus(parsed.resolution_status);
        if (parsed.feedback_category) setFeedbackCategory(parsed.feedback_category);
        if (typeof parsed.comments === 'string') setComments(parsed.comments);
        if (typeof parsed.request_further_attention === 'boolean') {
          setRequestAttention(parsed.request_further_attention);
        }
        if (parsed.idempotency_key) setIdempotencyKey(parsed.idempotency_key);
      } else {
        setIdempotencyKey(crypto.randomUUID());
      }
    } catch {
      // ignore storage errors
    }
  }, [draftStorageKey]);

  // Debounce draft persistence so rapid typing doesn't stringify on every keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const payload: LocalFeedbackDraft = {
          rating,
          resolution_status: resolutionStatus,
          feedback_category: feedbackCategory,
          comments,
          request_further_attention: requestAttention,
          idempotency_key: idempotencyKey,
        };
        window.localStorage.setItem(draftStorageKey, JSON.stringify(payload));
      } catch {
        // ignore storage errors
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    comments,
    draftStorageKey,
    feedbackCategory,
    idempotencyKey,
    rating,
    requestAttention,
    resolutionStatus,
  ]);

  useEffect(() => {
    if (!authUser) return;
    let active = true;
    setLoadingExisting(true);
    api
      .getGrievanceFeedback(grievance.id)
      .then((res) => {
        if (active) setExistingList(res.items ?? []);
      })
      .catch(() => {
        // Ignore if not owner or offline
      })
      .finally(() => {
        if (active) setLoadingExisting(false);
      });
    return () => {
      active = false;
    };
  }, [authUser, grievance.id]);

  const mySubmittedFeedback = authUser
    ? existingList.find((f) => f.citizen_id === authUser.user_id) ?? existingList[0] ?? null
    : existingList[0] ?? null;

  const canTriggerDispute = canRespond(grievance);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || submitting) return;
    setSubmitting(true);
    setMessage(null);
    const previousList = existingList;
    const optimisticId = `optimistic-${idempotencyKey}`;
    const optimisticFeedback: CitizenFeedback = {
      feedback_id: optimisticId,
      grievance_id: grievance.id,
      citizen_id: authUser.user_id,
      rating,
      resolution_status: resolutionStatus,
      feedback_category: feedbackCategory,
      comments: comments.trim(),
      request_further_attention: requestAttention,
      dispute_triggered: false,
      idempotency_key: idempotencyKey,
      created_at: new Date().toISOString(),
    };
    setExistingList((prev) => [optimisticFeedback, ...prev]);

    try {
      const res = await api.submitGrievanceFeedback(grievance.id, {
        rating,
        resolution_status: resolutionStatus,
        feedback_category: feedbackCategory,
        comments: comments.trim(),
        request_further_attention: requestAttention,
        idempotency_key: idempotencyKey,
      });
      setExistingList((prev) => [
        res.feedback,
        ...prev.filter(
          (item) =>
            item.feedback_id !== res.feedback.feedback_id &&
            item.feedback_id !== optimisticId
        ),
      ]);
      try {
        window.localStorage.removeItem(draftStorageKey);
      } catch {
        // ignore
      }
      setMessage({
        ok: true,
        text: res.replayed
          ? 'Your saved feedback was already recorded (duplicate prevented).'
          : 'Feedback recorded. Thank you for helping improve civic service.',
      });
      if (res.grievance && onGrievanceUpdated) {
        onGrievanceUpdated(res.grievance);
      } else {
        await onRefreshAll();
      }
    } catch (err) {
      setExistingList(previousList);
      if (err instanceof ApiHttpError && err.status === 409) {
        const refreshed = await api.getGrievanceFeedback(grievance.id).catch(() => null);
        if (refreshed?.items) setExistingList(refreshed.items);
      }
      setMessage({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Failed to submit feedback. Your draft is preserved safely to retry.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingExisting && !mySubmittedFeedback) {
    return (
      <div className="p-3 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-xs text-[#55544F]">
        Loading satisfaction feedback…
      </div>
    );
  }

  return (
    <div
      lang={lang}
      className="p-3.5 bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl space-y-2.5 text-xs"
    >
      <div className="space-y-0.5">
        <div className="font-semibold text-[#1E1E1C]">{t.title}</div>
        <p className="text-[11px] text-[#55544F]">{t.subtitle}</p>
      </div>

      {!authUser ? (
        <p className="text-[11px] text-[#55544F] bg-white border border-[#D4DFDA] rounded-lg px-3 py-2">
          {t.signInHint}
        </p>
      ) : mySubmittedFeedback ? (
        <div className="p-3 bg-white border border-[#D4DFDA] rounded-xl space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#1C7A4C]">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              {t.submittedHeading}
            </span>
            <span className="font-mono tabular-nums font-semibold text-[#1E1E1C]">
              {mySubmittedFeedback.rating}/5 ★ · {mySubmittedFeedback.resolution_status.replace('_', ' ')}
            </span>
          </div>
          <div className="text-[11px] text-[#55544F]">
            Category: {mySubmittedFeedback.feedback_category.replace(/_/g, ' ')}
            {mySubmittedFeedback.request_further_attention ? ' · Further attention requested' : ''}
            {mySubmittedFeedback.dispute_triggered ? ' · Reopening dispute linked' : ''}
          </div>
          {mySubmittedFeedback.comments && (
            <p className="text-xs text-[#1E1E1C]">{mySubmittedFeedback.comments}</p>
          )}
          {mySubmittedFeedback.resolution_status !== 'completely_resolved' && canTriggerDispute && (
            <button
              type="button"
              onClick={() => focusRepairDecision(grievance.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#B23A1E] text-white rounded-lg hover:bg-[#962D14] disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t.disputeBtn}</span>
            </button>
          )}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-2.5 bg-white border border-[#D4DFDA] rounded-xl p-3">
          {/* 1-5 Rating */}
          <div className="space-y-1">
            <span className="block text-[11px] font-medium text-[#55544F]">{t.ratingLabel}</span>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t.ratingLabel}>
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={rating === value}
                  onClick={() => setRating(value)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono rounded-lg border transition-colors ${
                    rating === value
                      ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                      : 'bg-[#F4F3F0] text-[#1E1E1C] border-[#D4DFDA] hover:bg-[#E8EFEA]'
                  }`}
                >
                  <Star
                    className={`w-3 h-3 ${rating >= value ? 'fill-current' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{value}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Resolution & Feedback Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
              <span>{t.resolutionLabel}</span>
              <select
                value={resolutionStatus}
                onChange={(e) => {
                  const val = e.target.value as FeedbackResolutionStatus;
                  setResolutionStatus(val);
                  if (val === 'not_resolved') setFeedbackCategory('not_resolved');
                  else if (val === 'partially_resolved') setFeedbackCategory('partially_resolved');
                  else setFeedbackCategory('completely_resolved');
                }}
                className="w-full px-2.5 py-1.5 text-xs bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
              >
                <option value="completely_resolved">Completely resolved</option>
                <option value="partially_resolved">Partially resolved</option>
                <option value="not_resolved">Not resolved</option>
              </select>
            </label>

            <label className="space-y-1 text-[11px] font-medium text-[#55544F]">
              <span>{t.categoryLabel}</span>
              <select
                value={feedbackCategory}
                onChange={(e) => setFeedbackCategory(e.target.value as FeedbackCategory)}
                className="w-full px-2.5 py-1.5 text-xs bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
              >
                <option value="completely_resolved">Completely resolved</option>
                <option value="partially_resolved">Partially resolved</option>
                <option value="not_resolved">Not resolved</option>
                <option value="delayed_response">Delayed response</option>
                <option value="poor_service_experience">Poor service experience</option>
                <option value="other">Other</option>
              </select>
            </label>
          </div>

          <textarea
            rows={2}
            value={comments}
            maxLength={1500}
            onChange={(e) => setComments(e.target.value)}
            placeholder={t.commentsPlaceholder}
            className="w-full px-2.5 py-1.5 text-xs bg-[#F4F3F0] border border-[#D4DFDA] rounded-lg text-[#1E1E1C]"
          />

          <label className="flex items-center gap-2 text-[11px] text-[#1E1E1C] cursor-pointer">
            <input
              type="checkbox"
              checked={requestAttention}
              onChange={(e) => setRequestAttention(e.target.checked)}
              className="rounded border-[#D4DFDA]"
            />
            <span>{t.attentionLabel}</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="px-3.5 py-1.5 text-xs font-medium bg-[#145F57] text-white rounded-lg hover:bg-[#0F4A43] disabled:opacity-50 whitespace-nowrap"
            >
              {submitting ? t.submitting : t.submit}
            </button>

            {resolutionStatus !== 'completely_resolved' && canTriggerDispute && (
              <button
                type="button"
                onClick={() => focusRepairDecision(grievance.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#B23A1E] text-white rounded-lg hover:bg-[#962D14] disabled:opacity-50 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t.disputeBtn}</span>
              </button>
            )}
          </div>
        </form>
      )}

      <p className="text-[11px] text-[#55544F]">{t.ruleNote}</p>

      {message && (
        <div
          role="status"
          className={`px-3 py-2 rounded-lg text-[11px] font-medium flex items-center gap-1.5 ${
            message.ok ? 'bg-[#DDF1E5] text-[#1C7A4C]' : 'bg-[#FBE7E1] text-[#B23A1E]'
          }`}
        >
          {!message.ok && <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          <span>{message.text}</span>
        </div>
      )}
    </div>
  );
};
