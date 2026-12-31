import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { effective, filenames, snapshot } from '../../Backend/src/workflow/policy.ts';
import { parseCsvRecords } from '../../Backend/src/db/csvParser.ts';
const root = process.argv[2];
for (const [version, locals, review, inspection, followUps] of [
  [2, 2000, 3602, 400, 2417],
  [3, 2000, 4190, 480, 4020],
  [4, 1990, 4210, 534, 4094],
]) {
  const s = snapshot(
    version,
    Object.fromEntries(filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V${version}/${f}`, 'utf8')])),
  );
  const cases = parseCsvRecords(
    root
      ? readFileSync(`${root}/V${version}/policy_cases.csv`, 'utf8')
      : gunzipSync(readFileSync(`Database/fixtures/policy/V${version}/policy_cases.csv.gz`)).toString(),
  );
  let hits = 0,
    manual = 0,
    road = 0,
    followUp = 0;
  for (const row of cases) {
    const c = s.categories.find((x) => x.category_id === row.category_id)!;
    const e = effective(s, c, row.taluka, JSON.parse(row.answers_json));
    const local = s.rules[`${row.category_id}:${row.taluka}`];
    assert.equal(e.category.sla_days, local?.sla_days ?? c.sla_days, row.test_id);
    assert.equal(
      e.category.responsible_department_id,
      local?.department_id ?? c.responsible_department_id,
      row.test_id,
    );
    assert.equal(
      e.review,
      !!(local?.review || c.sensitive || c.identity_hiding || !c.auto_resolution_allowed),
      row.test_id,
    );
    if (local) hits++;
    if (e.review) manual++;
    if (e.category.responsible_department_id === 'D021') road++;
    if (e.missing.length) followUp++;
  }
  assert.deepEqual([cases.length, hits, manual, road, followUp], [8000, locals, review, inspection, followUps]);
  console.log({ version, cases: cases.length, hits, manual, road, followUp });
}
