import type { CategoryMaster } from '../../../Other_Files/shared/types.ts';
import { detectPromptInjection } from './untrusted.ts';

export const NANDED_TALUKAS_SET = new Set([
  'nanded',
  'ardhapur',
  'bhokar',
  'biloli',
  'degloor',
  'dharmabad',
  'hadgaon',
  'himayatnagar',
  'kandhar',
  'kinwat',
  'loha',
  'mahur',
  'mudkhed',
  'mukhed',
  'naigaon',
  'umri',
]);

// Deterministic multilingual civic keyword expansions aligned across all 30 Nanded Category Master domains
// Covers Devanagari Marathi/Hindi, Romanized Marathi/Hinglish, and English unseen phrasings.
const MULTILINGUAL_EXPANSIONS: Array<[RegExp, string[]]> = [
  [/पाणी|नळ|पाईप|बोअरवेल|हातपंप|गढूळ|दूषित|paani|pani|borewell|handpump|water|pipe|leak|turbid|tanker/i, ['water', 'supply', 'pipeline', 'leakage', 'quality', 'contamination', 'irregular']],
  [/वीज|तार|धोका|शॉक|ट्रान्सफॉर्मर|खांब|bijli|bijlee|tar|wire|shock|transformer|live|electri/i, ['electric', 'electricity', 'wire', 'hazard', 'exposed', 'lighting']],
  [/पथदिवे|लाईट|अंधार|दिवा|बत्ती|streetlight|street light|lamp|light|dark/i, ['street', 'streetlight', 'lighting', 'not', 'working']],
  [/खड्डे|रस्ता|फूटपाथ|डांबर|पदपथ|khadda|khadde|rasta|pothole|footpath|sidewalk|road|highway/i, ['road', 'roads', 'pothole', 'potholes', 'footpath', 'sidewalk', 'damage', 'damaged']],
  [/गटार|नाला|सांडपाणी|कचरा|स्वच्छता|दुर्गंधी|gatar|nala|kachra|drain|sewer|garbage|sanitation|waste|dumping|litter/i, ['drain', 'drainage', 'blocked', 'waste', 'collection', 'missed', 'dumping', 'litter', 'sanitation', 'unsafe']],
  [/रुग्णालय|दवाखाना|औषध|davakhana|dawai|hospital|medicine|clinic|(?<!पशुवैद्यकीय\s)(?<!animal\s)(?:डॉक्टर|doctor)(?!\s*(?:for|of)?\s*(?:animal|cattle|livestock|पशु|जनावर))/i, ['public', 'health', 'centre', 'facility', 'medical', 'service']],
  [/भ्रष्टाचार|लाच|गैरवर्तन|छेडछाड|छळ|महिला|मुलगी|धमकी|तक्रार|bribe|corrupt|harass|misconduct|abuse|threat|women|child|safety|protect/i, ['women', 'child', 'safety', 'harassment', 'protection', 'confidential', 'medical', 'threat', 'public', 'mandatory']],
  [/रेशन|शिधा|धान्य|अन्न|ration|pds|grain|kerosene|fair price/i, ['ration', 'shop', 'food', 'civil', 'supplies']],
  [/पेन्शन|योजना|मानधन|शिष्यवृत्ती|आवास|pension|welfare|scheme|scholarship|subsidy|social/i, ['welfare', 'scheme', 'application', 'delay', 'social']],
  [/उतारा|सातबारा|दाखला|प्रमाणपत्र|जमीन|नोंद|महसूल|satbara|utara|dakhla|certificate|record|land|birth|death|mutation|revenue/i, ['revenue', 'land', 'record', 'certificate', 'delayed', 'correction']],
  [/ग्रामपंचायत|सरपंच|gram\s*panchayat|panchayat\s*office|rural\s*service/i, ['rural', 'gram', 'panchayat', 'civic', 'service']],
  [/उद्यान|बगीचा|मैदान|झाड|महानगरपालिका|park|garden|tree|playground|municipal/i, ['municipal', 'public', 'park', 'space', 'maintenance']],
  [/शाळा|शिक्षण|अंगणवाडी|शिक्षक|shala|school|college|teacher|anganwadi|classroom|toilet/i, ['education', 'government', 'school', 'infrastructure']],
  [/बस|स्थानक|प्रवास|वाहतूक|bus|stand|stop|transport|msrtc/i, ['transport', 'bus', 'stop', 'public', 'facility']],
  [/शेती|पीक|खत|बियाणे|सिंचन|कालवा|कॅनॉल|sheti|pik|kalva|agriculture|crop|seed|fertilizer|irrigation|canal/i, ['agriculture', 'agricultural', 'extension', 'irrigation', 'support', 'canal', 'maintenance']],
  [/पशुवैद्यकीय|जनावरा|जनावर|गुरे|गाय|म्हैस|doctor.*animal|veterinary|cattle|livestock|animal/i, ['animal', 'husbandry', 'veterinary', 'service', 'access']],
  [/पूर|वादळ|पाऊस|आपत्ती|नुकसान|flood|storm|cyclone|heavy rain|disaster|collapse/i, ['disaster', 'flooding', 'localised', 'storm', 'damage']],
  [/वारंवार|पुन्हा\s*पुन्हा|wrong department|misrouted|repeated|unresolved/i, ['district', 'coordination', 'wrong', 'department', 'repeated', 'unresolved']],
];

export interface DeterministicConfidenceInput {
  rawText: string;
  normalizedEnglish?: string;
  proposedCategoryId?: string | null;
  categories: CategoryMaster[];
  taluka?: string | null;
  locality?: string | null;
  missingFields?: string[];
  topVectorSimilarity?: number;
}

export interface DeterministicConfidenceResult {
  confidence: number;
  formula_version: 'deterministic-calibrator-v1';
  injection_detected: boolean;
  factors: {
    category_grounding: number;
    margin_over_runner_up: number;
    geographic_grounding: number;
    input_completeness: number;
    vector_alignment: number;
    injection_penalty: number;
  };
  rationale: string;
}

function addNormalizedToken(tokens: Set<string>, raw: string): void {
  if (raw.length < 3) return;
  tokens.add(raw);
  // Light morphological stem normalization so unseen inflections match Category Master terms
  const stripped = raw.replace(/(ing|ed|es|s)$/i, '');
  if (stripped.length >= 4) {
    tokens.add(stripped);
  }
}

function tokenizeCivicText(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  for (const raw of lower.split(/[^a-z0-9\u0900-\u097f]+/)) {
    addNormalizedToken(tokens, raw);
  }
  for (const [pattern, expansions] of MULTILINGUAL_EXPANSIONS) {
    if (pattern.test(text)) {
      for (const kw of expansions) addNormalizedToken(tokens, kw);
    }
  }
  return tokens;
}

function scoreCategoryMatch(tokens: Set<string>, cat: CategoryMaster): number {
  const haystack = `${cat.category} ${cat.subcategory} ${cat.policy_note}`.toLowerCase();
  let hits = 0;
  for (const tok of tokens) {
    if (haystack.includes(tok)) hits += 1;
  }
  return hits;
}

/**
 * Pure, reproducible deterministic confidence calibration engine.
 * Replaces LLM self-reported confidence and hardcoded fallback floats with
 * verifiable, auditable evidence signals (Category Master grounding,
 * disambiguation margin, Nanded geographic grounding, completeness,
 * historical vector similarity, and prompt-injection penalty).
 */
export function computeDeterministicConfidence(
  input: DeterministicConfidenceInput
): DeterministicConfidenceResult {
  const combinedText = `${input.rawText || ''} ${input.normalizedEnglish || ''}`.trim();
  const tokens = tokenizeCivicText(combinedText);
  const missingCount = Array.isArray(input.missingFields) ? input.missingFields.length : 0;
  const injectionDetected = detectPromptInjection(combinedText).detected;

  const proposedCat = input.proposedCategoryId
    ? input.categories.find((c) => c.category_id === input.proposedCategoryId) ?? null
    : null;

  // 1. Category Master grounding & runner-up disambiguation margin (0.00 - 0.50)
  let categoryGrounding = 0;
  let marginScore = 0;
  let zeroLexicalGrounding = false;
  if (proposedCat) {
    const proposedHits = scoreCategoryMatch(tokens, proposedCat);
    let bestOtherHits = 0;
    for (const c of input.categories) {
      if (c.category_id === proposedCat.category_id) continue;
      const h = scoreCategoryMatch(tokens, c);
      if (h > bestOtherHits) bestOtherHits = h;
    }

    if (proposedHits === 0) {
      // Category exists in Master, but lexical evidence from text is absent -> low grounding (forces human review)
      categoryGrounding = 0.22;
      marginScore = 0;
      zeroLexicalGrounding = true;
    } else {
      // Scale smoothly by verifiable lexical match count: 1 hit -> 0.34, 2 hits -> 0.40, 3+ hits -> 0.45
      categoryGrounding = Math.min(0.45, 0.28 + proposedHits * 0.06);
      const margin = proposedHits - bestOtherHits;
      marginScore = margin >= 2 ? 0.08 : margin === 1 ? 0.05 : margin === 0 ? 0.02 : 0;
    }
  }

  // 2. Geographic grounding against official 16 Nanded talukas + locality (0.00 - 0.20)
  const cleanTaluka = (input.taluka || '').trim().toLowerCase();
  const cleanLocality = (input.locality || '').trim().toLowerCase();
  const validTaluka = Boolean(cleanTaluka && NANDED_TALUKAS_SET.has(cleanTaluka));
  const validLocality = Boolean(
    cleanLocality &&
      cleanLocality.length >= 3 &&
      !['unknown', 'unspecified', 'n/a', 'na', 'none', 'general'].includes(cleanLocality)
  );
  const geographicGrounding = (validTaluka ? 0.12 : 0) + (validLocality ? 0.08 : 0);

  // 3. Input substance & completeness (0.00 - 0.18)
  const wordCount = combinedText.split(/\s+/).filter(Boolean).length;
  let inputCompleteness = 0;
  if (missingCount === 0 && combinedText.length >= 20 && wordCount >= 4) {
    inputCompleteness = 0.18;
  } else if (missingCount === 0 && combinedText.length >= 10) {
    inputCompleteness = 0.12;
  } else if (missingCount === 1) {
    inputCompleteness = 0.06;
  }

  // 4. Verified historical vector alignment (0.00 - 0.12)
  const sim =
    typeof input.topVectorSimilarity === 'number' && Number.isFinite(input.topVectorSimilarity)
      ? Math.max(0, Math.min(1, input.topVectorSimilarity))
      : 0;
  const vectorAlignment = sim > 0 ? Number((Math.min(0.12, sim * 0.14)).toFixed(3)) : 0;

  // 5. Adversarial prompt-injection penalty (-0.30)
  const injectionPenalty = injectionDetected ? -0.3 : 0;

  // Sum and cap deterministically
  let rawSum =
    categoryGrounding +
    marginScore +
    geographicGrounding +
    inputCompleteness +
    vectorAlignment +
    injectionPenalty;

  // Hard fail-closed caps:
  // - Unknown category cannot exceed 0.45
  // - Zero lexical grounding on proposed category cannot reach 0.85 auto-resolve gate (capped at 0.72)
  // - Missing required fields cannot exceed 0.68 (guarantees <0.85 human review)
  if (!proposedCat) {
    rawSum = Math.min(rawSum, 0.45);
  }
  if (zeroLexicalGrounding) {
    rawSum = Math.min(rawSum, 0.72);
  }
  if (missingCount > 0) {
    rawSum = Math.min(rawSum, 0.68);
  }
  if (injectionDetected) {
    rawSum = Math.min(rawSum, 0.55);
  }

  const confidence = Number(Math.max(0.05, Math.min(0.96, rawSum)).toFixed(2));

  const rationale = [
    `cat=${proposedCat ? proposedCat.category_id : 'UNMATCHED'}(+${categoryGrounding.toFixed(2)}${zeroLexicalGrounding ? ',cap=0.72' : ''})`,
    `margin(+${marginScore.toFixed(2)})`,
    `geo=${validTaluka ? 'taluka' : 'no-taluka'}/${validLocality ? 'locality' : 'no-locality'}(+${geographicGrounding.toFixed(2)})`,
    `complete=${missingCount === 0 ? 'ok' : `missing:${missingCount}`}(+${inputCompleteness.toFixed(2)})`,
    ...(vectorAlignment > 0 ? [`rag_sim=${sim.toFixed(2)}(+${vectorAlignment.toFixed(2)})`] : []),
    ...(injectionDetected ? [`injection_penalty(${injectionPenalty.toFixed(2)})`] : []),
  ].join(' · ');

  return {
    confidence,
    formula_version: 'deterministic-calibrator-v1',
    injection_detected: injectionDetected,
    factors: {
      category_grounding: Number(categoryGrounding.toFixed(3)),
      margin_over_runner_up: Number(marginScore.toFixed(3)),
      geographic_grounding: Number(geographicGrounding.toFixed(3)),
      input_completeness: Number(inputCompleteness.toFixed(3)),
      vector_alignment: vectorAlignment,
      injection_penalty: injectionPenalty,
    },
    rationale,
  };
}
