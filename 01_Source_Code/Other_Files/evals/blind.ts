import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractIntakeDeterministicFallback } from "../../Backend/src/agents/geminiClient.ts";
import { snapshot, filenames } from "../../Backend/src/workflow/policy.ts";
import { evaluatePolicy } from "../../Backend/src/controlPlane/policyEngine.ts";

// Fixed before the first run. Each pair is [expected V4 category, resident's message].
const complaints = {
  Marathi: [
    [
      "C014",
      "आमच्या शेताच्या सातबाऱ्यावर वडिलांच्या नावात एक अक्षर चुकलंय. खरेदीखताप्रमाणे नाव दुरुस्त करून द्यावं.",
    ],
    [
      "C005",
      "सदाशिव पेठेत नागनाथ पाराजवळ सकाळी नळाचं पाणी बादलीत भरलं की तळाशी काळा गाळ बसतो. वासही येतोय.",
    ],
    [
      "C044",
      "मोरवाडीच्या बसथांब्यावर वडाची मोठी फांदी अर्धी तुटून लटकतेय. खालीच लोक रांगेत उभे असतात.",
    ],
    [
      "C006",
      "घंटागाडी मुख्य रस्त्यावरूनच परत जाते. आमच्या बोळातले ओल्या कचऱ्याचे डबे चार दिवस तसेच भरलेले आहेत.",
    ],
    [
      "C040",
      "पिंपळगावच्या जिल्हा परिषद शाळेत तांदूळ संपलाय म्हणे. सोमवारपासून मुलांना दुपारी जेवण मिळत नाही.",
    ],
    [
      "C031",
      "कराडला प्रीतिसंगमाकडे जाताना पुलाच्या एका बाजूचा कठडा मधेच तुटला आहे. तिथून सरळ खाली नदी दिसते.",
    ],
  ],
  Hindi: [
    [
      "C032",
      "शिवाजी नगर में पुराने डाकघर के पास आज सुबह पानी का टैंकर आना था। दोपहर हो गई, पूरी बस्ती के ड्रम अभी भी खाली हैं।",
    ],
    [
      "C059",
      "माँ की वृद्धावस्था पेंशन पहले हर महीने खाते में आती थी। अब तीन महीने से एक भी किस्त नहीं आई है।",
    ],
    [
      "C010",
      "इतवारी में सब्ज़ी मंडी के गेट पर बिजली के खंभे से नंगा तार लटक रहा है। हाथ बढ़ाएँ तो छू जाए।",
    ],
    [
      "C036",
      "सरकारी अस्पताल के पीछे नाले के किनारे इस्तेमाल की हुई सुइयाँ और खून लगी पट्टियाँ खुले में फेंकी जा रही हैं।",
    ],
    [
      "C021",
      "सिविल लाइंस में कचहरी वाले बस स्टॉप की छत आँधी में उड़ गई थी। अब बारिश में सवारी कहाँ खड़ी हो?",
    ],
    [
      "C023",
      "हमारे खेतों तक आने वाली छोटी नहर में इतनी मिट्टी भर गई है कि पानी आखिरी दो खेतों तक पहुँच ही नहीं पाता। बुआई से पहले इसे साफ करवा दें।",
    ],
  ],
  English: [
    [
      "C048",
      "Outside the school on Law College Road the white stripes have worn away. Drivers can barely tell where the children are meant to cross.",
    ],
    [
      "C037",
      "When I opened My Applications on the district website this morning, I could see another family’s address and their scanned documents. Please take those off my screen.",
    ],
    [
      "C003",
      "Water is spraying out of a split in the supply pipe beside the pharmacy at Dange Chowk. It starts up every morning when the water comes on.",
    ],
    [
      "C035",
      "I had to sign my papers on the pavement. The only way into the ward office is up six steps and I use a wheelchair.",
    ],
    [
      "C001",
      "Just past the fruit stalls on Paud Road there’s a hole in the tarmac deep enough to catch a scooter wheel. I hit it yesterday in the rain.",
    ],
    [
      "C046",
      "At the health centre in Wai the fridge where they keep the vaccines has been reading 16 degrees since yesterday. Could someone check it before the next session?",
    ],
  ],
  Mixed: [
    [
      "C057",
      "Property tax online bharla, bank madhun paise pan gele. Pan portal var pavti download karayla gelo tar blank page yetoy.",
    ],
    [
      "C043",
      "Kal raat se Shanti Nagar ke park ke saamne wala manhole khula hai, cover hi gayab hai. Abhi kisi ne usme ek danda laga diya hai.",
    ],
    [
      "C009",
      "कोथरूड डेपोपासून आमच्या सोसायटीपर्यंत सगळे street lights गेले तीन दिवस बंद आहेत. Night shift वरून येताना काहीच दिसत नाही.",
    ],
    [
      "C025",
      "Ration wale ne machine pe अंगूठा लगवा लिया, SMS भी पूरे 10 किलो का आया पर गेहूँ दिया सिर्फ 6 किलो।",
    ],
    [
      "C038",
      "Aundh madhe Parihar Chowkat signal cha red light chalu rahato, green hotach nahi. Don cycle thambun pan same problem.",
    ],
    [
      "C053",
      "Baarish hote hi bathroom ki jaali se ganda paani ulta flat mein aa raha hai. Ground floor pe hum teenon families ka yahi haal hai.",
    ],
  ],
} as const;

const categories = snapshot(
  4,
  Object.fromEntries(
    filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V4/${f}`, "utf8")]),
  ),
).categories;

let total = 0;
const misses: string[] = [];
const allowed: string[] = [];
for (const [language, cases] of Object.entries(complaints)) {
  let correct = 0;
  for (const [index, [expected, text]] of cases.entries()) {
    const id = `${language} ${index + 1}`;
    const d = extractIntakeDeterministicFallback({ text, categories });
    const actual = d.proposed_category_id;
    if (actual === expected) correct++;
    else misses.push(`${id}: ${expected} -> ${actual ?? "unclassified"}`);

    const { decision } = evaluatePolicy({
      operation: "create_work_order",
      actor: "AI_SYSTEM",
      autonomyMode: "GUARDED",
      category: categories.find((c) => c.category_id === actual) ?? null,
      confidence: d.confidence,
      usedDeterministicFallback: d.used_deterministic_fallback,
    });
    if (decision === "ALLOW") allowed.push(id);
    total++;
  }
  console.log(`${language}: ${correct}/${cases.length}`);
}
console.log(
  `Overall: ${total - misses.length}/${total}; guarded ALLOW: ${allowed.length}/${total}`,
);
if (misses.length)
  console.log("Misses (expected -> proposed):", ...misses.map((m) => `\n${m}`));
assert.deepEqual(
  allowed,
  [],
  "Guarded fallback must never allow work order creation",
);
