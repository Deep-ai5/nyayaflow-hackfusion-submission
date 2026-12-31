// Written after the V4 vocabulary changes. Keep the first result in the release
// notes, including mistakes. No examples from this list are loaded by the app.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractIntakeDeterministicFallback } from '../../Backend/src/agents/geminiClient.ts';
import { evaluatePolicy } from '../../Backend/src/controlPlane/policyEngine.ts';
import { filenames, snapshot } from '../../Backend/src/workflow/policy.ts';

const items = [
  ['mr', 'C002', 'किनवटला पदपथावरच्या फरशा उखडल्या आहेत'],
  ['mr', 'C004', 'मुखेडमध्ये आठवड्यातून फक्त एकदा नळाला पाणी येते'],
  ['mr', 'C006', 'देगलूरच्या बाजारात कचरा उचलायला कोणी आलेच नाही'],
  ['mr', 'C031', 'लोहा पुलाचा कठडा तुटल्यामुळे वाहनांना धोका आहे'],
  ['mr', 'C040', 'शाळेत सोमवारपासून पोषण आहार मिळत नाही, भोकर'],
  ['mr', 'C043', 'नांदेडमध्ये उघड्या मॅनहोलवर झाकण लावा'],
  ['mr', 'C057', 'कर भरून पाच दिवस झाले तरी पावती मिळाली नाही'],
  ['mr', 'C059', 'आजीला दोन महिन्यांपासून पेन्शन येत नाही, कंधार'],
  ['hi', 'C003', 'भोकर बस स्टैंड के नीचे पानी का पाइप फट गया है'],
  ['hi', 'C008', 'नाली जाम है और पानी घर तक आ गया है, उमरी'],
  ['hi', 'C010', 'बिजली का तार स्कूल की बाड़ पर गिर गया, नांदेड'],
  ['hi', 'C034', 'बाजार के रास्ते पर पेड़ गिरा हुआ है, माहूर'],
  ['hi', 'C041', 'कल रात बारिश में पुलिया टूट गई, किनवट'],
  ['hi', 'C045', 'सरकारी अस्पताल की लिफ्ट ठप है, कंधार'],
  ['hi', 'C049', 'मेरे राशन कार्ड पर जन्म तारीख गलत लिखी है'],
  ['hi', 'C056', 'बच्चों का टीकाकरण शिविर आज भी नहीं लगा, हदगाव'],
  ['en', 'C001', 'Potholes leave no space for cycles on the road outside the clinic'],
  ['en', 'C005', 'Brown water and grit are coming through every tap in our lane'],
  ['en', 'C036', 'Used syringes on the pavement beside the Nanded civil hospital'],
  ['en', 'C038', 'The traffic lights at the bus stand are stuck on amber'],
  ['en', 'C044', 'A split tree limb hangs above the entrance to our school'],
  ['en', 'C047', 'Since changing phones I am locked out of the benefits portal'],
  ['en', 'C051', 'They dug up the road last week and never filled the trench'],
  ['en', 'C055', 'The new pavement has no tactile tiles for blind pedestrians'],
  ['mixed', 'C009', 'Wazirabad main road वर streetlight तीन रात्रीपासून बंद आहे'],
  ['mixed', 'C025', 'Loha ration shop pe anaaj nahi mila'],
  ['mixed', 'C032', 'Kinwat में tanker नहीं पहुंचा, सबके ड्रम खाली हैं'],
  ['mixed', 'C039', 'Nanded मध्ये पीक पाहणी अजून बाकी, अर्ज online केला होता'],
  ['mixed', 'C042', 'Station के बाहर public tap का handle टूट गया है'],
  ['mixed', 'C050', 'गावाची bus service suspended आहे, शाळेत कसे जायचे'],
  ['mixed', 'C052', 'नांदेड water meter च्या खाली लगातार पाणी गळतंय'],
  ['mixed', 'C058', 'Cycle track पर रोज गाड़ियाँ park करते हैं'],
];
const { categories } = snapshot(
  4,
  Object.fromEntries(filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V4/${f}`, 'utf8')])),
);
const results = items.map(([lang, expected, text]) => {
  const d = extractIntakeDeterministicFallback({ text, categories });
  const category = categories.find((c) => c.category_id === d.proposed_category_id) ?? null;
  const gate = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    autonomyMode: 'GUARDED',
    category,
    confidence: d.confidence,
    usedDeterministicFallback: d.used_deterministic_fallback,
  });
  assert.notEqual(gate.decision, 'ALLOW');
  return { lang, expected, predicted: d.proposed_category_id, hit: expected === d.proposed_category_id };
});
for (const lang of new Set(items.map((c) => c[0]))) {
  const rows = results.filter((r) => r.lang === lang);
  console.log(lang, rows.filter((r) => r.hit).length, '/', rows.length);
}
console.table(results.filter((r) => !r.hit));
console.log('V4:', results.filter((r) => r.hit).length, '/', items.length, '; all fallback dispatches held');
