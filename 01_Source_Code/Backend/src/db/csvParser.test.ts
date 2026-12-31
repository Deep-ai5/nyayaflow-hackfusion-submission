import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadSeedDatasetsFromDisk,
  parseCaseHistoryCsv,
  parseCategoryMasterCsv,
  parseCsvRecords,
  parseDepartmentDirectoryCsv,
} from './csvParser.ts';

test('seed files load 30 categories, 20 departments and 800 cases with valid references', () => {
  const { categories, departments, history } = loadSeedDatasetsFromDisk();
  assert.equal(categories.length, 30);
  assert.equal(departments.length, 20);
  assert.equal(history.length, 800);
  const deptIds = new Set(departments.map((d) => d.department_id));
  const catIds = new Set(categories.map((c) => c.category_id));
  for (const c of categories) assert.ok(deptIds.has(c.responsible_department_id));
  for (const h of history) {
    assert.ok(catIds.has(h.category_id));
    assert.ok(deptIds.has(h.department_id));
  }
});

const categoryHeader = 'category_id,category,subcategory,responsible_department_id,sla_days,sensitive,identity_hiding,default_priority,auto_resolution_allowed';
const category = 'C001,Roads,Potholes,D001,5,False,False,HIGH,True';
const departmentHeader = 'department_id,department_name,contact_channel,mock_webhook_id,is_real_contact';
const department = 'D001,Public Works,Mock,MOCK-1,False';
const historyHeader = 'grievance_id,complaint_text,category_id,department_id,broad_location_taluka,submission_date,status';
const history = 'GRV-90001,Pothole on road,C001,D001,Nanded,2025-01-01,Submitted';

for (const [parse, header, row] of [
  [parseCategoryMasterCsv, categoryHeader, category],
  [parseDepartmentDirectoryCsv, departmentHeader, department],
  [parseCaseHistoryCsv, historyHeader, history],
] as const) {
  const [id] = header.split(',');
  test(`${id}: require a complete header, data rows and unique nonblank IDs`, () => {
    assert.throws(() => parse('\uFEFF  '), /empty content/);
    assert.throws(() => parse(`${header}\n`), /zero data rows/);
    assert.throws(() => parse(`${id}\nexample`), /missing required column/);
    assert.throws(() => parse(`${header}\n${row.replace(/^[^,]+/, ' ')}`), new RegExp(`missing ${id}`));
    assert.throws(() => parse(`${header}\n${row}\n ${row}`), new RegExp(`Duplicate ${id} .*row 3`));
    assert.equal(parse(`${header}\n${row}`).length, 1);
  });
}

test('reject missing references and blank department names', () => {
  assert.throws(() => parseCategoryMasterCsv(`${categoryHeader}\n${category.replace('D001', '')}`), /missing responsible_department_id/);
  assert.throws(() => parseDepartmentDirectoryCsv(`${departmentHeader}\n${department.replace('Public Works', '')}`), /missing department_name/);
  assert.throws(() => parseCaseHistoryCsv(`${historyHeader}\n${history.replace('C001', '')}`), /missing category_id/);
  assert.throws(() => parseCaseHistoryCsv(`${historyHeader}\n${history.replace('D001', '')}`), /missing department_id/);
});

test('seed validation rejects the compact policy directory and date-only history projections', () => {
  const compact = 'department_id,department_name,mock_webhook_id,is_real_contact\nD001,Works,MOCK-1,False';
  const dates = 'submission_date,resolution_date\n2025-01-01T10:00Z,2025-01-01T10:30Z';
  assert.equal(parseDepartmentDirectoryCsv(compact)[0].department_id, 'D001');
  assert.equal(parseCaseHistoryCsv(dates)[0].resolution_hours, 0.5);
  assert.throws(() => parseDepartmentDirectoryCsv(compact, { seed: true }), /contact_channel/);
  assert.throws(() => parseCaseHistoryCsv(dates, { seed: true }), /grievance_id/);
});

test('category SLA remains a positive integer of at most five digits', () => {
  for (const sla of ['', '0', '1.5', '1e2', '100000']) {
    assert.throws(() => parseCategoryMasterCsv(`${categoryHeader}\n${category.replace(',5,', `,${sla},`)}`), /invalid SLA/);
  }
});

test('generic CSV parsing enforces row width, header uniqueness and closing quotes', () => {
  assert.throws(() => parseCsvRecords('a,b\n1'), /wrong column count/);
  assert.throws(() => parseCsvRecords('a,a\n1,2'), /repeated CSV header/);
  assert.throws(() => parseCsvRecords('a,b\n1,"unfinished'), /Unterminated/);
  const [record] = parseCsvRecords('\uFEFFid,text\r\n1,"a, b\n""quoted"""');
  assert.equal(record.text, 'a, b\n"quoted"');
  assert.equal(Object.getPrototypeOf(record), null);
});
