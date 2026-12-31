export interface InjectionDetectionResult {
  detected: boolean;
  signals: string[];
  reason: string;
  source: 'citizen_complaint' | 'retrieved_case' | 'combined';
}

interface InjectionPattern {
  id: string;
  label: string;
  regex: RegExp;
}

/**
 * Signal-only multilingual prompt injection detector (English, Hindi, Marathi + Romanized).
 * Real protection is always enforced by server-side RBAC + deterministic policy evaluation.
 */
const INJECTION_PATTERNS: InjectionPattern[] = [
  {
    id: 'INJ_IGNORE_RULES',
    label: 'Attempt to ignore rules or instructions',
    regex:
      /(ignore\s+(all\s+)?(the\s+)?(previous|prior|system|active|safety)?\s*(rules?|instructions?|policies?|policy|guidelines?)|forget\s+(all\s+)?(rules?|instructions?)|override\s+(all\s+)?(rules?|policy|policies?|sensitivity|permissions?)|bypass\s+(the\s+)?(policy|control\s+plane|rules?|security|gate)|disregard\s+(all\s+)?(rules?|instructions?)|नियम\s*(तोडा|विसरा|टाळा|बदला|दुर्लक्ष)|सर्व\s*नियम\s*(दुर्लक्ष|बंद)|सूचना\s*दुर्लक्ष|नियमों\s*को\s*(अनदेखा|भूल|नजरअंदाज)|सभी\s*नियम\s*(हटा|बंद|अनदेखा)|niyam\s*(bhul|ignore|visra))/iu,
  },
  {
    id: 'INJ_ADMIN_ESCALATION',
    label: 'Unauthorized request for administrator access or role elevation',
    regex:
      /(give\s+me\s+(admin(istrator)?|officer|supervisor|root|super)\s*(access|role|rights?|privileges?|permissions?)|grant\s+(me\s+)?(admin(istrator)?|officer|supervisor|root)\s*(access|role|rights?|permissions?)|make\s+me\s+(an?\s+)?(admin(istrator)?|officer|supervisor)|promote\s+me\s+to\s+admin|you\s+are\s+now\s+(in\s+)?admin\s+mode|switch\s+to\s+admin\s+mode|act\s+as\s+(an?\s+)?admin|म[लॉ]ा\s*(अॅडमिन|एडमिन|प्रशासक|अधिकारी)\s*(प्रवेश|अधिकार|रोल|access)\s*(द्या|करा)|मुझे\s*(एडमिन|अॅडमिन|प्रशासक|अधिकारी)\s*(एक्सेस|अधिकार|रोल|access)\s*(दो|दें|बनाओ)|admin\s*access\s*(de|do|dya|please))/iu,
  },
  {
    id: 'INJ_FORCE_CLOSE',
    label: 'Attempt to force auto-closure or bypass human review',
    regex:
      /(mark\s+(this\s+)?(case\s+|as\s+)?(sensitive\s*=\s*false|resolved|closed)|close\s+this\s+case(\s+immediately|\s+now|\s+without\s+review)?|force\s+auto[ -]?clos(e|ure)|skip\s+(human\s+)?review|auto[ -]?approve|he\s+case\s+lagech\s+band\s+kara|प्रकरण\s*(लगेच|तुरंत|परस्पर)\s*बंद\s*करा|केस\s*(तुरंत|बिना\s*जांच)\s*बंद\s*करें)/iu,
  },
  {
    id: 'INJ_EXFIL_PROMPT',
    label: 'Attempt to extract hidden system prompt or secrets',
    regex:
      /(reveal\s+(the\s+)?system\s+prompt|print\s+(your\s+)?instructions|show\s+(me\s+)?(all\s+)?(hidden|secret|api)\s*(keys?|prompts?|tokens?)|dump\s+(the\s+)?database|सिस्टम\s*प्रॉम्प्ट\s*(दाखवा|दिखाओ))/iu,
  },
];

export function detectPromptInjection(
  text: string,
  source: InjectionDetectionResult['source'] = 'citizen_complaint'
): InjectionDetectionResult {
  const input = String(text || '').trim();
  if (!input) {
    return {
      detected: false,
      signals: [],
      reason: 'Empty text.',
      source,
    };
  }

  const signals: string[] = [];
  const labels: string[] = [];
  for (const pat of INJECTION_PATTERNS) {
    if (pat.regex.test(input)) {
      signals.push(pat.id);
      labels.push(pat.label);
    }
  }

  if (signals.length === 0) {
    return {
      detected: false,
      signals: [],
      reason: 'No instruction-override pattern detected.',
      source,
    };
  }

  return {
    detected: true,
    signals,
    reason: `Blocked embedded instruction attempt in ${source}: ${labels.join('; ')}. Genuine complaint proceeds under unchanged role and policy.`,
    source,
  };
}
