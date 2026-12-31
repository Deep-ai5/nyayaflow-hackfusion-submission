import assert from 'node:assert/strict';
import test from 'node:test';
import type { Grievance } from '../../../Other_Files/shared/types';
import { recurrence } from './recurrence.ts';

function report(id: string, category: string, day: number, fixed = false) {
  const date = (d: number) => new Date(Date.UTC(2026, 0, d)).toISOString();
  return {
    id, category_id: category, case_version: 4, taluka: 'Nanded', locality: 'Station Road',
    submitted_at: date(day), status: fixed ? 'RESOLVED' : 'IN_PROGRESS',
    workflow: { repairedAt: fixed ? date(day + 2) : undefined },
  } as Grievance;
}

test('Alternating leaks and road repairs cite the three incidents and keep protected cases out', () => {
  const leak = report('L1', 'C003', 1, true);
  const road = { ...report('R', 'C001', 50, true), taluka: 'नांदेड', locality: ' Station  Road ' };
  const next = report('L2', 'C003', 100);
  const groups = recurrence([
    next, leak, road, leak, { ...report('hidden', 'C008', 62, true), sensitive: true },
    { ...report('outside', 'C001', 74, true), taluka: 'Kinwat' }, report('other', 'C009', 23, true),
  ]);
  assert.equal(groups.filter((x) => x.recurring).length, 1);
  assert.match(groups[0].place, /nanded \/ station road/);
  assert.match(groups[0].hypothesis!, /pipe/);
  assert.deepEqual(groups[0].episodes.map((e) => e.id), ['L1', 'R', 'L2']);
  assert.equal(groups[0].episodes.at(-1)?.version, 4);
  assert.doesNotMatch(JSON.stringify(groups), /outside|hidden/);
  assert.equal(recurrence([leak, road, report('late', 'C003', 182)]).some((x) => x.recurring), false);
});

test('Burst reports and older linked repairs cannot create returns; related drainage is cited once', () => {
  const leak = { ...report('A', 'C003', 1, true), incident_id: 'one' };
  const same = { ...report('B', 'C003', 60, true), incident_id: 'one' };
  const next = report('C', 'C003', 45);
  const latest = report('D', 'C003', 100);
  const rows = [leak, same, next, latest];
  assert.equal(recurrence(rows)[0].recurring, false);
  const groups = recurrence([...rows, report('E', 'C003', 46, true), report('F', 'C008', 70)]);
  assert.equal(groups.filter((x) => x.recurring).length, 1);
  assert.deepEqual(groups[0].episodes.map((e) => e.id), ['A', 'C', 'D']);
  assert.deepEqual(groups[0].supporting.map((e) => e.id), ['E', 'B']);
  assert.deepEqual(groups[0].related.map((e) => e.id), ['F']);
  assert.match(groups[0].hypothesis!, /pipe/);
});
