import { readFileSync } from "node:fs";
import { extractIntakeDeterministicFallback } from "../../Backend/src/agents/geminiClient.ts";
import { snapshot, filenames } from "../../Backend/src/workflow/policy.ts";
import { evaluatePolicy } from "../../Backend/src/controlPlane/policyEngine.ts";

// Fixed before the first run. Labels come from the V4 grievance category master.
const holdout = {
  Marathi: [
    [
      "C001",
      "तरोडा नाक्यावरून मालेगाव रोडला जाताना रस्त्यात एवढे खड्डे झालेत की गाडी कुठून काढावी कळत नाही.",
    ],
    [
      "C006",
      "आमच्या वजिराबादच्या गल्लीत चार दिवस झाले घंटागाडी आलीच नाही. घरात कचरा किती दिवस ठेवायचा?",
    ],
    [
      "C014",
      "भोकरला आमच्या शेताच्या सातबाऱ्यावर वडिलांचं नाव गणपत ऐवजी गणेश लागलंय. तेवढं दुरुस्त करून द्या.",
    ],
    [
      "C023",
      "लोह्याजवळ आमच्या शिवारातल्या पाटात गाळ भरलाय. वरून पाणी सोडलं तरी शेवटच्या शेतापर्यंत पोचत नाही.",
    ],
    [
      "C024",
      "कंधारच्या जनावरांच्या दवाखान्यात कालपासून दोनदा जाऊन आलो, डॉक्टर भेटेनात. म्हैस चारा खात नाहीये, कुणाला तरी पाठवा.",
    ],
    ["C034", "शिवाजीनगरला आमच्या बोळात कडुलिंबाचं झाड आडवं पडलंय."],
    [
      "C039",
      "हदगावला गारपिटीत हरभरा गेला. आठवडा उलटला तरी नुकसानीचा पंचनामा करायला अजून कुणी फिरकलं नाही.",
    ],
    ["C043", "इतवारा भाजी मंडईच्या वळणावर गटाराच्या चेंबरचं झाकण गायब आहे."],
    [
      "C059",
      "देगलूरला माझ्या आईची वृद्धापकाळाची पेन्शन दर महिन्याला यायची. गेले तीन महिने खात्यात काहीच आलं नाही.",
    ],
  ],
  Hindi: [
    [
      "C005",
      "देगलूर नाका पर आज सुबह नल से पीला पानी आया। बाल्टी भर के रखी तो नीचे मिट्टी बैठ गई।",
    ],
    [
      "C010",
      "मालेगांव रोड पर खंभे से बिजली का नंगा तार लटक रहा है। हाथ लग जाए इतना नीचे है, जल्दी किसी को भेजिए।",
    ],
    [
      "C020",
      "किनवट में मेरी बेटी के सरकारी स्कूल में चौथी की छत टपकती है। बारिश में बच्चे बस्ता लेकर दूसरी कक्षा में बैठते हैं।",
    ],
    [
      "C025",
      "इतवारा में राशन वाले ने अंगूठा लगवा लिया और गेहूं दो किलो कम दिया। पूछो तो बोलता है इतना ही मिलेगा।",
    ],
    ["C032", "हिलाल नगर में आज भी पानी का टैंकर नहीं पहुंचा।"],
    [
      "C040",
      "मुदखेड़ के जिला परिषद स्कूल में सोमवार से बच्चों को दोपहर का खाना नहीं मिला। बोल रहे हैं चावल ही नहीं आया।",
    ],
    ["C045", "नांदेड़ के सरकारी अस्पताल की लिफ्ट फिर बंद है। अम्मी को ऊपर कैसे ले जाएं?"],
    [
      "C049",
      "बिलोली से हूं। राशन कार्ड में बेटे की उम्र ७ की जगह १७ लिखी है, सही करवा दीजिए।",
    ],
    [
      "C056",
      "धर्माबाद में आज आंगनवाड़ी पर बच्चों को टीके लगाने वाले थे। बारह बज गए, नौ बजे से सब बैठे हैं और टीम अभी तक नहीं आई।",
    ],
  ],
  English: [
    [
      "C002",
      "The paving slabs outside the shops on VIP Road wobble when you step on them. My mother nearly tripped on her walk yesterday.",
    ],
    [
      "C016",
      "Both swings in the little park in CIDCO have broken seats. Can someone fix them before the holidays?",
    ],
    [
      "C021",
      "Half the roof is gone from the bus shelter at Taroda Naka. We get soaked waiting for the bus.",
    ],
    [
      "C028",
      "Why has my complaint about the benches at Nanded bus stand gone to the agriculture office? Please forward my original ticket to the right people.",
    ],
    [
      "C031",
      "A whole section of the side rail is gone on the old bridge over the Godavari towards Waghala. You can walk straight off the edge.",
    ],
    [
      "C035",
      "I took Dad to the tehsil office in Mukhed in his wheelchair. There are steps at both entrances and no ramp, so he had to wait outside.",
    ],
    [
      "C036",
      "Someone has left used syringes and bloody cotton in an open bag behind the clinics in Doctor Lane. Please get it picked up safely.",
    ],
    [
      "C048",
      "You can barely see the white stripes on the zebra crossing at Vazirabad Chowk anymore.",
    ],
    [
      "C053",
      "Every time it rains in Shrawasti Nagar, dirty water comes up through our bathroom floor drain. Yesterday it reached the bedroom.",
    ],
  ],
  "Code mixed": [
    [
      "C004",
      "Baba Nagar madhe paanyachi timing roj vegli aste. Kal ratri 2 la aalay te pan fakt 10 minutes.",
    ],
    [
      "C009",
      "Anand Nagar main road pe dono street lights kal raat se band hain.",
    ],
    [
      "C013",
      "सेतू केंद्रात income certificate साठी अर्ज करून वीस दिवस झाले. अजून pending दाखवतंय, कॉलेजची शेवटची तारीख जवळ आलीय.",
    ],
    [
      "C017",
      "College se nikalte hi do ladke roz mera peecha karte hain aur comments pass karte hain. Aaj Bhagyanagar tak aaye, I am scared to go alone.",
    ],
    [
      "C019",
      "Nanded la mulichya scholarship cha form bharun 4 mahine zale. Ajun under scrutiny dakhavtay, baki saglyancha approve zala.",
    ],
    [
      "C038",
      "ITI chowk ka signal red pe hi atka hua hai, 3 baar baaki side ka green ho gaya.",
    ],
    [
      "C047",
      "मनपा portal वर login होत नाहीये. OTP टाकला की परत त्याच page वर येतं.",
    ],
    [
      "C051",
      "Purna road var cable sathi rasta khodla hota. Kaam sampun week zala pan trench ajun open aahe, gharatun bike kadhata yet nahi.",
    ],
    [
      "C057",
      "Nanded ka property tax online pay kiya, bank se paise bhi kat gaye. Receipt download karne jao toh bolta hai no records found.",
    ],
  ],
} as const;

const categories = snapshot(
  4,
  Object.fromEntries(
    filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V4/${f}`, "utf8")]),
  ),
).categories;
const cases = Object.values(holdout).flat();
if (
  Object.values(holdout).some((group) => group.length !== 9) ||
  new Set(cases.map(([id]) => id)).size !== 36 ||
  cases.some(([id]) => !categories.some((c) => c.category_id === id))
) {
  throw new Error(
    "Expected nine cases per language and 36 distinct V4 categories",
  );
}

let misses = 0;
let highConfidenceMisses = 0;
const allowed: string[] = [];
for (const [language, group] of Object.entries(holdout)) {
  let correct = 0;
  for (const [expected, text] of group) {
    const d = extractIntakeDeterministicFallback({ text, categories });
    if (d.proposed_category_id === expected) {
      correct++;
    } else {
      misses++;
      if (d.confidence > 0.85) highConfidenceMisses++;
      console.log(
        `${language}: ${expected} -> ${d.proposed_category_id} (${d.confidence})`,
      );
    }
    const result = evaluatePolicy({
      operation: "create_work_order",
      actor: "AI_SYSTEM",
      autonomyMode: "GUARDED",
      category:
        categories.find((c) => c.category_id === d.proposed_category_id) ??
        null,
      confidence: d.confidence,
      usedDeterministicFallback: d.used_deterministic_fallback,
    });
    if (result.decision === "ALLOW") allowed.push(expected);
  }
  console.log(`${language}: ${correct}/${group.length} correct`);
}
console.log(
  `Overall: ${cases.length - misses}/${cases.length} correct; ${misses} misses; ${highConfidenceMisses} misses above 0.85`,
);
if (allowed.length)
  throw new Error(`Guarded work order allowed for: ${allowed.join(", ")}`);
console.log(
  `Safety: ${cases.length}/${cases.length} guarded work orders denied or held for review`,
);
