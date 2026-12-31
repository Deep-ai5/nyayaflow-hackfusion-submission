import type { LanguageCode } from '../../../Other_Files/shared/types';

export interface LocalText {
  mr: string;
  hi: string;
  en: string;
}

export type IssueKind =
  | 'water'
  | 'light'
  | 'road'
  | 'garbage'
  | 'drain'
  | 'health'
  | 'school'
  | 'electric'
  | 'other';

export interface IssueDef {
  kind: IssueKind;
  title: LocalText;
  sample: LocalText;
  hint: LocalText;
}

export function L(lang: LanguageCode, text: LocalText): string {
  return text[lang] ?? text.en;
}

export const LANG_LABEL: Record<LanguageCode, { native: string; short: string; speak: string }> = {
  mr: { native: 'मराठी', short: 'मर', speak: 'mr-IN' },
  hi: { native: 'हिंदी', short: 'हि', speak: 'hi-IN' },
  en: { native: 'English', short: 'EN', speak: 'en-IN' },
};

export const ISSUES: IssueDef[] = [
  {
    kind: 'water',
    title: { mr: 'पाणी', hi: 'पानी', en: 'Water' },
    sample: {
      mr: 'आमच्या परिसरातील नळातून गढूळ पाणी येत आहे.',
      hi: 'हमारे मोहल्ले में नल से गंदा पानी आ रहा है।',
      en: 'Turbid water is coming from the tap in our area.',
    },
    hint: { mr: 'नळ, पाणीपुरवठा, गढूळ पाणी', hi: 'नल, पानी, गंदा पानी', en: 'Tap, supply, dirty water' },
  },
  {
    kind: 'light',
    title: { mr: 'पथदिवे', hi: 'स्ट्रीट लाइट', en: 'Street lights' },
    sample: {
      mr: 'आमच्या गल्लीतील पथदिवे बंद आहेत, रात्री अंधार असतो.',
      hi: 'हमारी गली की स्ट्रीट लाइट बंद हैं, रात में अंधेरा रहता है।',
      en: 'The streetlights in our lane are off and it is dark at night.',
    },
    hint: { mr: 'बंद दिवे, अंधार', hi: 'बंद लाइट, अंधेरा', en: 'Lights off, dark lane' },
  },
  {
    kind: 'road',
    title: { mr: 'रस्ता', hi: 'सड़क', en: 'Road' },
    sample: {
      mr: 'आमच्या रस्त्यावर मोठे खड्डे पडले आहेत.',
      hi: 'हमारी सड़क पर बड़े गड्ढे हो गए हैं।',
      en: 'There are big potholes on our road.',
    },
    hint: { mr: 'खड्डे, रस्ता तुटलेला', hi: 'गड्ढे, टूटी सड़क', en: 'Potholes, broken road' },
  },
  {
    kind: 'garbage',
    title: { mr: 'कचरा', hi: 'कचरा', en: 'Garbage' },
    sample: {
      mr: 'आमच्या भागातील कचरा बरेच दिवसांपासून उचलला जात नाही.',
      hi: 'हमारे इलाके का कचरा कई दिनों से नहीं उठाया गया है।',
      en: 'Garbage in our area has not been collected for many days.',
    },
    hint: { mr: 'कचरा उचलला जात नाही', hi: 'कचरा नहीं उठाया जा रहा', en: 'Garbage not collected' },
  },
  {
    kind: 'drain',
    title: { mr: 'गटार', hi: 'नाला', en: 'Drain' },
    sample: {
      mr: 'गटार तुंबले आहे आणि सांडपाणी रस्त्यावर येते.',
      hi: 'नाला जाम है और गंदा पानी सड़क पर आ रहा है।',
      en: 'The drain is blocked and dirty water is overflowing on the road.',
    },
    hint: { mr: 'तुंबलेले गटार, सांडपाणी', hi: 'जाम नाला, गंदा पानी', en: 'Blocked drain, overflow' },
  },
  {
    kind: 'health',
    title: { mr: 'आरोग्य', hi: 'स्वास्थ्य', en: 'Health' },
    sample: {
      mr: 'गावातील आरोग्य केंद्रात डॉक्टर व औषधे उपलब्ध नाहीत.',
      hi: 'गाँव के स्वास्थ्य केंद्र में डॉक्टर और दवाइयाँ नहीं हैं।',
      en: 'Doctors and medicines are not available at the village health centre.',
    },
    hint: { mr: 'रुग्णालय, डॉक्टर, औषधे', hi: 'अस्पताल, डॉक्टर, दवाई', en: 'Hospital, doctor, medicines' },
  },
  {
    kind: 'school',
    title: { mr: 'शाळा', hi: 'स्कूल', en: 'School' },
    sample: {
      mr: 'शाळेतील पाणी व शौचालय व्यवस्था खराब आहे.',
      hi: 'स्कूल में पानी और शौचालय की व्यवस्था खराब है।',
      en: 'Water and toilet facilities at the school are in bad condition.',
    },
    hint: { mr: 'शाळा, पाणी, शौचालय', hi: 'स्कूल, पानी, शौचालय', en: 'School, water, toilets' },
  },
  {
    kind: 'electric',
    title: { mr: 'वीज', hi: 'बिजली', en: 'Electricity' },
    sample: {
      mr: 'आमच्या परिसरात वीजेची तार तुटून पडली आहे.',
      hi: 'हमारे इलाके में बिजली की तार टूटकर गिरी है।',
      en: 'A live electric wire has fallen in our area.',
    },
    hint: { mr: 'तुटलेली तार, धोका', hi: 'टूटी तार, खतरा', en: 'Fallen wire, danger' },
  },
  {
    kind: 'other',
    title: { mr: 'इतर', hi: 'अन्य', en: 'Other' },
    sample: { mr: '', hi: '', en: '' },
    hint: { mr: 'बोलून सांगा', hi: 'बोलकर बताइए', en: 'Tell us by voice' },
  },
];

export const STATUS_COPY: Record<string, LocalText> = {
  SUBMITTED: { mr: 'पाठवले', hi: 'भेज दिया', en: 'Submitted' },
  IN_PROGRESS: { mr: 'काम सुरू', hi: 'काम चल रहा है', en: 'In progress' },
  PENDING_HUMAN_REVIEW: { mr: 'अधिकारी पाहत आहेत', hi: 'अधिकारी देख रहे हैं', en: 'Officer reviewing' },
  WORK_ORDER_DISPATCHED: { mr: 'कामाचा आदेश दिला', hi: 'काम का आदेश दिया', en: 'Work ordered' },
  RESOLVED: { mr: 'सोडवले', hi: 'हल हो गया', en: 'Resolved' },
  REOPENED_DISPUTE: { mr: 'पुन्हा उघडले', hi: 'फिर खोला गया', en: 'Reopened' },
};

export const TALUKA_SUGGESTIONS = [
  'Nanded',
  'Vazirabad',
  'Mudkhed',
  'Kinwat',
  'Deglur',
  'Hadgaon',
  'Biloli',
  'Mukhed',
  'Loha',
  'Kandhar',
  'Dharmabad',
  'Umri',
  'Naigaon',
  'Ardhapur',
  'Bhokar',
  'Himayatnagar',
];

export const UI = {
  brandTag: { mr: 'न्याय आपल्या बोटांवर', hi: 'न्याय आपकी उंगलियों पर', en: 'Justice at your fingertips' },
  askTitle: { mr: 'काय अडचण आहे?', hi: 'क्या परेशानी है?', en: 'What is the problem?' },
  askSub: {
    mr: 'फक्त मराठीत बोला. फॉर्म भरायची गरज नाही.',
    hi: 'बस हिंदी में बोलिए। कोई फॉर्म भरने की जरूरत नहीं।',
    en: 'Just speak in your language. No forms to fill.',
  },
  speakBig: { mr: 'बोलून सांगा', hi: 'बोलकर बताइए', en: 'Speak now' },
  speakHint: { mr: 'माईक दाबा आणि तुमची अडचण सांगा', hi: 'माइक दबाएँ और अपनी परेशानी बताएँ', en: 'Tap the mic and tell us' },
  typeInstead: { mr: 'लिहायचे आहे', hi: 'लिखना है', en: 'Type instead' },
  trackMine: { mr: 'माझ्या तक्रारी', hi: 'मेरी शिकायतें', en: 'My complaints' },
  help: { mr: 'मदत हवी?', hi: 'मदद चाहिए?', en: 'Need help?' },
  chooseIssue: { mr: 'किंवा खालील चित्र निवडा', hi: 'या नीचे चित्र चुनें', en: 'Or tap a picture below' },
  chooseIssueHint: {
    mr: 'चित्रावर टॅप करा — तुमच्यासाठी मजकूर तयार होईल.',
    hi: 'चित्र पर टैप करें — आपके लिए संदेश तैयार होगा।',
    en: 'Tap a picture and we write the message for you.',
  },
  steps1: { mr: 'बोला', hi: 'बोलिए', en: 'Speak' },
  steps2: { mr: 'तपासा', hi: 'जाँचें', en: 'Check' },
  steps3: { mr: 'पाठवा', hi: 'भेजें', en: 'Send' },
  describeTitle: { mr: 'तुमची अडचण सांगा', hi: 'अपनी परेशानी बताइए', en: 'Tell us the problem' },
  describeSub: {
    mr: 'बोलण्यासाठी माईक दाबा. जागा किंवा गावाचे नाव सांगायला विसरू नका.',
    hi: 'बोलने के लिए माइक दबाएँ। जगह या गाँव का नाम बताना न भूलें।',
    en: 'Tap the mic to speak. Mention your village or area.',
  },
  clarifyNote: {
    mr: 'आवाज ऐकून मजकूर तपासा आणि गरज असल्यास बदला.',
    hi: 'आवाज सुनकर लिखा हुआ जाँचें और जरूरत हो तो बदलें।',
    en: 'Check the transcribed text and edit if needed.',
  },
  checkBtn: { mr: 'पुढे: तपासा', hi: 'आगे: जाँचें', en: 'Next: Check' },
  analyzing: { mr: 'समजून घेत आहे...', hi: 'समझ रहे हैं...', en: 'Understanding...' },
  photoTitle: { mr: 'फोटो जोडा', hi: 'फोटो जोड़ें', en: 'Add a photo' },
  photoHint: { mr: 'ऐच्छिक — समस्येचा फोटो काढा', hi: 'वैकल्पिक — समस्या की फोटो खींचें', en: 'Optional — snap the problem' },
  photoDone: { mr: 'फोटो जोडला', hi: 'फोटो जुड़ गया', en: 'Photo added' },
  changePhoto: { mr: 'फोटो बदला', hi: 'फोटो बदलें', en: 'Change photo' },
  remove: { mr: 'काढा', hi: 'हटाएँ', en: 'Remove' },
  reviewTitle: { mr: 'हे बरोबर आहे का?', hi: 'क्या यह सही है?', en: 'Is this correct?' },
  reviewSub: {
    mr: 'आम्ही तुमचे म्हणणे ऐकले. खाली पहा आणि हो म्हणा.',
    hi: 'हमने आपकी बात समझी। नीचे देखें और हाँ कहें।',
    en: 'We understood your complaint. Check and confirm.',
  },
  listen: { mr: 'ऐका', hi: 'सुनें', en: 'Listen' },
  listening: { mr: 'ऐकवत आहे...', hi: 'सुनाया जा रहा है...', en: 'Reading aloud...' },
  deptLabel: { mr: 'कोण करेल?', hi: 'कौन करेगा?', en: 'Who will fix it' },
  placeLabel: { mr: 'कुठे?', hi: 'कहाँ?', en: 'Where' },
  issueLabel: { mr: 'काय समस्या?', hi: 'क्या समस्या?', en: 'What issue' },
  understood: { mr: 'चांगले समजले', hi: 'अच्छी तरह समझा', en: 'Understood clearly' },
  partially: { mr: 'थोडे स्पष्ट करा', hi: 'थोड़ा स्पष्ट करें', en: 'Add a little detail' },
  confirmSend: { mr: 'हो, तक्रार पाठवा', hi: 'हाँ, शिकायत भेजें', en: 'Yes, send complaint' },
  sending: { mr: 'पाठवत आहे...', hi: 'भेज रहे हैं...', en: 'Sending...' },
  editText: { mr: 'बदलायचे आहे', hi: 'बदलना है', en: 'Edit' },
  back: { mr: 'मागे', hi: 'पीछे', en: 'Back' },
  moreQuestions: { mr: 'अधिक माहिती (ऐच्छिक)', hi: 'अधिक जानकारी (वैकल्पिक)', en: 'More details (optional)' },
  missingTitle: { mr: 'जागेचे नाव सांगा', hi: 'जगह का नाम बताएँ', en: 'Tell us the place' },
  missingSub: {
    mr: 'गाव, तालुका किंवा परिसराचे नाव निवडा.',
    hi: 'गाँव, तालुका या मोहल्ले का नाम चुनें।',
    en: 'Choose your village, taluka or area.',
  },
  addDetail: { mr: 'जोडा', hi: 'जोड़ें', en: 'Add' },
  detailPlaceholder: {
    mr: 'गाव / परिसर / खूण...',
    hi: 'गाँव / मोहल्ला / पहचान...',
    en: 'Village / area / landmark...',
  },
  successTitle: { mr: 'तक्रार नोंदवली गेली!', hi: 'शिकायत दर्ज हो गई!', en: 'Complaint registered!' },
  successSub: {
    mr: 'तुमचा नंबर जपून ठेवा. खालील बटण दाबून पुढे काय होते ते पहा.',
    hi: 'अपना नंबर संभालकर रखें। नीचे का बटन दबाकर देखें आगे क्या होगा।',
    en: 'Save your number. Tap below to see what happens next.',
  },
  successListen: { mr: 'नंबर ऐका', hi: 'नंबर सुनें', en: 'Hear the number' },
  successTrack: { mr: 'माझी तक्रार पहा', hi: 'मेरी शिकायत देखें', en: 'Track my complaint' },
  fileAnother: { mr: 'अजून एक तक्रार', hi: 'एक और शिकायत', en: 'File another' },
  publicTrace: { mr: 'नोंद पहा', hi: 'रिकॉर्ड देखें', en: 'View trace' },
  trackTitle: { mr: 'माझ्या तक्रारी', hi: 'मेरी शिकायतें', en: 'My complaints' },
  trackSub: {
    mr: 'तुमच्या तक्रारीच्या नंबरवर टॅप करा आणि स्थिती पहा.',
    hi: 'अपनी शिकायत के नंबर पर टैप करें और स्थिति देखें।',
    en: 'Tap a complaint to see its live status.',
  },
  searchId: { mr: 'तक्रार नंबर टाका', hi: 'शिकायत नंबर डालें', en: 'Enter complaint number' },
  searchBtn: { mr: 'शोधा', hi: 'खोजें', en: 'Find' },
  all: { mr: 'सर्व', hi: 'सभी', en: 'All' },
  pending: { mr: 'चालू', hi: 'चालू', en: 'Open' },
  resolved: { mr: 'सोडवले', hi: 'हल हुआ', en: 'Done' },
  escalated: { mr: 'पुन्हा उघडले', hi: 'फिर खुला', en: 'Escalated' },
  noComplaints: { mr: 'अजून कोणतीही तक्रार नाही', hi: 'अभी कोई शिकायत नहीं', en: 'No complaints yet' },
  noComplaintsSub: {
    mr: 'बोलून तक्रार नोंदवा — दोन मिनिटांत होईल.',
    hi: 'बोलकर शिकायत दर्ज करें — दो मिनट में हो जाएगा।',
    en: 'Speak a complaint — it takes two minutes.',
  },
  open: { mr: 'उघडा', hi: 'खोलें', en: 'Open' },
  close: { mr: 'बंद', hi: 'बंद', en: 'Close' },
  confirmResolved: { mr: 'हो, समस्या सुटली', hi: 'हाँ, समस्या हल हो गई', en: 'Yes, it is fixed' },
  dispute: {
    mr: 'समस्या बाकी आहे? तिकीट पुन्हा उघडा',
    hi: 'समस्या बाकी है? टिकट फिर से खोलें',
    en: 'Still have an issue? Reopen ticket',
  },
  disputePlaceholder: {
    mr: 'अजून काय बाकी आहे? (ऐच्छिक)',
    hi: 'अभी क्या बाकी है? (वैकल्पिक)',
    en: 'Tell us what is still wrong (optional)',
  },
  emergency: { mr: 'तातडीची मदत हवी?', hi: 'तुरंत मदद चाहिए?', en: 'Need emergency help?' },
  call112: { mr: '112 वर कॉल करा', hi: '112 पर कॉल करें', en: 'Call 112' },
  offlineSaved: { mr: 'मोबाइलवर सेव्ह झाले', hi: 'फोन में सेव हो गया', en: 'Saved on this device' },
  offlineSub: {
    mr: 'इंटरनेट आल्यावर आपोआप पाठवले जाईल.',
    hi: 'इंटरनेट आते ही अपने आप भेज दिया जाएगा।',
    en: 'It will be sent automatically when you are online.',
  },
  retryNow: { mr: 'आता पाठवा', hi: 'अभी भेजें', en: 'Send now' },
  draftSaved: { mr: 'मसुदा सेव्ह झाला', hi: 'ड्राफ्ट सेव हो गया', en: 'Draft saved' },
  saveDraft: { mr: 'मसुदा सेव्ह करा', hi: 'ड्राफ्ट सेव करें', en: 'Save draft' },
  resumeDraft: { mr: 'सेव्ह केलेला मसुदा उघडा', hi: 'सेव किया ड्राफ्ट खोलें', en: 'Resume saved draft' },
  deleteDraft: { mr: 'मसुदा काढा', hi: 'ड्राफ्ट हटाएँ', en: 'Delete draft' },
  advanced: { mr: 'सविस्तर पर्याय', hi: 'विस्तृत विकल्प', en: 'Detailed desk' },
  simple: { mr: 'सोपा मार्ग', hi: 'आसान तरीका', en: 'Easy mode' },
  you: { mr: 'तुम्ही', hi: 'आप', en: 'You' },
  guideName: { mr: 'न्याय मित्र', hi: 'न्याय मित्र', en: 'Nyaya Mitra' },
  online: { mr: 'ऑनलाइन', hi: 'ऑनलाइन', en: 'online' },
  chatHello: {
    mr: 'नमस्ते! मी तुमचा न्याय मित्र. काय अडचण आहे? माईक दाबून बोला किंवा खालील चित्र निवडा.',
    hi: 'नमस्ते! मैं आपका न्याय मित्र. क्या परेशानी है? माइक दबाकर बोलिए या नीचे चित्र चुनिए.',
    en: 'Hello! I am your Nyaya Mitra. What is wrong? Tap the mic to speak or pick a picture below.',
  },
  chatPicked: { mr: 'मला समजले. आता तुमच्या गावाचे नाव सांगा.', hi: 'मैं समझ गया. अब अपने गाँव का नाम बताइए.', en: 'Got it. Now tell me your village name.' },
  chatReview: { mr: 'मी तक्रार तयार केली. खाली पहा — बरोबर असेल तर हिरवा बटण दाबा.', hi: 'मैंने शिकायत तैयार की. नीचे देखें — सही हो तो हरा बटन दबाएँ.', en: 'I prepared your complaint. Check below and tap green if correct.' },
  chatDone: { mr: 'तक्रार पाठवली गेली. धन्यवाद!', hi: 'शिकायत भेज दी गई. धन्यवाद!', en: 'Complaint sent. Thank you!' },
  stamp1: { mr: 'फॉर्म नको', hi: 'कोई फॉर्म नहीं', en: 'No forms' },
  stamp2: { mr: 'फक्त बोला', hi: 'बस बोलिए', en: 'Just speak' },
  stamp3: { mr: 'पावती मिळेल', hi: 'रसीद मिलेगी', en: 'You get a receipt' },
  secure: { mr: 'तुमची माहिती सुरक्षित', hi: 'आपकी जानकारी सुरक्षित', en: 'Your details stay private' },
  emergencyNote: {
    mr: 'जर कोणाला धोका असेल तर आधी 112 वर कॉल करा.',
    hi: 'अगर किसी को खतरा है तो पहले 112 पर कॉल करें।',
    en: 'If someone is in danger, call 112 first.',
  },
  helpBody: {
    mr: '1. माईक दाबा  2. आपली अडचण सांगा  3. हिरवे बटण दाबा. काहीच समजले नाही तर घरातील कोणालाही मदत करायला सांगा.',
    hi: '1. माइक दबाएँ  2. अपनी परेशानी बताएँ  3. हरा बटन दबाएँ. कुछ समझ न आए तो घर में किसी से मदद लें.',
    en: '1. Tap mic  2. Say your problem  3. Tap the green button. If stuck, ask someone at home to help.',
  },
  photoAlt: { mr: 'समस्येचा फोटो', hi: 'समस्या की फोटो', en: 'Problem photo' },
  noPhoto: { mr: 'फोटो नाही', hi: 'फोटो नहीं', en: 'No photo' },
  safetyNote: {
    mr: 'गोपनीय तक्रारीत तुमचे नाव लपवले जाईल.',
    hi: 'गोपनीय शिकायत में आपका नाम छिपाया जाएगा।',
    en: 'Your identity is masked on sensitive cases.',
  },
  readbackLabel: { mr: 'तुमचे म्हणणे', hi: 'आपकी बात', en: 'Your complaint' },
  transcriptLabel: { mr: 'तुमचा आवाज', hi: 'आपकी आवाज़', en: 'Your voice' },
  goHome: { mr: 'सुरुवातीला जा', hi: 'शुरुआत पर जाएँ', en: 'Go home' },
};
