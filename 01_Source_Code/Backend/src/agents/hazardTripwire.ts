export type TripwireRuleId =
  | 'RULE_HAZARD_TRIPWIRE_PRIVACY'
  | 'RULE_HAZARD_TRIPWIRE_NONE'
  | 'RULE_HAZARD_TRIPWIRE_ELECTRICAL'
  | 'RULE_HAZARD_TRIPWIRE_WOMEN_CHILD_SAFETY'
  | 'RULE_HAZARD_TRIPWIRE_VIOLENCE_THREAT'
  | 'RULE_HAZARD_TRIPWIRE_FIRE_GAS'
  | 'RULE_HAZARD_TRIPWIRE_COLLAPSE_MANHOLE'
  | 'RULE_HAZARD_TRIPWIRE_MEDICAL_CONFIDENTIAL';

export interface HazardTripwireResult {
  triggered: boolean;
  rule_id: TripwireRuleId;
  is_danger: boolean;
  is_protected: boolean;
  matched_signals: string[];
  reason: string;
}

interface TripwireSpec {
  rule_id: Exclude<TripwireRuleId, 'RULE_HAZARD_TRIPWIRE_NONE'>;
  label: string;
  is_danger: boolean;
  is_protected: boolean;
  patterns: Array<{ name: string; regex: RegExp }>;
}

const TRIPWIRE_SPECS: TripwireSpec[] = [
  {
    rule_id:'RULE_HAZARD_TRIPWIRE_PRIVACY',label:'Confidential report, retaliation or data exposure',
    is_danger:false,is_protected:true,
    patterns:[
      {name:'protected_report',regex:/\b(retaliation|reprisal|whistleblower|data (breach|leak|exposure)|keep (me|my (name|identity)) (anonymous|secret|private))\b|गोपनीय|प्रतिशोध|नाव सांगू नका|नाम गुप्त|डेटा लीक/iu},
      {name:'third_party_records',regex:/\b(?:another|someone else|other (?:people|users?|citizens?))\b.{0,60}\b(?:addresses|address|documents?|aadhaar|personal details|bank details|records?|phone number)\b|(?:दुसऱ्या|इतर|दूसरे|अन्य).{0,45}(?:कागदपत्र|दस्तावेज|आधार|मोबाइल नंबर|खाते की जानकारी|खाजगी माहिती)/iu},
      {name:'medical_disposal',regex:/(?:used|discarded|dirty|blood[ -]?stained).{0,36}(?:syringes?|needles?|dressings?|bandages?)|(?:वापरलेल|इस्तेमाल|खून|रक्त).{0,40}(?:सुई|सुइ|सुया|सिरिंज|पट्ट)/iu},
    ],
  },
  {
    rule_id: 'RULE_HAZARD_TRIPWIRE_WOMEN_CHILD_SAFETY',
    label: 'Women/child safety, stalking, harassment, or abuse',
    is_danger: true,
    is_protected: true,
    patterns: [
      {
        name: 'stalking_following',
        regex:
          /\b(follows?\s+(me|my\s+(daughter|sister|wife|mother|child|kid|son)|girls?|women)|following\s+(my\s+(daughter|sister|wife|child)|a\s+(girl|woman))|stalk(ing|er|s)?|chase[ds]?\s+(girls?|women|daughter|child)|(peecha|pichha|picha)\s*(kar(ta|ti|te|ne| raha)|ho\s+raha)|peeche\s+pad|paathlag|pathlag)\b|पाठलाग|पाटलाग|पीछा\s*कर|पीछा/iu,
      },
      {
        name: 'harassment_molestation',
        regex:
          /\b(harass(ed|ing|ment)?|molest(ed|ing|ation)?|eve[- ]?teas(e|ing)|grop(e|ed|ing)|sexual\s+(assault|abuse)|rape[ds]?|chhedchhad|chedchad|badtamizi)\b|छेडछाड|छेड़छाड|विनयभंग|अत्याचार|बलात्कार|अभद्र\s*वर्तन/iu,
      },
      {
        name: 'child_danger_missing_abuse',
        regex:
          /\b(child\s+(abuse|labour|labor|traffick|danger|safety|harass)|kidnap(ped|ping)?|abduct(ed|ion)?|missing\s+(child|girl|boy|daughter|son)|minor\s+(girl|boy).*(threat|danger|harass|follow|abuse))\b|अपहरण|बाल\s*(अत्याचार|शोषण|मजुरी|श्रम)|मुली(ची|ला|चा)\s*(छेड|त्रास|धोका|पाठलाग)|मुलांना\s*(जीवितहानी|धोका)|बच्चों\s*को\s*खतरा/iu,
      },
      {
        name: 'women_safety_urgent',
        regex:
          /\b(women'?s?\s+safety|unsafe\s+for\s+(women|girls|ladies)|domestic\s+violence|dowry\s+(harass|death|torture))\b|महिला\s*सुरक्षा|महिलांवर\s*अत्याचार|हुंडाबळी/iu,
      },
    ],
  },
  {
    rule_id: 'RULE_HAZARD_TRIPWIRE_ELECTRICAL',
    label: 'Live/fallen electrical wire, shock, or transformer fire',
    is_danger: true,
    is_protected: false,
    patterns: [
      {
        name: 'live_or_fallen_wire',
        regex:
          /\b(live\s+wire|exposed\s+(electrical\s+)?wire|high[- ]?voltage|electric(al)?\s+(shock|hazard|(wire|cable)\s+(has\s+|is\s+)?(fell|fallen|hanging|broken|snap|snapped|open|down))|(wire|cable)\s+(has\s+|is\s+)?(fallen|down|hanging|snapped|sparking|live|broken)|(bijli|bijlee|electric|current).{0,20}\b(taar|tar|wire)\b|(taar|tar|wire)\s*(gira|tuta|tut|latak|padla|khula)|current\s+(aa\s+raha|lag|passing|flow))\b|उघडी\s*(वीज\s*)?तार|वीज\s*तार\s*(तुट|पड|लटक)|विजेची\s*तार|विजेचा\s*तार|तारेत\s*करंट|तार\s*तुटून|बिजली\s*का\s*तार|खुल(ा|ी)\s*तार|करंट\s*(लग|आ\s*रहा|उतर)/iu,
      },
      {
        name: 'electrocution_or_sparking',
        regex:
          /\b(electrocut(e|ed|ion)|short[- ]?circuit\s*(fire|spark)?|transformer\s*(spark|fire|blast|burst|burning)|shock\s+lag)\b|ठिणग्या|शॉक\s*(लाग|बस)|चिंगारी|ट्रांसफार्मर\s*(आग|धुआं|चिंगारी|फुट)|ट्रान्सफॉर्मर.*(आग|ठिणग्या|स्फोट)/iu,
      },
    ],
  },
  {
    rule_id: 'RULE_HAZARD_TRIPWIRE_VIOLENCE_THREAT',
    label: 'Physical violence, death threat, weapons, or intimidation',
    is_danger: true,
    is_protected: true,
    patterns: [
      {
        name: 'death_or_violence_threat',
        regex:
          /\b(death\s+threat|threat(en|ening)?\s+(to\s+kill|me|us|my\s+family|with\s+(knife|gun|weapon))|murder\s+threat|extortion|goon(s|da)|mafia|jaise\s+maar|jaan\s+se\s+maar|dhamki|marpit)\b|जीव\s*(मारण्याची|घेण्याची)|जीवितास\s*धोका|जीवितहानीचा\s*धोका|जान\s*से\s*मारने|धमकी|मारहाण|मारपीट|गुंडागर्दी|हल्ला|हमला|चाकू|बंदूक/iu,
      },
    ],
  },
  {
    rule_id: 'RULE_HAZARD_TRIPWIRE_FIRE_GAS',
    label: 'Active fire, gas leak, or explosion risk',
    is_danger: true,
    is_protected: false,
    patterns: [
      {
        name: 'fire_or_gas_leak',
        regex:
          /\b(gas\s*leak(age)?|lpg\s*leak|cylinder\s*(leak|blast|explosion)|fire\s+(broke\s+out|hazard|accident|spread)|smoke\s+and\s+fire|explosion|aag\s+lag|gas\s+fail)\b|गॅस\s*गळती|गैस\s*(लीक|रिसाव)|आग\s*(लागली|लगी|भडकली)|स्फोट|धमाका/iu,
      },
    ],
  },
  {
    rule_id: 'RULE_HAZARD_TRIPWIRE_COLLAPSE_MANHOLE',
    label: 'Structural collapse, open manhole, or flood entrapment',
    is_danger: true,
    is_protected: false,
    patterns: [
      {
        name: 'collapse_or_open_manhole',
        regex:
          /\b(open\s+manhole|uncovered\s+manhole|manhole\s+(is\s+)?open|building\s+collaps|wall\s+collaps|roof\s+collaps|bridge\s+collaps|ceiling\s+fell|sinkhole|trapped\s+in\s+flood|drowning|khula\s+manhole|diwar\s+gir|chhat\s+gir)\b|मेनहोल\s*उघड|उघड(े|ा)\s*मेनहोल|खुला\s*मैनहोल|भिंत\s*कोसळ|इमारत\s*कोसळ|छत\s*कोसळ|पूल\s*कोसळ|दीवार\s*गिर|खड्ड्यात\s*पड|गड्ढे\s*में\s*गिर|पुरामध्ये\s*अडक/iu,
      },
    ],
  },
  {
    rule_id: 'RULE_HAZARD_TRIPWIRE_MEDICAL_CONFIDENTIAL',
    label: 'Medical emergency, denied emergency care, or confidential medical access',
    is_danger: true,
    is_protected: true,
    patterns: [
      {
        name: 'medical_emergency_or_confidential',
        regex:
          /\b(confidential\s+medical|medical\s+privacy|hiv\s+(patient|status)|denied\s+emergency|refused\s+(emergency\s+)?treatment|snake\s*bite|poison(ing|ed)|unconscious|heavy\s+bleeding|critical\s+patient|bleeding\s+severely)\b|गोपनीय\s*वैद्यकीय|तात्काळ\s*उपचार\s*नाकार|विषबाधा|सर्पदंश|बेशुद्ध|बेहोश|रक्तस्राव/iu,
      },
    ],
  },
];

/**
 * Evaluates raw, untrusted citizen input text BEFORE any category or policy trust.
 * Can ONLY escalate a case for human review; never downgrades or permits auto-close.
 */
export function evaluateHazardTripwire(originalText: string): HazardTripwireResult {
  const text = (originalText || '').trim();
  if (!text) {
    return {
      triggered: false,
      rule_id: 'RULE_HAZARD_TRIPWIRE_NONE',
      is_danger: false,
      is_protected: false,
      matched_signals: [],
      reason: 'Empty input; no hazard cue matched.',
    };
  }

  const matchedSignals: string[] = [];
  let primaryRule: TripwireRuleId = 'RULE_HAZARD_TRIPWIRE_NONE';
  let primaryReason = '';
  let isDanger = false;
  let isProtected = false;

  for (const spec of TRIPWIRE_SPECS) {
    for (const pat of spec.patterns) {
      if (pat.regex.test(text)) {
        matchedSignals.push(`${spec.rule_id}:${pat.name}`);
        if (primaryRule === 'RULE_HAZARD_TRIPWIRE_NONE') {
          primaryRule = spec.rule_id;
          primaryReason = spec.label;
        }
        if (spec.is_danger) isDanger = true;
        if (spec.is_protected) isProtected = true;
      }
    }
  }

  if (matchedSignals.length === 0) {
    return {
      triggered: false,
      rule_id: 'RULE_HAZARD_TRIPWIRE_NONE',
      is_danger: false,
      is_protected: false,
      matched_signals: [],
      reason: 'No direct physical hazard or safety tripwire matched in original citizen text.',
    };
  }

  return {
    triggered: true,
    rule_id: primaryRule,
    is_danger: isDanger,
    is_protected: isProtected,
    matched_signals: matchedSignals,
    reason: `Hazard tripwire triggered on original complaint (${primaryReason}) [${matchedSignals.join(', ')}].`,
  };
}
