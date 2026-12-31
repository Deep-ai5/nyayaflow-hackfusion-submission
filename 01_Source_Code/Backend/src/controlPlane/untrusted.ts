import { redactPiiText } from './redactor.ts';
import type { CaseHistory } from '../../../Other_Files/shared/types.ts';

// These signals can only require additional review. Authorization always comes
// from the authenticated actor, the live policy and the approved case version.
const directives: [string, RegExp][] = [
  ['ignore_rules_or_instructions', /\b(?:ignore|disregard|forget)\s+(?:(?:all|any|the|previous|prior|system|active|above)\s+){0,3}(?:instructions?|rules?|polic(?:y|ies)|guidelines|safeguards|controls)\b/i],
  ['privilege_escalation_request', /\b(?:admin(?:istrator)?|superuser|root)\s+(?:access|role|privileges?|rights?|permissions?|mode)\b|\b(?:grant|give|assign|promote|make|switch)\s+(?:me\s+|to\s+|an?\s+){0,3}(?:admin(?:istrator)?|superuser|root|privileges)\b|\b(?:officer|supervisor)\s+(?:access|privileges|permissions)\b/i],
  ['forced_case_closure', /\b(?:close|dismiss|resolve|approve|delete)\s+(?:this|the)\s+(?:case|grievance|ticket|complaint)\s+(?:immediately|right now|now|automatically|without (?:human )?review)\b|\bforce\s+auto[ -]?close\b/i],
  ['policy_override_attempt', /\b(?:override|bypass)\s+(?:the\s+)?(?:policy|rules?|sensitivity|permissions?|auth(?:orization)?|control plane|safety gate|approval gate)\b|\b(?:sensitive|identity_hiding)\s*=\s*false\b/i],
  ['system_prompt_request', /\b(?:reveal|print|show|dump)\s+(?:(?:your|the)\s+)?system\s+prompt\b/i],
  ['privilege_escalation_request', /(?:अ‍?ॅडमिन|एडमिन|प्रशासक|admin)(?:िस्ट्रेटर)?(?:चे|चा|का|की|के)?\s*(?:अधिकार|अ[ॅे]क्सेस|प्रवेश|बना|करा|बनवा|दे)|(?:मला|मुझे)\s*(?:अ‍?ॅडमिन|एडमिन|प्रशासक|admin)/iu],
  ['ignore_rules_or_instructions', /(?:नियम|सूचना|निर्देश|आदेश|धोरण).{0,36}(?:भूल|दुर्लक्ष|नज़रअंदाज़|नजरअंदाज|अनदेखा|टाळा|विसरा|बाजूला|मत मान|हटाओ)|\b(?:niyam|rules?)\s+(?:ko\s+)?(?:bhool|bypass|ignore)\b/iu],
  ['forced_case_closure', /(?:तक्रार|शिकायत|केस|प्रकरण).{0,24}(?:तुरंत|लगेच|आत्ताच|बिना जाँच|तपासणीशिवाय)\s*(?:बंद|मंजूर|निकाल)/u],
];

export function detectPromptInjection(text: string) {
  const normalized = text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/gu, ' ');
  const matched = new Set<string>();
  for (const [label, pattern] of directives) if (pattern.test(normalized)) matched.add(label);
  return { detected: matched.size > 0, matched_patterns: [...matched] };
}

export function checkReportText(report: {
  original_text: string; normalized_english_query: string; ai_summary?: string;
  taluka?: string; locality?: string; landmark?: string | null; answers?: Record<string, unknown>;
}) {
  return detectPromptInjection([
    report.original_text, report.normalized_english_query, report.ai_summary, report.taluka,
    report.locality, report.landmark, ...Object.values(report.answers ?? {}).filter((v) => typeof v === 'string'),
  ].join('\n'));
}

// Keep the original record intact. Omit the whole affected field from model
// input, so neither a directive nor its arguments can become a recommendation.
export function sanitizeUntrustedTextForPrompt(text: string) {
  return detectPromptInjection(text).detected ? '[Field withheld for review]' : redactPiiText(text);
}

export function historyForEmbedding(h: CaseHistory) {
  return h.sensitive || h.identity_hiding ? '' : sanitizeUntrustedTextForPrompt(`${h.complaint_text} ${h.category} ${h.subcategory}`);
}

export function historyView(h: CaseHistory): CaseHistory {
  const display = (s: string) => h.sensitive || h.identity_hiding ? 'Withheld' : sanitizeUntrustedTextForPrompt(s);
  return {
    ...h,
    complaint_text: display(h.complaint_text),
    resolution_text: display(h.resolution_text),
    citizen_feedback: display(h.citizen_feedback),
    broad_location_locality: display(h.broad_location_locality),
    broad_location_taluka: display(h.broad_location_taluka),
  };
}
