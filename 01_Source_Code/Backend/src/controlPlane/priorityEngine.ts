import type { CategoryMaster, PriorityBand, PriorityBreakdown, PriorityLevel } from '../../../Other_Files/shared/types.ts';

const PRIORITY_TO_SEVERITY: Record<PriorityLevel, number> = {
  CRITICAL: 4.0,
  HIGH: 3.0,
  MEDIUM: 2.0,
  LOW: 1.0,
};

const LEVEL_TO_MIN_BAND: Record<PriorityLevel, PriorityBand> = {
  CRITICAL: 'P1',
  HIGH: 'P2',
  MEDIUM: 'P3',
  LOW: 'P4',
};

const BAND_RANK: Record<PriorityBand, number> = {
  P1: 4,
  P2: 3,
  P3: 2,
  P4: 1,
};

interface CueRule {
  label: string;
  patterns: RegExp[];
}

// JS \b misses Devanagari. Match word starts while allowing inflections such as शाळेजवळ.
const HAZARD_CUE_RULES: CueRule[] = [
  {
    label: 'Water contamination risk',
    patterns: [
      /\b(contaminat\w*|poison\w*|dirty water|sewage|unusual smell|unusual colour|turbid|muddy water|foul smell)\b/i,
      /(?<![\p{L}\p{M}])(?:दुर्गंधी|घाण पाणी|गढूळ|दूषित)/u,
    ],
  },
  {
    label: 'Electrical hazard',
    patterns: [
      /\b(live wire|exposed wire|spark\w*|electrocut\w*|shock|short circuit)\b/i,
      /(?<![\p{L}\p{M}])(?:वीज तार|शॉक|लटकलेली तार|विद्युत तार)/u,
    ],
  },
  {
    label: 'Hospital/school/child impact',
    patterns: [
      /\b(hospital|school|clinic|anganwadi|children|infant)\b/i,
      /(?<![\p{L}\p{M}])(?:शाळा|शाळे|रुग्णालय|दवाखाना|अस्पताल|लहान मुल|अंगणवाडी)/u,
    ],
  },
  {
    label: 'Immediate safety threat',
    patterns: [
      /\b(threat\w*|harass\w*|assault\w*|child|safety|bribe|extortion)\b/i,
      /(?<![\p{L}\p{M}])(?:धमकी|छळ|छेडछाड|सुरक्षा|लाच|भ्रष्टाचार)/u,
    ],
  },
  {
    label: 'Flooding/structural hazard',
    patterns: [
      /\b(flood\w*|collaps\w*|overflow\w*|open manhole|sinkhole)\b/i,
      /(?<![\p{L}\p{M}])(?:पूर(?![\p{L}\p{M}])|पाणी साचले|कोसळ|मॅनहोल)/u,
    ],
  },
];

// A facility mention already raises severity. Population needs independent evidence of wider impact.
const COMMUNITY_CUE_RULES: CueRule[] = [
  {
    label: 'Neighborhood/community-wide impact',
    patterns: [
      /\b((whole|entire) (lane|street|area)|residents|community|multiple families|public toilet|bus stand)\b/i,
      /(?<![\p{L}\p{M}])(?:संपूर्ण गल्ली|सर्व नागरिक|रहिवासी|रहिवाश|वस्ती|नागरिकां|ग्रामस्थ|लोगों|निवासी)/u,
    ],
  },
  {
    label: 'Village/ward/colony scope',
    patterns: [
      /\b(village|ward|colony|mohalla|slum|market)\b/i,
      /(?<![\p{L}\p{M}])(?:गाव|गांव|प्रभाग|बाजारपेठ|मोहल्ला|मुहल्ला|कॉलनी)/u,
    ],
  },
];

export function detectCommunityAndHazardCues(text: string) {
  const input = (text ?? '').replace(/\s+/g, ' ');
  const labels = (rules: CueRule[]) =>
    rules.filter(rule => rule.patterns.some(pattern => pattern.test(input))).map(rule => rule.label);
  const communityCues = labels(COMMUNITY_CUE_RULES);
  return {
    hazardCues: labels(HAZARD_CUE_RULES),
    communityCues,
    isCommunityScope: communityCues.length > 0,
  };
}

export interface PriorityInput {
  text: string;
  urgency: string;
  category: CategoryMaster | null;
  distinctCitizensInIncident: number;
  communityScope?: boolean;
}

export function computePriority(input: PriorityInput): PriorityBreakdown {
  const { text, urgency, category, distinctCitizensInIncident, communityScope = false } = input;
  const defaultPriority: PriorityLevel = category?.default_priority ?? 'MEDIUM';

  // 1. Base Severity S in [1, 4]
  let severity = PRIORITY_TO_SEVERITY[defaultPriority] ?? 2.0;
  const { hazardCues, communityCues, isCommunityScope } = detectCommunityAndHazardCues(text);
  if (hazardCues.length > 0) {
    severity = Math.min(4.0, severity + 1.0);
  }

  // 2. Urgency U in [0, 2]
  const urgNorm = urgency.trim().toLowerCase();
  let urgencyScore = 1.0;
  if (urgNorm === 'immediate' || urgNorm === 'critical') urgencyScore = 2.0;
  else if (urgNorm === 'high') urgencyScore = 1.5;
  else if (urgNorm === 'medium') urgencyScore = 1.0;
  else if (urgNorm === 'low') urgencyScore = 0.5;

  // 3. Affected Population P in [0, 2] using ln(1 + distinct_citizens)
  // Using distinct citizens mathematically prevents spam submissions from 1 citizen inflating priority.
  const distinctCount = Math.max(1, distinctCitizensInIncident);
  const communityBonus = communityScope || isCommunityScope ? 0.35 : 0;
  const populationScore = Math.min(
    2.0,
    Number((0.6 * Math.log(1 + distinctCount) + communityBonus).toFixed(3))
  );

  // Total Score = 0.5*S + 0.3*U + 0.2*P (range ~ 0.75 to 3.0)
  const totalScore = Number(
    (0.5 * severity + 0.3 * urgencyScore + 0.2 * populationScore).toFixed(3)
  );

  let band: PriorityBand = 'P4';
  if (totalScore >= 2.45) band = 'P1';
  else if (totalScore >= 1.95) band = 'P2';
  else if (totalScore >= 1.35) band = 'P3';
  else band = 'P4';

  // Invariant: AI can raise priority above Category Master default, NEVER lower it
  const minBand = LEVEL_TO_MIN_BAND[defaultPriority];
  let floorApplied = false;
  if (BAND_RANK[band] < BAND_RANK[minBand]) {
    band = minBand;
    floorApplied = true;
  }

  const reasons = [
    `Category default ${defaultPriority} -> base severity S=${severity.toFixed(1)}`,
    `Urgency "${urgency || 'Medium'}" -> U=${urgencyScore.toFixed(1)}`,
    `Distinct citizens=${distinctCount} -> log-scaled P=${populationScore.toFixed(2)}`,
  ];
  if (hazardCues.length > 0) {
    reasons.push(`Hazard cues (+1.0 severity): ${hazardCues.join(', ')}`);
  }
  if (communityBonus) {
    reasons.push(
      `Community scope cues (+0.35 population): ${communityCues.join(', ') || 'Explicit community impact'}`
    );
  }
  if (floorApplied) {
    reasons.push(`Category Master priority floor enforced (${minBand})`);
  }

  return {
    severity_score: severity,
    urgency_score: urgencyScore,
    population_score: populationScore,
    total_score: totalScore,
    band,
    distinct_citizens: distinctCount,
    hazard_cues: hazardCues,
    floor_applied: floorApplied,
    reasons,
  };
}
