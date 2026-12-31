import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractIntakeDeterministicFallback as extract } from '../../Backend/src/agents/geminiClient.ts';
import { filenames, snapshot } from '../../Backend/src/workflow/policy.ts';

// A separate, hand-written transfer probe, without any policy_cases or retrieval examples.
const cases = [
  ['C001', 'नांदेड वजिराबादमध्ये मोठे खड्डे आहेत, school bus अडते. कृपया दुरुस्ती करा.'],
  ['C003', 'हदगाव में स्कूल के पीछे पानी की पाइप लीक हो रही है'],
  ['C005', 'The water is muddy at the clinic tap in Loha'],
  ['C009', 'Kinwat, दिवे बंद, streetlights out near the bus depot'],
  ['C008', 'नांदेड स्टेशनच्या मागे गटार भरले, दुकानात पाणी येते'],
  ['C010', 'There is a sparking wire beside the school gate in Kinwat'],
  ['C006', 'नांदेडला घंटागाडी तीन दिवस आली नाही'],
  ['C014', 'कंधार सातबारा उताऱ्यावर नाव चुकीचे आहे'],
  ['C025', 'राशन दुकान पर गेहूँ नहीं मिला, लोहा'],
  ['C023', 'हदगावच्या कालव्यात माती साचली आहे'],
  ['C031', 'The bridge railing has snapped on the road to Loha'],
  ['C032', 'Our scheduled tanker delivery was missed at Kinwat'],
  ['C034', 'Fallen tree blocking the lane near Nanded market'],
  ['C038', 'At Nanded station the traffic signal stays red all day'],
  ['C040', 'School meal supply interrupted again in Hadgaon'],
];
const { categories } = snapshot(
  4,
  Object.fromEntries(filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V4/${f}`, 'utf8')])),
);
const rows = cases.map(([expected, text]) => {
  const result = extract({ text, categories });
  return { expected, predicted: result.proposed_category_id, confidence: result.confidence };
});
console.table(rows);
console.log(
  'V4 strict matches:',
  rows.filter((r) => r.expected === r.predicted).length,
  '/',
  rows.length,
  '; fallback always requires review',
);
assert.equal(rows[0].predicted, 'C001');
for (const text of ['something is off', 'इथे समस्या आहे', 'वो वाला काम', '???'])
  assert.ok(extract({ text, categories }).confidence < 0.72);
