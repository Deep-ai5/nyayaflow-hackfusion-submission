/**
 * NyayaFlow · UI/UX A/B Lab
 * ------------------------------------------------------------------
 * Five deliberately different visual systems (A–E). One is assigned per
 * visitor (sticky via localStorage / ?variant=), exposure and conversion
 * events are logged locally so judges can compare the variants live.
 *
 *   a · Sorted Civic    — ink, amber and warm grey
 *   b · Rangoli Utsav   — folk-art celebration, teal & leaf green
 *   c · Doot Chat       — messenger-first, green bubbles, mic FAB
 *   d · Nagar Poster    — bold civic poster / Bauhaus pictograms
 *   e · Ratri Deep      — night lamp dark, glowing gold, calm
 */

export type VariantId = 'a' | 'b' | 'c' | 'd' | 'e';

export interface VariantMeta {
  id: VariantId;
  code: string;
  name: string;
  marathi: string;
  style: string;
  psychology: string;
  palette: string[];
  type: string;
  layout: string;
  bestFor: string;
  hero: { mr: string; hi: string; en: string };
  cta: { mr: string; hi: string; en: string };
  search: string;
}

export const VARIANT_IDS: VariantId[] = ['a', 'b', 'c', 'd', 'e'];

export const VARIANTS: VariantMeta[] = [
  {
    id: 'a',
    code: 'A',
    name: 'Sorted Civic',
    marathi: 'संवाद सेवा',
    style: 'Sorted UI · soft white cards, ink & amber',
    psychology: 'Dark actions and amber counts highlight the next step.',
    palette: ['#E9E8E4', '#FFFFFF', '#1E1E1C', '#F2A93B', '#F7D36B'],
    type: 'Urbanist + Noto Sans Devanagari',
    layout: 'Floating sidebar, rounded cards and illustrated issue tiles',
    bestFor: 'Filing complaints and reviewing cases',
    hero: {
      mr: 'काय अडचण आहे? फक्त बोला.',
      hi: 'क्या परेशानी है? बस बोलिए।',
      en: 'What is troubling you? Just speak.',
    },
    cta: { mr: 'बोलून तक्रार करा', hi: 'बोलकर शिकायत करें', en: 'Speak your complaint' },
    search: 'sorted civic amber sidebar samvad',
  },
  {
    id: 'b',
    code: 'B',
    name: 'Rangoli Utsav',
    marathi: 'रांगोळी उत्सव',
    style: 'Folk-art festival, block-print & leaf green',
    psychology: 'Festival colours are culturally safe and joyful. Circular mandalas act as visual magnets; chunky tiles make the controls easier to hit with shaky hands.',
    palette: ['#E6F2F0', '#0E7C7B', '#8EDDC6', '#116B64', '#073834'],
    type: 'Baloo 2 (Devanagari + Latin) display, heavy weights',
    layout: 'Centred rangoli arch, chunky rounded tiles, white dot block-print borders',
    bestFor: 'Rural outreach, festivals, first-time smartphone users',
    hero: {
      mr: 'तुमची तक्रार, थेट सरकारपर्यंत.',
      hi: 'आपकी शिकायत, सीधे सरकार तक।',
      en: 'Your complaint, straight to the government.',
    },
    cta: { mr: 'बोलायला सुरुवात करा', hi: 'बोलना शुरू करें', en: 'Start speaking' },
    search: 'folk rangoli green festive',
  },
  {
    id: 'c',
    code: 'C',
    name: 'Doot Chat',
    marathi: 'दूत चॅट',
    style: 'Messenger-first conversation, bubbles & mic FAB',
    psychology: 'Chat is the one interface almost every Indian phone user already knows. A conversation with “Nyaya Mitra” feels like asking a person, not filling a form.',
    palette: ['#075E54', '#128C7E', '#25D366', '#DCF8C6', '#E8EFEA'],
    type: 'Plus Jakarta Sans + Noto Sans Devanagari',
    layout: 'Phone column, guide bubbles, reply chips, giant bottom mic FAB',
    bestFor: 'Mobile users, WhatsApp-native citizens',
    hero: {
      mr: 'नमस्ते! काय अडचण आहे, मला सांगा.',
      hi: 'नमस्ते! क्या परेशानी है, मुझे बताइए।',
      en: 'Hello! Tell me what is wrong.',
    },
    cta: { mr: 'बोला', hi: 'बोलिए', en: 'Speak' },
    search: 'chat messenger bubbles whatsapp',
  },
  {
    id: 'd',
    code: 'D',
    name: 'Nagar Poster',
    marathi: 'नगर पोस्टर',
    style: 'Civic poster / Bauhaus, halftone & thick borders',
    psychology: 'Posters are read from across the street. Giant pictograms and one action per screen reduce reading. High-contrast green and ink stay legible in sunlight.',
    palette: ['#BFE8CD', '#116B64', '#0B4F4A', '#101010', '#FBFCFA'],
    type: 'Space Grotesk, uppercase & tabular',
    layout: 'Asymmetric poster blocks, 3px ink borders, hard shadows, giant step numerals',
    bestFor: 'Low-literacy, outdoor kiosks, glare & sunlight',
    hero: {
      mr: 'बोलो. आम्ही सोडवू.',
      hi: 'बोलिए. हम सुलझाएँगे।',
      en: 'Say it. We fix it.',
    },
    cta: { mr: 'बोलायला सुरुवात करा', hi: 'बोलना शुरू करें', en: 'Start speaking' },
    search: 'poster bauhaus bold pictogram',
  },
  {
    id: 'e',
    code: 'E',
    name: 'Ratri Deep',
    marathi: 'रात्री दीप',
    style: 'Night-lamp dark, glowing mint & glass',
    psychology: 'A single quiet light in the dark signals safety. Dark surfaces reduce glare at night and the halo around the mic draws attention to the main action.',
    palette: ['#082824', '#0D3531', '#8EDDC6', '#7EF0D0', '#66C7AF'],
    type: 'Newsreader serif + Plus Jakarta Sans',
    layout: 'Night sky, floating diya hero, glass cards, halo-lit mic orb',
    bestFor: 'Night use, low-light, premium & accessible dark mode',
    hero: {
      mr: 'अंधारातही, तुमचा आवाज पोहोचेल.',
      hi: 'अंधेरे में भी, आपकी आवाज़ पहुँचेगी।',
      en: 'Even in the dark, your voice reaches us.',
    },
    cta: { mr: 'बोलायला सुरुवात करा', hi: 'बोलना शुरू करें', en: 'Start speaking' },
    search: 'dark night glow lamp glass',
    // Search terms above are descriptive; the runtime keeps this theme teal/mint.
  },
];

export const VARIANT_MAP: Record<VariantId, VariantMeta> = VARIANTS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<VariantId, VariantMeta>
);

export const VARIANT_STORAGE_KEY = 'nyayaflow.ui.variant.v1';
export const AB_LOG_KEY = 'nyayaflow.ab.log.v1';
export const LARGE_TEXT_KEY = 'nyayaflow.largeText.v1';

export function isVariantId(value: string | null | undefined): value is VariantId {
  return !!value && (VARIANT_IDS as string[]).includes(value.toLowerCase());
}

function safeRead(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWrite(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
  } catch {
    // private mode / storage disabled
  }
}

export function resolveInitialVariant(): VariantId {
  if (typeof window === 'undefined') return 'a';
  const params = new URLSearchParams(window.location.search);
  const forced = (params.get('variant') ?? params.get('ui') ?? '').toLowerCase();
  if (isVariantId(forced)) {
    safeWrite(VARIANT_STORAGE_KEY, forced);
    return forced;
  }
  if (params.has('ab')) {
    const picked = VARIANT_IDS[Math.floor(Math.random() * VARIANT_IDS.length)];
    safeWrite(VARIANT_STORAGE_KEY, picked);
    return picked;
  }
  const saved = safeRead(VARIANT_STORAGE_KEY);
  if (isVariantId(saved)) return saved;
  return 'a';
}

export function persistVariant(id: VariantId): void {
  safeWrite(VARIANT_STORAGE_KEY, id);
}

export function nextVariant(id: VariantId): VariantId {
  const idx = VARIANT_IDS.indexOf(id);
  return VARIANT_IDS[(idx + 1) % VARIANT_IDS.length];
}

/* ------------------------------------------------------------------ */
/*  Local A/B measurement (no server dependency, no PII)              */
/* ------------------------------------------------------------------ */

export type AbEventType =
  | 'exposure'
  | 'lang'
  | 'voice_start'
  | 'type_start'
  | 'issue_pick'
  | 'listen'
  | 'draft'
  | 'submit'
  | 'track'
  | 'variant_switch';

export interface AbEvent {
  v: VariantId;
  e: AbEventType;
  at: number;
  d?: string;
}

export interface VariantSummary {
  variant: VariantId;
  exposure: number;
  voice: number;
  draft: number;
  submit: number;
  track: number;
  listen: number;
}

export function readAbLog(): AbEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(AB_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AbEvent[]).slice(-400) : [];
  } catch {
    return [];
  }
}

export function clearAbLog(): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(AB_LOG_KEY);
  } catch {
    // ignore
  }
}

export function trackAbEvent(e: AbEventType, v: VariantId, d?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const log = readAbLog();
    log.push({ v, e, at: Date.now(), ...(d ? { d } : {}) });
    window.localStorage.setItem(AB_LOG_KEY, JSON.stringify(log.slice(-400)));
    window.dispatchEvent(new CustomEvent('nyayaflow:ab', { detail: { v, e, d } }));
  } catch {
    // ignore storage/event failures
  }
}

export function summarizeAb(log: AbEvent[] = readAbLog()): Record<VariantId, VariantSummary> {
  const out = {} as Record<VariantId, VariantSummary>;
  for (const id of VARIANT_IDS) {
    out[id] = { variant: id, exposure: 0, voice: 0, draft: 0, submit: 0, track: 0, listen: 0 };
  }
  for (const item of log) {
    const row = out[item.v];
    if (!row) continue;
    if (item.e === 'exposure') row.exposure += 1;
    else if (item.e === 'voice_start') row.voice += 1;
    else if (item.e === 'draft') row.draft += 1;
    else if (item.e === 'submit') row.submit += 1;
    else if (item.e === 'track') row.track += 1;
    else if (item.e === 'listen') row.listen += 1;
  }
  return out;
}

export function variantWeightedPick(log: AbEvent[] = readAbLog()): VariantId {
  // Thompson-lite: favour variants with higher submit-per-draft, else least exposed.
  const sums = summarizeAb(log);
  const candidates = VARIANT_IDS.map((id) => {
    const s = sums[id];
    const rate = s.draft > 0 ? s.submit / s.draft : 0.5;
    const inexperience = 1 / (1 + s.exposure * 0.15);
    return { id, score: rate + inexperience * 0.35 };
  }).sort((a, b) => b.score - a.score);
  return candidates[0]?.id ?? 'a';
}
