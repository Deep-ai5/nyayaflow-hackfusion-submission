const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'of', 'to', 'in',
  'for', 'with', 'by', 'from', 'as', 'has', 'have', 'been', 'are', 'was', 'were',
  'be', 'this', 'that', 'it', 'its', 'near', 'around', 'please', 'needs', 'need',
  // Common Marathi & Hindi function/stop words (keep content words)
  'आहे', 'आहेत', 'नाही', 'नाहीत', 'मध्ये', 'मधील', 'आणि', 'किंवा', 'तर', 'पण',
  'येथे', 'येथील', 'परिसरात', 'परिसरातील', 'पासून', 'करून', 'करावी', 'करावे',
  'झाले', 'झाली', 'होत', 'होते', 'येत', 'असून', 'असते', 'असतो', 'कृपया',
  'माझी', 'आमच्या', 'तुमची', 'है', 'हैं', 'नहीं', 'में', 'और', 'या', 'का',
  'की', 'के', 'को', 'से', 'पर', 'हो', 'रहा', 'रही', 'रहे', 'करें', 'यहाँ',
  'वहाँ', 'पास', 'लिए', 'बहुत', 'कुछ', 'गया', 'गई', 'mein', 'aur', 'hai', 'hain',
  'kar', 'raha', 'rahi', 'aa', 'se', 'ko', 'ke', 'ki', 'ka',
]);

interface CanonicalRule {
  exact?: string[];
  prefixes?: string[];
  tokens: string[];
}

/**
 * Cross-lingual Devanagari (Marathi/Hindi) + Hinglish/Marathish + Nanded 16-Taluka
 * canonicalization lexicon. Maps colloquial civic terms into English corpus tokens
 * while preserving the original Devanagari/romanized tokens in tokenize().
 */
const CANONICAL_LEXICON: CanonicalRule[] = [
  // Nanded 16 Talukas (Marathi/Hindi/English variants)
  { prefixes: ['नांदेड'], exact: ['nanded'], tokens: ['nanded'] },
  { prefixes: ['अर्धापूर', 'अर्धापुर'], exact: ['ardhapur'], tokens: ['ardhapur'] },
  { prefixes: ['मुदखेड'], exact: ['mudkhed'], tokens: ['mudkhed'] },
  { prefixes: ['भोकर'], exact: ['bhokar'], tokens: ['bhokar'] },
  { prefixes: ['बिलोली'], exact: ['biloli'], tokens: ['biloli'] },
  { prefixes: ['देगलूर', 'देगलुर'], exact: ['degloor'], tokens: ['degloor'] },
  { prefixes: ['कंधार'], exact: ['kandhar'], tokens: ['kandhar'] },
  { prefixes: ['लोहा'], exact: ['loha'], tokens: ['loha'] },
  { prefixes: ['नायगाव', 'नायगांव'], exact: ['naigaon'], tokens: ['naigaon'] },
  { prefixes: ['हदगाव', 'हदगांव'], exact: ['hadgaon'], tokens: ['hadgaon'] },
  { prefixes: ['किनवट'], exact: ['kinwat'], tokens: ['kinwat'] },
  { prefixes: ['माहूर', 'माहुर'], exact: ['mahur'], tokens: ['mahur'] },
  { prefixes: ['धर्माबाद'], exact: ['dharmabad'], tokens: ['dharmabad'] },
  { prefixes: ['उमरी'], exact: ['umri'], tokens: ['umri'] },
  { prefixes: ['हिमायतनगर'], exact: ['himayatnagar'], tokens: ['himayatnagar'] },
  { prefixes: ['मुखेड'], exact: ['mukhed'], tokens: ['mukhed'] },

  // Major Nanded localities & spelling variants
  { prefixes: ['वजिराबाद', 'वजीराबाद'], exact: ['vazirabad', 'wazirabad'], tokens: ['vazirabad', 'wazirabad', 'nanded'] },
  { prefixes: ['सिडको'], exact: ['cidco'], tokens: ['cidco', 'nanded'] },
  { prefixes: ['शिवाजी'], exact: ['shivaji'], tokens: ['shivaji', 'nanded'] },
  { prefixes: ['इतवारा'], exact: ['itwara'], tokens: ['itwara', 'nanded'] },
  { prefixes: ['पिंपरखेड'], exact: ['pimparkhed'], tokens: ['pimparkhed', 'hadgaon'] },
  { prefixes: ['इस्लापूर', 'इस्लापुर'], exact: ['islapur'], tokens: ['islapur', 'kinwat'] },
  { prefixes: ['पाथराड'], exact: ['pathrad'], tokens: ['pathrad', 'himayatnagar'] },
  { prefixes: ['सोनखेड'], exact: ['sonkhed'], tokens: ['sonkhed', 'loha'] },
  { prefixes: ['तरोडा'], exact: ['taroda'], tokens: ['taroda', 'nanded'] },
  { prefixes: ['बाहादरपुरा'], exact: ['bahadarpura'], tokens: ['bahadarpura', 'kandhar'] },
  { prefixes: ['करखेली'], exact: ['karkheli'], tokens: ['karkheli', 'dharmabad'] },
  { prefixes: ['तामसा'], exact: ['tamsa'], tokens: ['tamsa', 'hadgaon'] },
  { prefixes: ['थारा'], exact: ['thara'], tokens: ['thara', 'bhokar'] },
  { prefixes: ['जाम्ब', 'जांब'], exact: ['jamb'], tokens: ['jamb', 'mukhed'] },
  { prefixes: ['नरसी'], exact: ['narsi'], tokens: ['narsi', 'naigaon'] },
  { prefixes: ['वाज', 'वाई'], exact: ['wai'], tokens: ['wai', 'mahur'] },
  { prefixes: ['बाजारपेठ', 'बाजार'], exact: ['market'], tokens: ['market'] },

  // Water quality & pipeline / supply (C003, C004, C005)
  { prefixes: ['पाण', 'पानी', 'जलवाहिनी'], exact: ['paani', 'pani', 'water'], tokens: ['water', 'supply'] },
  { prefixes: ['पाईप', 'पाइप', 'जलवाहिनी', 'नळ', 'नल'], exact: ['pipe', 'pipeline', 'nal'], tokens: ['pipeline', 'pipe', 'water', 'supply'] },
  { prefixes: ['फुटल', 'गळत', 'गळती', 'लीक', 'रिसाव'], exact: ['leak', 'leaking', 'leakage', 'footli', 'burst'], tokens: ['leakage', 'leaking', 'pipeline', 'damaged'] },
  { prefixes: ['गढूळ', 'गढुळ', 'दूषित', 'दुषित', 'दुर्गंध', 'मटमैला', 'बदबू'], exact: ['turbid', 'contaminated', 'muddy', 'gadul', 'gadhul', 'dushit'], tokens: ['turbid', 'contaminated', 'quality', 'unusual', 'colour'] },
  { prefixes: ['अनियमित', 'टंचाई', 'दबाव', 'कमी'], exact: ['irregular'], tokens: ['irregular', 'supply', 'water'] },
  { prefixes: ['गंदा', 'घाण'], exact: ['ganda', 'dirty'], tokens: ['dirty', 'contaminated', 'stagnating'] },

  // Streetlights & electrical hazard (C009, C010)
  { prefixes: ['पथदिव', 'पथदीप', 'लाईट', 'लाइट', 'बत्ती', 'बल्ब', 'दिवे', 'दिवा', 'खांब', 'खंबा'], exact: ['pathdive', 'light', 'lights', 'lamp', 'lamps', 'batti', 'streetlight', 'streetlights'], tokens: ['streetlight', 'streetlights', 'street', 'light', 'lamp', 'electricity'] },
  { prefixes: ['अंधार', 'अंधेरा', 'बंद'], exact: ['andhar', 'darkness', 'off', 'switched'], tokens: ['switched', 'off', 'darkness', 'streetlight'] },
  { prefixes: ['वीज', 'विजे', 'विद्युत', 'बिजल', 'करंट', 'शॉक', 'ठिणग', 'ट्रान्सफॉर्मर'], exact: ['vij', 'bijli', 'bijali', 'electric', 'electrical', 'shock', 'karant'], tokens: ['electrical', 'electric', 'electricity', 'hazard'] },
  { prefixes: ['तार', 'केबल'], exact: ['taar', 'wire', 'wires', 'cable'], tokens: ['cable', 'wire', 'electrical', 'hazard'] },
  { prefixes: ['उघड', 'खुल', 'लटक', 'धोक', 'खतर'], exact: ['exposed', 'hanging', 'open', 'dhoka', 'khatra'], tokens: ['exposed', 'hanging', 'hazard', 'public'] },

  // Drainage, flooding & storm (C008, C027)
  { prefixes: ['नाला', 'नाली', 'नाल्', 'गटार', 'सांडपाणी', 'निकासी'], exact: ['nala', 'nali', 'gatar', 'drain', 'drains', 'drainage', 'sewage'], tokens: ['drain', 'drainage', 'roadside', 'sewage'] },
  { prefixes: ['तुंब', 'चोक', 'जाम', 'भर'], exact: ['choked', 'blocked', 'jam', 'stagnating'], tokens: ['blocked', 'stagnating', 'overflowing'] },
  { prefixes: ['पूर', 'पाऊस', 'अतिवृष्टी', 'वादळ', 'बारिश', 'बाढ़', 'जलभराव', 'साच'], exact: ['flood', 'flooding', 'waterlogging', 'storm', 'rain', 'poor', 'paus', 'badh'], tokens: ['flooding', 'waterlogging', 'storm', 'rain', 'heavy', 'damage', 'disaster'] },

  // Sanitation, waste & toilets (C006, C007, C012)
  { prefixes: ['कचरा', 'कचऱ्या', 'कचरागाडी', 'कूड़ा', 'ढिग', 'संकलन', 'घंटागाडी'], exact: ['kachra', 'kuda', 'ghantagadi', 'garbage', 'waste', 'litter', 'dumping'], tokens: ['garbage', 'waste', 'litter', 'dumping', 'collection', 'sanitation'] },
  { prefixes: ['शौचालय', 'संडास', 'टॉयलेट', 'स्वच्छत', 'अस्वच्छ', 'मुतारी'], exact: ['toilet', 'shauchalay', 'sanitation'], tokens: ['toilet', 'sanitation', 'public', 'cleaned', 'unsafe'] },

  // Roads & footpaths (C001, C002)
  { prefixes: ['खड्ड', 'गड्ढ'], exact: ['pothole', 'potholes', 'khadda', 'khadde', 'gaddha'], tokens: ['pothole', 'potholes', 'road', 'roads', 'damaged'] },
  { prefixes: ['रस्त', 'सड़क', 'सडक', 'मार्ग', 'डांबर'], exact: ['rasta', 'sadak', 'road', 'roads', 'street'], tokens: ['road', 'roads', 'damaged', 'potholes'] },
  { prefixes: ['पदपथ', 'फूटपाथ', 'फुटपाथ', 'पायवाट'], exact: ['footpath', 'sidewalk'], tokens: ['footpath', 'sidewalk', 'pedestrians', 'broken'] },

  // Public health, hospital, corruption/bribe (C011, C030)
  { prefixes: ['रुग्णाल', 'दवाखान', 'अस्पत', 'हॉस्पिट', 'आरोग्य', 'चिकित्स', 'डॉक्टर', 'औषध', 'दवाई'], exact: ['hospital', 'clinic', 'medical', 'health', 'rugnalay', 'dawakhana', 'aspatal', 'arogya'], tokens: ['hospital', 'health', 'centre', 'medical', 'public'] },
  { prefixes: ['भ्रष्टाच', 'लाच', 'गैरवर्त', 'रिश्वत', 'गोपनीय', 'बेकायद'], exact: ['corruption', 'corrupt', 'bribe', 'misconduct', 'bhrashtachar', 'lach', 'rishwat', 'gopaniya'], tokens: ['confidential', 'medical', 'misconduct', 'corruption', 'bribe', 'access', 'concern'] },

  // Women, child, public safety (C017, C018, C026)
  { prefixes: ['महिल', 'स्त्री', 'मुली', 'लड़क', 'औरत'], exact: ['women', 'woman', 'mahila'], tokens: ['women', 'safety', 'confidential', 'welfare'] },
  { prefixes: ['छेडछा', 'छेड़छा', 'विनयभंग', 'त्रास', 'हुल्लड'], exact: ['harass', 'harassment', 'chhedchhad'], tokens: ['harassment', 'women', 'safety', 'confidential'] },
  { prefixes: ['बाल', 'मुलगा', 'मुलगी', 'मुले', 'बच्च'], exact: ['child', 'children', 'bal', 'bachche'], tokens: ['child', 'protection', 'safety', 'confidential'] },
  { prefixes: ['धमक', 'गुंड', 'मारहाण', 'पोलीस', 'सुरक्ष', 'हल्ला', 'अपराध'], exact: ['threat', 'threats', 'safety', 'police', 'dhamki', 'suraksha'], tokens: ['threat', 'safety', 'public', 'immediate', 'confidential'] },

  // Revenue, Rural, Municipal, Social Welfare, Education, Transport, Agriculture, Animal, PDS, Coordination
  { prefixes: ['दाखल', 'प्रमाणपत्र', 'उतारा', 'तलाठी', 'तहसील', 'महसूल', 'रहिवासी', 'निवास', 'विलंब'], exact: ['certificate', 'residence', 'dakhla', 'pramanpatra', 'tehsil', 'revenue'], tokens: ['certificate', 'residence', 'delayed', 'record', 'revenue', 'office'] },
  { prefixes: ['सातबारा', 'जमीन', 'फेरफार', 'नोंद', 'दुरुस्ती', 'खसरा'], exact: ['land', 'record', 'correction', 'satbara', 'jamin'], tokens: ['land', 'record', 'correction', 'revenue'] },
  { prefixes: ['ग्रामपंचायत', 'सरपंच', 'ग्रामसेवक', 'गाव', 'गावा', 'गांव'], exact: ['gram', 'panchayat', 'village', 'rural', 'grampanchayat', 'gaon'], tokens: ['gram', 'panchayat', 'rural', 'civic', 'service'] },
  { prefixes: ['पार्क', 'उद्यान', 'बगीचा', 'बाग', 'मैदान', 'बेंच'], exact: ['park', 'seating', 'udyan', 'bagicha'], tokens: ['park', 'public', 'space', 'maintenance', 'seating'] },
  { prefixes: ['योजना', 'अनुदान', 'शिष्यवृत्ती', 'पेन्शन', 'पेंशन', 'अर्ज', 'समाजकल्याण'], exact: ['welfare', 'scheme', 'pension', 'yojana', 'application'], tokens: ['welfare', 'scheme', 'application', 'delay', 'social'] },
  { prefixes: ['शाळ', 'शाळे', 'विद्याल', 'स्कूल', 'शिक्षण', 'शाला'], exact: ['school', 'shala', 'education', 'washroom'], tokens: ['school', 'government', 'infrastructure', 'education'] },
  { prefixes: ['बस', 'बसस्थानक', 'थांबा', 'वाहतूक', 'परिवहन', 'स्टेशन'], exact: ['bus', 'stop', 'shelter', 'transport'], tokens: ['bus', 'stop', 'shelter', 'transport', 'public'] },
  { prefixes: ['शेती', 'शेतकर', 'कृषी', 'पीक', 'खत', 'बियाण', 'फसल', 'किसान'], exact: ['agriculture', 'agricultural', 'extension', 'farmer', 'sheti', 'krishi', 'kisan'], tokens: ['agriculture', 'agricultural', 'extension', 'service'] },
  { prefixes: ['सिंचन', 'कालवा', 'पाटबंधारे', 'नहर', 'धरण'], exact: ['irrigation', 'canal', 'sinchan', 'kalva', 'nahar'], tokens: ['irrigation', 'canal', 'maintenance', 'agriculture'] },
  { prefixes: ['पशु', 'पशुवैद्यकीय', 'जनावरे', 'गाय', 'म्हैस', 'कुत्रे', 'प्राणी', 'जानवर'], exact: ['veterinary', 'animal', 'pashu', 'stray'], tokens: ['veterinary', 'animal', 'husbandry', 'service'] },
  { prefixes: ['रेशन', 'राशन', 'धान्य', 'स्वस्त', 'तांदूळ', 'गहू', 'कोटा'], exact: ['ration', 'pds', 'distribution', 'dhanya'], tokens: ['ration', 'shop', 'distribution', 'food', 'supplies', 'beneficiary'] },
  { prefixes: ['चुकीच', 'गलत', 'विभाग'], exact: ['wrong', 'department', 'routed'], tokens: ['wrong', 'department', 'routed', 'routing', 'coordination'] },
  { prefixes: ['वारंवार', 'पुन्हा', 'प्रलंबित', 'दुर्लक्ष'], exact: ['repeated', 'unresolved', 'recurred'], tokens: ['repeated', 'unresolved', 'recurred', 'civic'] },
];

const PHRASE_EXPANSIONS: [RegExp, string[]][] = [
  [/street\s*light/i, ['streetlight', 'streetlights']],
  [/water\s*log/i, ['waterlogging', 'flooding', 'drain']],
  [/pipe\s*line/i, ['pipeline', 'pipe']],
  [/पाणी\s*साच/, ['waterlogging', 'flooding', 'drain']],
  [/बार\s*बार/, ['repeated', 'unresolved', 'recurred']],
];

export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFC').toLowerCase();
  const rawTokens = normalized
    .replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  const out: string[] = [];
  const expandedOnce = new Set<string>();

  for (const tok of rawTokens) {
    out.push(tok);

    for (const rule of CANONICAL_LEXICON) {
      const exactHit = rule.exact?.includes(tok) ?? false;
      const prefixHit = rule.prefixes?.some((p) => tok.startsWith(p)) ?? false;
      if (exactHit || prefixHit) {
        for (const canonical of rule.tokens) {
          if (canonical !== tok && !expandedOnce.has(`${tok}:${canonical}`)) {
            expandedOnce.add(`${tok}:${canonical}`);
            out.push(canonical);
          }
        }
      }
    }
  }

  for (const [pattern, extras] of PHRASE_EXPANSIONS) {
    if (pattern.test(normalized)) {
      for (const ex of extras) {
        out.push(ex);
      }
    }
  }

  return out;
}

export interface SparseVector {
  weights: Map<string, number>;
  norm: number;
}

export class TfidfIndex {
  private idf = new Map<string, number>();

  fit(documents: string[]): void {
    const docFreq = new Map<string, number>();
    const n = Math.max(1, documents.length);

    for (const doc of documents) {
      const uniqueTokens = new Set(tokenize(doc));
      for (const token of uniqueTokens) {
        docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
      }
    }

    this.idf.clear();
    for (const [token, df] of docFreq.entries()) {
      this.idf.set(token, Math.log((n + 1) / (df + 1)) + 1);
    }
  }

  vectorize(text: string): SparseVector {
    const tokens = tokenize(text);
    const tf = new Map<string, number>();
    for (const t of tokens) {
      tf.set(t, (tf.get(t) ?? 0) + 1);
    }

    const weights = new Map<string, number>();
    let sumSq = 0;

    for (const [token, count] of tf.entries()) {
      const idfVal = this.idf.get(token) ?? 1.5;
      const w = (1 + Math.log(count)) * idfVal;
      weights.set(token, w);
      sumSq += w * w;
    }

    return {
      weights,
      norm: Math.sqrt(sumSq) || 1,
    };
  }

  cosineSimilarity(a: SparseVector, b: SparseVector): number {
    if (a.weights.size === 0 || b.weights.size === 0) return 0;
    let dot = 0;
    const [smaller, larger] =
      a.weights.size <= b.weights.size ? [a.weights, b.weights] : [b.weights, a.weights];

    for (const [token, w] of smaller.entries()) {
      const other = larger.get(token);
      if (other !== undefined) {
        dot += w * other;
      }
    }
    return Math.min(1, Math.max(0, dot / (a.norm * b.norm)));
  }
}
