import assert from 'node:assert/strict';
import test from 'node:test';
import { computePriority, detectCommunityAndHazardCues } from './priorityEngine.ts';

const baseline = { urgency: 'Medium', category: null, distinctCitizensInIncident: 1 };

test('Marathi inflections and repeated English translations count once per cue', () => {
  const result = computePriority({
    ...baseline,
    text: 'गावातील रहिवाशांना शाळेजवळ गढूळ पाणी मिळते. Muddy water near school.',
    communityScope: true,
  });
  assert.deepEqual(result.hazard_cues, ['Water contamination risk', 'Hospital/school/child impact']);
  assert.equal(result.severity_score, 3);
  assert.equal(result.population_score, 0.766);
  assert.ok(result.reasons.some(reason => reason.includes('Village/ward/colony scope')));
});

test('Devanagari hazards and community scope work without an English translation', () => {
  const cues = detectCommunityAndHazardCues('गांव के लोगों को अस्पताल के पास विद्युत तार से शॉक लगा।');
  assert.deepEqual(cues.hazardCues, ['Electrical hazard', 'Hospital/school/child impact']);
  assert.equal(cues.communityCues.length, 2);
  assert.equal(cues.isCommunityScope, true);
  assert.deepEqual(detectCommunityAndHazardCues('पूर, दूषित पाणी आणि धमकी').hazardCues, [
    'Water contamination risk', 'Immediate safety threat', 'Flooding/structural hazard',
  ]);
});

test('a school mention raises severity without also implying community-wide impact', () => {
  const text = 'The classroom roof at the government school near Vazirabad needs repair.';
  for (const report of [text, 'शाळेच्या छताची दुरुस्ती करावी.']) {
    const result = computePriority({ ...baseline, text: report });
    assert.equal(result.severity_score, 3);
    assert.equal(result.total_score, 1.883);
    assert.equal(result.band, 'P3');
  }
  const widespread = computePriority({ ...baseline, text: `${text} Multiple families are affected.` });
  assert.equal(widespread.band, 'P2');
});

test('inferred community impact works with a false flag and respects the population cap', () => {
  const text = 'Open manhole affects the whole lane in this ward';
  const result = computePriority({ ...baseline, text, communityScope: false });
  const explicit = computePriority({ ...baseline, text: 'Issue', communityScope: true });
  assert.equal(result.population_score, explicit.population_score);
  assert.deepEqual(result.hazard_cues, ['Flooding/structural hazard']);
  assert.equal(computePriority({ ...baseline, text, distinctCitizensInIncident: 500 }).population_score, 2);
});

test('unrelated words containing cue fragments do not raise priority', () => {
  const cues = detectCommunityAndHazardCues('काम पूर्ण झाले. संपूर्ण अहवाल. Forward the marketing request.');
  assert.deepEqual(cues, { hazardCues: [], communityCues: [], isCommunityScope: false });
});
