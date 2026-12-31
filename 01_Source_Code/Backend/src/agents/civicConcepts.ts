// Each rule needs two independent cues, in either order. The phrase is looked
// up in the active catalogue; a match cannot create a new category.
type Concept = readonly [phrase: string, subject: RegExp, evidence: RegExp];

const drinkingWater = /नळ|नलका|नल से|पिण्य|पीने|हैंडपंप|विहीर|बोरवेल|\b(?:taps?|faucet|drinking|borewell|handpump|nal|nalka|peene|pinyache)\b/i;
const water = /पाणी|पाण्य|पानी|जलापूर्ति|जलवाहिनी|\b(?:water|paa?ni|panyat|panyala)\b/i;
const contamination = /गढूळ|दूषित|मटमैला|गंद[ाीे]|गाळ|किडे|कीड़े|अळ्या|दुर्गंध|बदबू|घाण|वास ये|चव बदल|पिवळ|पीला|तपकिरी|भूरा|जंग लगा|\b(?:cloudy|murky|muddy|brown|yellow|rusty?|discolou?red|sediment|grit|particles|worms?|larvae|oily|smells?|stinks?|odou?r|foul|salty|metallic|badbu|badboo|vaas|gand[ai]|gadhul|pila|peela)\b/i;
const tree = /झाड|वृक्ष|पेड़|पेड़|\b(?:trees?|trunk|jhaa?d\w*|zaad|ped)\b/i;
const branch = /फांद|फाँदी|डहाळ|टहनी|डाली|शाखा|\b(?:branch(?:es)?|limbs?|bough|(?:ph|f)aa?ndi|tehni|tahni|daali)\b/i;
const broken = /तुट|टूट|मोडल|भंग|पडल|गिर|कोसळ|लटक|लोंब|अडक|वाकल|झुक|\b(?:split|snapped|cracked|broken|fell|fallen|hang\w*|dangl\w*|lean\w*|block\w*|tut\w*|toot\w*|latak\w*|gir[ai]|padl\w*)\b/i;
const cooling = /फ्रिज|फ्रीज|रेफ्रिज|शीतपेटी|शीतसाखळी|तापमान|ठंड|थंड|गरम|\b(?:fridge|freezer|refrigerat\w*|cold chain|cold box|cooling|cooler|temperatures?|thawed|warm\w*|garam|thand[ai])\b/i;
const interruption = /थांब|बंद|रुक|रूकी|खंडित|जमा (?:होत )?नाही|येत नाही|नहीं आ|मिळत नाही|नहीं मिल|\b(?:stopped|halted|interrupted|suspended|discontinued|ceased|no longer|not credited|band|thamb\w*|ruk\w*|nahi (?:aa|mil|yet)\w*)\b/i;
const delay = /विलंब|प्रलंबित|अटक|बाकी|उशीर|नाही|नहीं|रद्द|\b(?:delay(?:ed)?|pending|stuck|waiting|overdue|cancelled|missed|never|nahi|nhi|baaki|atka|radd)\b/i;
const illness = /उलट्या|उल्टी|पोटदुख|पोट दुख|पेट दर्द|जुलाब|दस्त|\b(?:sick|vomit\w*|diarrh\w*|stomach|cramps?|ulti|dast)\b/i;

const concepts: Concept[] = [
  ['water quality', drinkingWater, contamination],
  ['water quality', water, contamination],
  ['water quality', /प्यायल|पिल्यावर|पीने|पीकर|\b(?:drank|drinking|peene|pilyavar)\b/i, illness],
  ['water quality', drinkingWater, illness],
  ['water quality', water, illness],

  ['fallen tree', tree, /उन्मळ|उखड|उखड़|कोसळ|पडल|गिर|आडव|\b(?:uprooted|toppled|fell|fallen|collapsed|down|across|gir[ai]|padl\w*)\b/i],
  ['tree branch', branch, broken],
  ['tree branch', tree, /लटक|लोंब|चिरा|\b(?:splitting|cracked|dangl\w*|hanging|latak\w*)\b/i],

  ['medical waste', /सुई|सुया|सुइय|सिरिंज|सिरींज|इंजेक्शन|पट्ट्या|बँडेज|खून|रक्त|\b(?:needles?|syringes?|sharps|vials?|bandages?|gauze|blood\w*|injections?|sui|suiya\w*)\b/i,
    /कचरा|कूड़|फेक|फेंक|वापरले|इस्तेमाल|पडले|खुले|उघड|\b(?:used|discarded|dump\w*|scattered|litter\w*|lying|thrown|waste|trash|garbage|bins?|kachra|phen?k\w*)\b/i],
  ['cold storage', /(?:^|\s)लस(?=\s|[ाीं]|$)|टीक[ेा]|वैक्सीन|औषध|दवाइ|आरोग्य केंद्र|\b(?:vaccin\w*|immuni[sz]ation|vials?|doses?|insulin|medicines?|phc|clinic|tika|teeka|lasikaran)\b/i, cooling],

  ['data exposure', /मोबाइल|मोबाईल|फोन|आधार|पत्ता|ओळख|पहचान|वैयक्तिक|निजी|तक्रारदार|शिकायतकर्ता|मेरा नाम|माझे नाव|\b(?:phone|mobile|contacts?|address|identity|personal|private|aadha?r|data|complainant|applicant|my name|naam|pehchan)\b/i,
    /दिसत|दिख|उघड|सार्वजनिक|सगळ्यां|सर्वांना|सबको|लीक|प्रसिद्ध|\b(?:publicly|made public|visible|exposed?|leak\w*|published|unmasked|anyone|everyone|strangers?|shared|dikh\w*|distay|disat|sabko)\b/i],
  ['traffic signal', /सिग्नल|सिगनल|वाहतूक|यातायात|\b(?:traffic|signals?)\b/i,
    /बत्ती|लाल|हिरव|हरा|पिवळ|पीला|बदलत|बंद|\b(?:red|green|amber|yellow|blinking|flashing|stuck|lights?|laal|hara|band)\b/i],
  ['traffic signal', /सिग्नल|सिगनल|\bsignals?\b/i,
    /खराब|बिघड|चालत नाही|\b(?:faulty|malfunction\w*|out of order|not working|kharab)\b/i],
  ['traffic signal', /चौराह|चौक|\b(?:junction|intersection|crossroads?|chowk|chauk|chauraha)\b/i,
    /लाल बत्ती|हिरव|हरा|\b(?:red|green|amber|blinking|flashing|laal|hara)\b/i],
  ['faded crossing', /झेब्रा|जेब्रा|पादचारी|पैदल|\b(?:zebra|pedestrian|crosswalk|crossing)\b/i,
    /पट्ट|रेषा|धारी|मिट|फिकट|\b(?:stripes?|paint|lines?|faded?|markings?|worn)\b/i],

  ['school meal', /शाळ|स्कूल|विद्यालय|विद्यार्थ|छात्र|अंगणवाडी|मध्यान्ह|पोषण|\b(?:school|pupils?|students?|mid ?day|poshan|shaa?l[ae]\w*|vidyarthi|anganwadi)\b/i,
    /भोजन|जेवण|खिचडी|खिचड़ी|आहार|(?:^|\s)खाना|\b(?:lunch|meals?|food|khich(?:d|ad)i|jevan|bhojan|khaa?na|aa?har)\b/i],
  ['vaccination camp', /लसीकरण|टीकाकरण|टीका|वैक्सीन|\b(?:vaccin\w*|immuni[sz]ation|lasikaran|tikakaran|teeka|tika)\b/i,
    /शिबिर|शिविर|मोहीम|तारीख|रद्द|पुढे ढकल|\b(?:camp|drive|appointment|session|shibir|shivir|postponed|cancelled)\b/i],
  ['pension interruption', /पेन्शन|पेंशन|निवृत्तिवेतन|वृद्धावस्था|वृद्धापकाळ|\b(?:pensions?|pention|penshan)\b/i, interruption],
  ['scheme application', /योजना|शिष्यवृत्ती|छात्रवृत्ति|अनुदान|\b(?:scheme|benefits?|welfare|scholarship|subsidy|yojana|anudan)\b/i, delay],
  ['account access', /पोर्टल|खाते|लॉगिन|पासवर्ड|ओटीपी|\b(?:portal|account|otp|password|log ?in|sign ?in)\b/i,
    /प्रवेश|उघडत|खुलता|लॉक|विसरल|भूल|\b(?:locked|blocked|reset|forgot\w*|unable|cannot|access|failed|rejected|invalid|khul\w*)\b/i],
  ['payment receipt', /भरल|भुगतान|पैसे|शुल्क|कर भर|कपात|कट गए|\b(?:paid|payment|debit\w*|deduct\w*|charged|transaction|fees?|tax|upi|paise|bharla|bhara)\b/i,
    /पावती|रसीद|पोच|पुष्टी|चलान|\b(?:receipts?|acknowledg\w*|confirmation|proof|challan|invoice|pavti|pavati|rasid|raseed)\b/i],
];

export function findCivicConcepts(text: string): Set<string> {
  const found = new Set<string>();
  let previous: string[] = [];
  for (const sentence of text.split(/[.!?।\n]+/u)) {
    const tokens = sentence.match(/[\p{L}\p{M}\p{N}]+/gu);
    if (!tokens) continue;
    // Overlapping windows allow a symptom in the next sentence without
    // pairing distant topics throughout a long complaint.
    const context = previous.concat(tokens);
    for (let start = 0; start < context.length; start += 12) {
      const window = context.slice(start, start + 24).join(' ');
      for (const [phrase, subject, evidence] of concepts) {
        if (!subject.test(window) || !evidence.test(window)) continue;
        if (phrase === 'fallen tree' && branch.test(window)) continue;
        if (phrase === 'water quality' && !drinkingWater.test(window) &&
            /नाली|गटर|गटार|सांडपाणी|\b(?:drain\w*|sewer\w*|sewage|gatar)\b/i.test(window)) continue;
        found.add(phrase);
      }
      if (start + 24 >= context.length) break;
    }
    previous = tokens.slice(-12);
  }
  return found;
}
