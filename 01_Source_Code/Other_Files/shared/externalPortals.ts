import type { LanguageCode } from './types';

export interface LocalizedText {
  en: string;
  hi: string;
  mr: string;
}

export interface ExternalPortalSpec {
  form_id: string;
  origin: string;
  start_url: string;
  status: 'fill_verified' | 'draft';
  short_name: string;
  title: LocalizedText;
  short_desc: LocalizedText;
  why_external: LocalizedText;
  required_fields_hint: string[];
  /** Weighted regex patterns across EN/HI/MR; total score >= THRESHOLD triggers detection. */
  matchers: Array<{ pattern: RegExp; weight: number; label: string }>;
}

export interface ExternalPortalMatch {
  portal: ExternalPortalSpec;
  score: number;
  confidence: number;
  matched_signals: string[];
}

export const EXTERNAL_PORTAL_MATCH_THRESHOLD = 3;

export const EXTERNAL_PORTALS: readonly ExternalPortalSpec[] = [
  {
    form_id: 'in.gov.consumerhelpline.signup',
    origin: 'https://consumerhelpline.gov.in',
    start_url: 'https://consumerhelpline.gov.in/user/signup.php',
    status: 'fill_verified',
    short_name: 'Consumer Helpline',
    title: {
      en: 'National Consumer Helpline (NCH)',
      hi: 'राष्ट्रीय उपभोक्ता हेल्पलाइन (NCH)',
      mr: 'राष्ट्रीय ग्राहक हेल्पलाईन (NCH)',
    },
    short_desc: {
      en: 'Product defects, e-commerce refunds, warranties, and unfair trade disputes.',
      hi: 'खराब सामान, ई-कॉमर्स रिफंड, वारंटी और उपभोक्ता विवाद।',
      mr: 'सदोष वस्तू, ई-कॉमर्स रिफंड, वॉरंटी आणि ग्राहक तक्रारी.',
    },
    why_external: {
      en: 'Private product, e-commerce, and refund complaints are handled on the central National Consumer Helpline portal rather than district civic offices.',
      hi: 'निजी उत्पाद, ई-कॉमर्स और रिफंड शिकायतों का निपटारा केंद्रीय राष्ट्रीय उपभोक्ता हेल्पलाइन पोर्टल पर होता है।',
      mr: 'खाजगी वस्तू, ई-कॉमर्स आणि रिफंड तक्रारी जिल्हा कार्यालयाऐवजी राष्ट्रीय ग्राहक हेल्पलाईन पोर्टलवर नोंदवल्या जातात.',
    },
    required_fields_hint: ['person.name.full', 'contact.mobile', 'contact.email', 'address.present.state', 'address.present.district'],
    matchers: [
      { pattern: /\b(consumer\s+helpline|consumer\s+complaint|consumer\s+court|nch|jago\s+grahak)\b/i, weight: 5, label: 'consumer helpline' },
      { pattern: /\b(flipkart|amazon|meesho|myntra|swiggy|zomato|ola|uber|ecommerce|e-commerce)\b/i, weight: 3, label: 'e-commerce platform' },
      { pattern: /\b(refund|defective|damaged\s+product|wrong\s+item|warranty|fake\s+product|overcharg\w*|seller\s+refus\w*|replacement\s+denied)\b/i, weight: 2, label: 'consumer dispute' },
      { pattern: /(ग्राहक\s*तक्रार|उपभोक्ता\s*शिकायत|रिफंड|खराब\s*फोन|खराब\s*वस्तू|सदोष\s*वस्तू|खराब\s*सामान|वॉरंटी|वारंटी|पैसे\s*परत\s*नाही|वापस\s*नहीं|फ्लिपकार्ट|अमेज़न|अमेझॉन)/i, weight: 3, label: 'consumer dispute (indic)' },
    ],
  },
  {
    form_id: 'in.gov.pgportal.cpgrams_registration',
    origin: 'https://pgportal.gov.in',
    start_url: 'https://pgportal.gov.in/Registration',
    status: 'fill_verified',
    short_name: 'CPGRAMS',
    title: {
      en: 'CPGRAMS — Central Govt Grievances',
      hi: 'CPGRAMS — केंद्र सरकार शिकायत पोर्टल',
      mr: 'CPGRAMS — केंद्र सरकार तक्रार पोर्टल',
    },
    short_desc: {
      en: 'Central ministries, Railways, Passport, Postal, EPFO, and National Banks.',
      hi: 'केंद्रीय मंत्रालय, रेलवे, पासपोर्ट, डाक, EPFO और राष्ट्रीय बैंकों की शिकायतें।',
      mr: 'केंद्रीय मंत्रालये, रेल्वे, पासपोर्ट, टपाल, EPFO आणि राष्ट्रीय बँकांच्या तक्रारी.',
    },
    why_external: {
      en: 'Issues involving central ministries and Union bodies (Railways, Passport, Post, EPFO, PSU Banks) are registered directly on CPGRAMS (pgportal.gov.in).',
      hi: 'केंद्रीय मंत्रालयों (रेलवे, पासपोर्ट, डाक, EPFO, बैंक) से जुड़ी शिकायतें सीधे CPGRAMS (pgportal.gov.in) पर दर्ज होती हैं।',
      mr: 'केंद्रीय मंत्रालये (रेल्वे, पासपोर्ट, टपाल, EPFO, बँक) यांविषयीच्या तक्रारी थेट CPGRAMS (pgportal.gov.in) वर नोंदवल्या जातात.',
    },
    required_fields_hint: ['person.name.full', 'person.gender', 'contact.mobile', 'contact.email', 'address.present.line1', 'address.present.state', 'address.present.district', 'address.present.pincode'],
    matchers: [
      { pattern: /\b(cpgrams|pgportal|central\s+government\s+grievance|central\s+ministry|darpg)\b/i, weight: 5, label: 'CPGRAMS' },
      { pattern: /\b(railway\w*|irctc|train\s+ticket|passport\s+(?:office|delay|seva)|post\s+office|india\s+post|epfo|pf\s+withdrawal|passport|rbi\s+ombudsman|central\s+bank|sbi\s+branch\s+fraud|national\s+highway\s+authority|nhai)\b/i, weight: 3, label: 'central agency' },
      { pattern: /\b(ministry\s+of|union\s+government|ticket\s+refund|pnr|speed\s+post)\b/i, weight: 2, label: 'central service' },
      { pattern: /(पासपोर्ट|रेल्वे|रेलवे|टपाल\s*कार्यालय|डाक\s*घर|केंद्र\s*सरकार|पीएफ\s*पैसे|सीपीग्राम्स|तिकीट\s*रिफंड|टिकट\s*रिफंड)/i, weight: 3, label: 'central agency (indic)' },
    ],
  },
  {
    form_id: 'in.gov.pmkisan.new_farmer_registration',
    origin: 'https://pmkisan.gov.in',
    start_url: 'https://pmkisan.gov.in/RegistrationFormupdated.aspx',
    status: 'fill_verified',
    short_name: 'PM-Kisan',
    title: {
      en: 'PM-Kisan Samman Nidhi Portal',
      hi: 'पीएम-किसान सम्मान निधि पोर्टल',
      mr: 'पीएम-किसान सन्मान निधी पोर्टल',
    },
    short_desc: {
      en: 'New farmer registration and ₹2,000 installment assistance.',
      hi: 'नए किसान पंजीकरण और ₹2,000 किस्त सहायता।',
      mr: 'नवीन शेतकरी नोंदणी आणि ₹२,००० हप्ता मदत.',
    },
    why_external: {
      en: 'PM-Kisan beneficiary registration and installment issues are managed directly on the official pmkisan.gov.in portal.',
      hi: 'पीएम-किसान पंजीकरण और किस्त के मामले सीधे आधिकारिक pmkisan.gov.in पोर्टल पर प्रबंधित होते हैं।',
      mr: 'पीएम-किसान नोंदणी व हप्त्याच्या तक्रारी थेट अधिकृत pmkisan.gov.in पोर्टलवर हाताळल्या जातात.',
    },
    required_fields_hint: ['contact.mobile', 'address.present.state', 'id.aadhaar.number'],
    matchers: [
      { pattern: /\b(pm[\s-]?kisan|kisan\s+samman|pmkisan|kisan\s+installment|2000\s+(?:rs|rupees|installment))\b/i, weight: 5, label: 'PM-Kisan' },
      { pattern: /\b(farmer\s+registration|farmer\s+benefit|ekyc\s+farmer|kisan\s+nidhi)\b/i, weight: 3, label: 'farmer scheme' },
      { pattern: /(पीएम[\s-]?किसान|किसान\s*सम्मान|शेतकरी\s*सन्मान|2000\s*हप्ता|२०००\s*हप्ता|किस्त\s*नहीं|हप्ता\s*नाही\s*आला)/i, weight: 4, label: 'PM-Kisan (indic)' },
    ],
  },
  {
    form_id: 'in.gov.eshram.self_registration',
    origin: 'https://register.eshram.gov.in',
    start_url: 'https://register.eshram.gov.in/#/user/self',
    status: 'fill_verified',
    short_name: 'e-Shram',
    title: {
      en: 'e-Shram Unorganised Worker Portal',
      hi: 'ई-श्रम असंगठित श्रमिक पोर्टल',
      mr: 'ई-श्रम असंघटित कामगार पोर्टल',
    },
    short_desc: {
      en: 'Self-registration for unorganised sector workers (UAN / e-Shram card).',
      hi: 'असंगठित क्षेत्र के श्रमिकों के लिए ई-श्रम कार्ड पंजीकरण।',
      mr: 'असंघटित क्षेत्रातील कामगारांसाठी ई-श्रम कार्ड नोंदणी.',
    },
    why_external: {
      en: 'e-Shram worker registration and UAN card services run on the Ministry of Labour portal (register.eshram.gov.in).',
      hi: 'ई-श्रम पंजीकरण और UAN कार्ड सेवाएं श्रम मंत्रालय के पोर्टल (register.eshram.gov.in) पर चलती हैं।',
      mr: 'ई-श्रम नोंदणी आणि UAN कार्ड सेवा कामगार मंत्रालयाच्या पोर्टलवर (register.eshram.gov.in) चालतात.',
    },
    required_fields_hint: ['contact.mobile', 'employment.epfo_member', 'employment.esic_member'],
    matchers: [
      { pattern: /\b(e[\s-]?shram|eshram|uan\s+card|shramik\s+card|unorganised\s+worker|unorganized\s+worker|labour\s+card)\b/i, weight: 5, label: 'e-Shram' },
      { pattern: /\b(daily\s+wage\s+card|migrant\s+worker\s+card|esic\s+member)\b/i, weight: 3, label: 'worker card' },
      { pattern: /(ई[\s-]?श्रम|श्रमिक\s*कार्ड|कामगार\s*कार्ड|असंघटित\s*कामगार|असंगठित\s*श्रमिक)/i, weight: 4, label: 'e-Shram (indic)' },
    ],
  },
  {
    form_id: 'in.gov.eci.voter_portal_signup',
    origin: 'https://voters.eci.gov.in',
    start_url: 'https://voters.eci.gov.in/signup',
    status: 'fill_verified',
    short_name: 'ECI Voter Portal',
    title: {
      en: "ECI Voters' Service Portal",
      hi: 'ECI मतदाता सेवा पोर्टल',
      mr: 'ECI मतदार सेवा पोर्टल',
    },
    short_desc: {
      en: 'New voter registration, EPIC card download, and electoral roll corrections.',
      hi: 'नया मतदाता पंजीकरण, वोटर आईडी कार्ड और नाम/पता सुधार।',
      mr: 'नवीन मतदार नोंदणी, मतदान कार्ड (EPIC) आणि यादीतील दुरुस्ती.',
    },
    why_external: {
      en: 'Voter ID (EPIC) registration and electoral roll updates are handled directly by the Election Commission of India at voters.eci.gov.in.',
      hi: 'वोटर आईडी (EPIC) और मतदाता सूची सुधार सीधे भारत निर्वाचन आयोग के voters.eci.gov.in पोर्टल पर होते हैं।',
      mr: 'मतदार ओळखपत्र (EPIC) आणि मतदार यादी दुरुस्ती थेट निवडणूक आयोगाच्या voters.eci.gov.in पोर्टलवर होते.',
    },
    required_fields_hint: ['person.name.full', 'contact.mobile', 'contact.email'],
    matchers: [
      { pattern: /\b(voter\s+id|voter\s+portal|voter\s+card|epic\s+card|electoral\s+roll|election\s+commission|eci\s+portal|nvsp|voters\.eci)\b/i, weight: 5, label: 'ECI voter portal' },
      { pattern: /\b(voter\s+registration|voter\s+list|polling\s+card|form\s*6|form\s*8)\b/i, weight: 3, label: 'voter roll' },
      { pattern: /(मतदान\s*कार्ड|वोटर\s*आईडी|मतदार\s*नोंदणी|मतदाता\s*पहचान|मतदार\s*यादी|मतदाता\s*सूची|निवडणूक\s*आयोग)/i, weight: 4, label: 'voter ID (indic)' },
    ],
  },
  {
    form_id: 'in.gov.incometax.registration_start',
    origin: 'https://eportal.incometax.gov.in',
    start_url: 'https://eportal.incometax.gov.in/iec/foservices/#/pre-login/register',
    status: 'fill_verified',
    short_name: 'Income Tax e-Filing',
    title: {
      en: 'Income Tax e-Filing Portal',
      hi: 'आयकर ई-फाइलिंग पोर्टल',
      mr: 'आयकर ई-फायलिंग पोर्टल',
    },
    short_desc: {
      en: 'PAN registration, ITR filing, TDS refund, and income tax account access.',
      hi: 'पैन पंजीकरण, ITR फाइलिंग, TDS रिफंड और आयकर खाता।',
      mr: 'पॅन नोंदणी, ITR फायलिंग, TDS रिफंड आणि आयकर खाते.',
    },
    why_external: {
      en: 'Income Tax, ITR, TDS, and PAN e-Filing services are handled exclusively on the central eportal.incometax.gov.in system.',
      hi: 'आयकर, ITR, TDS और PAN ई-फाइलिंग सेवाएं सीधे eportal.incometax.gov.in पोर्टल पर संचालित होती हैं।',
      mr: 'आयकर, ITR, TDS आणि PAN सेवा थेट केंद्र सरकारच्या eportal.incometax.gov.in पोर्टलवर चालतात.',
    },
    required_fields_hint: ['id.pan.number'],
    matchers: [
      { pattern: /\b(income\s+tax|e[\s-]?filing|incometax\.gov|itr\s+(?:refund|filing|mismatch)|tds\s+(?:refund|mismatch|deduction)|form\s*26as|pan\s+card\s+registration|tax\s+refund)\b/i, weight: 5, label: 'Income Tax' },
      { pattern: /\b(itr|tds|assessment\s+year|pan[\s-]aadhaar\s+link)\b/i, weight: 3, label: 'tax filing' },
      { pattern: /(आयकर|टीडीएस|इनकम\s*टैक्स|आयटीआर|कर\s*रिफंड|पॅन\s*आधार)/i, weight: 4, label: 'Income Tax (indic)' },
    ],
  },
  {
    form_id: 'in.gov.gst.new_registration_part_a',
    origin: 'https://reg.gst.gov.in',
    start_url: 'https://reg.gst.gov.in/registration/',
    status: 'fill_verified',
    short_name: 'GST Registration',
    title: {
      en: 'GST Portal — New Registration (Part A)',
      hi: 'GST पोर्टल — नया पंजीकरण (भाग A)',
      mr: 'GST पोर्टल — नवीन नोंदणी (भाग A)',
    },
    short_desc: {
      en: 'New GSTIN taxpayer registration and Part-A TRN generation.',
      hi: 'नए GSTIN करदाता पंजीकरण और TRN जनरेशन।',
      mr: 'नवीन GSTIN नोंदणी आणि TRN तयार करणे.',
    },
    why_external: {
      en: 'GST registrations and tax portal services are handled exclusively on reg.gst.gov.in.',
      hi: 'GST पंजीकरण और कर सेवाएं केवल reg.gst.gov.in पोर्टल पर उपलब्ध हैं।',
      mr: 'GST नोंदणी व कर सेवा फक्त reg.gst.gov.in पोर्टलवर उपलब्ध आहेत.',
    },
    required_fields_hint: ['person.name.full', 'contact.mobile', 'contact.email', 'address.present.state', 'address.present.district', 'id.pan.number'],
    matchers: [
      { pattern: /\b(gst\s+registration|new\s+gst|gstin|gst\s+portal|gst\s+number|gst\s+trn|reg\.gst\.gov)\b/i, weight: 5, label: 'GST registration' },
      { pattern: /\b(gst\s+return|gst\s+certificate|gst\s+notice)\b/i, weight: 3, label: 'GST service' },
      { pattern: /(जीएसटी\s*नोंदणी|जीएसटी\s*पंजीकरण|जीएसटी\s*नंबर|जीएसटी\s*पोर्टल)/i, weight: 4, label: 'GST (indic)' },
    ],
  },
  {
    form_id: 'in.gov.udyam.registration_step1',
    origin: 'https://udyamregistration.gov.in',
    start_url: 'https://udyamregistration.gov.in/UdyamRegistration.aspx',
    status: 'draft',
    short_name: 'Udyam MSME',
    title: {
      en: 'Udyam MSME Registration Portal',
      hi: 'उद्यम MSME पंजीकरण पोर्टल',
      mr: 'उद्यम MSME नोंदणी पोर्टल',
    },
    short_desc: {
      en: 'MSME / small business Udyam registration (step 1 draft index).',
      hi: 'MSME / छोटे व्यवसाय के लिए उद्यम पंजीकरण (ड्राफ्ट)।',
      mr: 'MSME / लहान व्यवसायासाठी उद्यम नोंदणी (मसुदा).',
    },
    why_external: {
      en: 'MSME / Udyam business registration runs on the central udyamregistration.gov.in portal.',
      hi: 'MSME / उद्यम पंजीकरण केंद्रीय udyamregistration.gov.in पोर्टल पर किया जाता है।',
      mr: 'MSME / उद्यम नोंदणी केंद्र सरकारच्या udyamregistration.gov.in पोर्टलवर केली जाते.',
    },
    required_fields_hint: ['person.name.full', 'id.aadhaar.number'],
    matchers: [
      { pattern: /\b(udyam|udhyam|udyog\s+aadhaar|msme\s+registration|msme\s+certificate|udyamregistration)\b/i, weight: 5, label: 'Udyam MSME' },
      { pattern: /\b(small\s+business\s+registration|msme\s+portal)\b/i, weight: 3, label: 'MSME portal' },
      { pattern: /(उद्यम\s*नोंदणी|उद्यम\s*पंजीकरण|उद्योग\s*आधार|एमएसएमई\s*नोंदणी)/i, weight: 4, label: 'Udyam (indic)' },
    ],
  },
];

export const LOCAL_DEMO_PORTAL: ExternalPortalSpec = {
  form_id: 'in.gov.demo.local_portal',
  origin: 'http://localhost',
  start_url: 'http://localhost:3000/demo-gov-portal.html',
  status: 'fill_verified',
  short_name: 'Localhost Demo Portal',
  title: {
    en: 'Localhost Demo Gov Portal (Sandbox)',
    hi: 'लोकलहोस्ट डेमो सरकारी पोर्टल (सैंडबॉक्स)',
    mr: 'लोकलहोस्ट डेमो सरकारी पोर्टल (सँडबॉक्स)',
  },
  short_desc: {
    en: 'Safe local form with cascading State -> District dropdown, CAPTCHA, and live DOM log to test Form Helper end-to-end.',
    hi: 'Form Helper ऑटो-फ़िल, ड्रॉपडाउन और CAPTCHA सुरक्षा जाँचने के लिए सुरक्षित लोकल डेमो फ़ॉर्म।',
    mr: 'Form Helper ऑटो-फिल, ड्रॉपडाउन आणि CAPTCHA तपासण्यासाठी सुरक्षित लोकल डेमो फॉर्म.',
  },
  why_external: {
    en: 'Local sandbox hosted at http://localhost:3000/demo-gov-portal.html so you can test Form Helper autofill, cascading dropdown waiting, Undo, and human-only CAPTCHA guardrails without touching any live .gov.in website.',
    hi: 'यह http://localhost:3000/demo-gov-portal.html पर चलने वाला सुरक्षित सैंडबॉक्स है ताकि आप किसी लाइव .gov.in साइट को छुए बिना Form Helper को टेस्ट कर सकें।',
    mr: 'हे http://localhost:3000/demo-gov-portal.html वरील सुरक्षित सँडबॉक्स आहे — कोणत्याही लाईव्ह .gov.in वेबसाईटला हात न लावता Form Helper तपासू शकता.',
  },
  required_fields_hint: [
    'person.name.full',
    'contact.mobile',
    'contact.email',
    'address.present.line1',
    'address.present.state',
    'address.present.district',
    'address.present.pincode',
  ],
  matchers: [
    { pattern: /\b(test\s+extension|extension\s+demo|demo\s+portal|localhost\s+demo|sandbox\s+portal|demo\s+gov\s+portal)\b/i, weight: 5, label: 'localhost demo test' },
    { pattern: /(डेमो\s*पोर्टल|एक्सटेंशन\s*टेस्ट|लोकलहोस्ट\s*डेमो)/i, weight: 4, label: 'localhost demo test (indic)' },
  ],
};

const PORTAL_ALIASES: Record<string, string> = {
  consumer_helpline: 'in.gov.consumerhelpline.signup',
  consumer: 'in.gov.consumerhelpline.signup',
  nch: 'in.gov.consumerhelpline.signup',
  cpgrams: 'in.gov.pgportal.cpgrams_registration',
  central: 'in.gov.pgportal.cpgrams_registration',
  pgportal: 'in.gov.pgportal.cpgrams_registration',
  pm_kisan: 'in.gov.pmkisan.new_farmer_registration',
  pmkisan: 'in.gov.pmkisan.new_farmer_registration',
  eshram: 'in.gov.eshram.self_registration',
  'e-shram': 'in.gov.eshram.self_registration',
  voter: 'in.gov.eci.voter_portal_signup',
  eci: 'in.gov.eci.voter_portal_signup',
  income_tax: 'in.gov.incometax.registration_start',
  incometax: 'in.gov.incometax.registration_start',
  itr: 'in.gov.incometax.registration_start',
  gst: 'in.gov.gst.new_registration_part_a',
  udyam: 'in.gov.udyam.registration_step1',
  msme: 'in.gov.udyam.registration_step1',
  demo: 'in.gov.demo.local_portal',
  localhost_demo: 'in.gov.demo.local_portal',
  sandbox: 'in.gov.demo.local_portal',
};

export function resolveExternalPortal(
  portalIdOrAlias: string | null | undefined,
  complaintText: string
): ExternalPortalSpec | null {
  const clean = (portalIdOrAlias || '').trim().toLowerCase();
  if (clean) {
    const direct = getExternalPortalById(portalIdOrAlias);
    if (direct) return direct;
    const mapped = PORTAL_ALIASES[clean.replace(/[\s-]+/g, '_')] || PORTAL_ALIASES[clean];
    if (mapped) {
      const found = getExternalPortalById(mapped);
      if (found) return found;
    }
  }
  return detectExternalPortal({ text: complaintText })?.portal ?? null;
}

export function getExternalPortalById(formId: string | null | undefined): ExternalPortalSpec | null {
  if (!formId) return null;
  if (formId === LOCAL_DEMO_PORTAL.form_id) return LOCAL_DEMO_PORTAL;
  return EXTERNAL_PORTALS.find((p) => p.form_id === formId) ?? null;
}

/**
 * Detect whether a citizen complaint belongs to one of the 8 indexed external
 * government portals (or explicitly asks for the localhost demo sandbox).
 * Routine local Nanded civic grievances return null.
 */
export function detectExternalPortal(input: {
  text: string;
  normalizedEnglish?: string;
  categoryName?: string;
  departmentName?: string;
}): ExternalPortalMatch | null {
  const combined = [
    input.text || '',
    input.normalizedEnglish || '',
    input.categoryName || '',
    input.departmentName || '',
  ]
    .join(' ')
    .trim();

  if (!combined) return null;

  let best: ExternalPortalMatch | null = null;
  for (const portal of EXTERNAL_PORTALS) {
    let score = 0;
    const matched: string[] = [];
    for (const m of portal.matchers) {
      if (m.pattern.test(combined)) {
        score += m.weight;
        matched.push(m.label);
      }
    }
    if (score >= EXTERNAL_PORTAL_MATCH_THRESHOLD && (!best || score > best.score)) {
      best = {
        portal,
        score,
        confidence: Math.min(0.98, 0.55 + score * 0.08),
        matched_signals: matched,
      };
    }
  }
  if (best) return best;

  let demoScore = 0;
  const demoMatched: string[] = [];
  for (const m of LOCAL_DEMO_PORTAL.matchers) {
    if (m.pattern.test(combined)) {
      demoScore += m.weight;
      demoMatched.push(m.label);
    }
  }
  if (demoScore >= EXTERNAL_PORTAL_MATCH_THRESHOLD) {
    return {
      portal: LOCAL_DEMO_PORTAL,
      score: demoScore,
      confidence: Math.min(0.98, 0.55 + demoScore * 0.08),
      matched_signals: demoMatched,
    };
  }
  return null;
}

const ASCII_ONLY = /^[\x00-\x7F]+$/;

function cleanLocationPart(v: string | null | undefined): string {
  const t = (v ?? '').trim();
  if (!t || /^(unspecified|unknown|n\/a|none|-)$/i.test(t)) return '';
  return t;
}

function extractMobile(raw: string | undefined): string | null {
  if (!raw) return null;
  const matches = raw.match(/(?:\+?91[\s-]?)?(?:0)?([6-9]\d{4}[\s-]?\d{5})/g);
  if (!matches) return null;
  for (const m of matches) {
    let d = m.replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (/^[6-9]\d{9}$/.test(d)) return d;
  }
  return null;
}

function extractEmail(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (!match) return null;
  const email = match[0].toLowerCase();
  if (email.endsWith('.invalid')) return null;
  return email;
}

function extractPincode(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = raw.match(/\b([1-9]\d{5})\b/);
  return match ? match[1] : null;
}

export function localizePortalText(text: LocalizedText, lang: LanguageCode): string {
  return text[lang] || text.en;
}

/**
 * Build a sanitized, non-secret canonical vault payload from NyayaFlow citizen
 * fields for transfer to the Form Helper browser extension.
 */
export function buildExtensionVaultPayload(input: {
  citizenName?: string;
  citizenPhone?: string;
  citizenEmail?: string;
  taluka?: string;
  locality?: string;
  landmark?: string | null;
  text?: string;
  defaultState?: string;
  defaultDistrict?: string;
}): { values: Record<string, string>; notes: string[] } {
  const values: Record<string, string> = {};
  const notes: string[] = [];

  const rawName = (input.citizenName ?? '').trim().replace(/\s+/g, ' ');
  if (rawName) {
    if (ASCII_ONLY.test(rawName)) {
      values['person.name.full'] = rawName;
    } else {
      notes.push('Name is in non-Latin script; Form Helper will ask for the English spelling.');
    }
  }

  const mobile = extractMobile(input.citizenPhone) || extractMobile(input.text);
  if (mobile) {
    values['contact.mobile'] = mobile;
  }

  const email = extractEmail(input.citizenEmail) || extractEmail(input.text);
  if (email) {
    values['contact.email'] = email;
  } else if (input.citizenEmail && input.citizenEmail.trim().toLowerCase().endsWith('.invalid')) {
    notes.push('Demo login email (.invalid) skipped so it does not pollute the extension vault.');
  }

  const state = cleanLocationPart(input.defaultState) || 'Maharashtra';
  const district = cleanLocationPart(input.defaultDistrict) || 'Nanded';
  values['address.present.state'] = state;
  values['address.present.district'] = district;

  const landmark = cleanLocationPart(input.landmark);
  const locality = cleanLocationPart(input.locality);
  const taluka = cleanLocationPart(input.taluka);
  const line1Parts = [landmark, locality, taluka].filter(Boolean);
  if (line1Parts.length > 0) {
    values['address.present.line1'] = line1Parts.join(', ');
  }
  if (locality) {
    values['address.present.locality'] = locality;
  }

  const pincode = extractPincode(input.text);
  if (pincode) {
    values['address.present.pincode'] = pincode;
  }

  return { values, notes };
}
