import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalTaluka } from './taluka.ts';
import type { CategoryMaster } from '../../../Other_Files/shared/types';
import type { Field, Snapshot, Category, Answer } from '../../../Other_Files/shared/workflow';
import { parseCsvRecords, parseCategoryMasterCsv, parseDepartmentDirectoryCsv } from '../db/csvParser.ts';

export const filenames = [
  'department_directory.csv',
  'fields.csv',
  'grievance_category_master.csv',
  'local_rules.csv',
];

// Only load bundled examples. Presets and uploads go through the same parser,
// version sequence, preview digest and transaction in the policy route.
const presets: Record<string, { version: number; invalid?: string }> = {
  v2: { version: 2 },
  v3: { version: 3 },
  v4: { version: 4 },
  bad_duplicate_id: { version: 3, invalid: 'duplicate_id.csv' },
  bad_unknown_department: { version: 3, invalid: 'unknown_department.csv' },
  bad_unsafe_closure: { version: 3, invalid: 'unsafe_closure.csv' },
  bad_unknown_field: { version: 3, invalid: 'unknown_field.csv' },
};

export async function presetSnapshot(preset: unknown) {
  if (typeof preset !== 'string' || !Object.hasOwn(presets, preset)) throw Error('Unknown policy preset');
  const { version, invalid } = presets[preset];
  const files = await Promise.all(filenames.map(async (name) => {
    const path = invalid && name === 'grievance_category_master.csv'
      ? `invalid_V3/${invalid}` : `V${version}/${name}`;
    const text = await readFile(`Database/fixtures/policy/${path}`, 'utf8').catch(() => {
      throw Error('Policy preset unavailable. Upload the four CSV files in Rules & SLA.');
    });
    return [name, text] as const;
  }));
  return snapshot(version, Object.fromEntries(files));
}

const positive = (v: string) => /^[1-9]\d{0,4}$/.test(v);
const flag = (v: string) => v === 'True' || v === 'False';
const list = (s: string) => (s ? s.split('|') : []);
export function snapshot(version: number, files: Record<string, string>): Snapshot {
  if (!Number.isSafeInteger(version) || version < 2) throw Error('Invalid version');
  const hash = createHash('sha256');
  const rows = filenames.map((name) => {
    const text = files?.[name];
    if (typeof text !== 'string') throw Error(`Missing ${name}`);
    hash.update(
      JSON.stringify([
        name,
        text
          .replace(/^\uFEFF/, '')
          .replace(/\r\n/g, '\n')
          .trim(),
      ]),
    );
    try {
      const records = parseCsvRecords(text);
      if (!records.length) throw Error('No records');
      return records;
    } catch (e) {
      throw Error(`${name}: ${(e as Error).message}`);
    }
  });
  const fields: Snapshot['fields'] = Object.create(null),
    rules: Snapshot['rules'] = Object.create(null);
  const keys = rows.map(() => new Set<string>());
  function check(
    n: number,
    id: string,
    required: string,
    validate: (r: Record<string, string>, fail: (why: string) => never) => void,
  ) {
    rows[n].forEach((r, i) => {
      const fail = (why: string): never => {
        throw Error(`${filenames[n]} · row ${i + 2}: ${why}`);
      };
      for (const col of required.split(' ')) if (!Object.hasOwn(r, col)) fail(`missing ${col} header`);
      if (!/^[\w-]+$/.test(r[id]) || !r[id] || Object.hasOwn(Object.prototype, r[id])) fail(`invalid ${id}`);
      const key = n === 3 ? `${r[id]}:${canonicalTaluka(r.taluka)}` : r[id];
      if (keys[n].has(key)) fail(`duplicate ${key}`);
      keys[n].add(key);
      validate(r, fail);
    });
  }
  check(0, 'department_id', 'department_id department_name mock_webhook_id is_real_contact', (r, fail) => {
    if (!r.department_name || !r.mock_webhook_id || r.is_real_contact !== 'False')
      fail('requires named mock department');
  });
  check(1, 'field_id', 'field_id prompt type constraint', (r, fail) => {
    const range = /^(-?\d+)\.\.(-?\d+)$/.exec(r.constraint);
    if (!r.prompt || !['integer', 'boolean', 'enum', 'text'].includes(r.type)) fail('invalid field');
    if (
      r.type === 'integer' &&
      (!range || +range[1] > +range[2] || !range.slice(1).every((v) => Number.isSafeInteger(+v)))
    )
      fail('invalid range');
    const opts = list(r.constraint);
    if (r.type === 'enum' && (!opts.length || opts.includes('') || new Set(opts).size !== opts.length))
      fail('invalid choices');
    if (['boolean', 'text'].includes(r.type) && r.constraint) fail('unexpected constraint');
    fields[r.field_id] = r as Field;
  });
  check(
    2,
    'category_id',
    'category_id category subcategory responsible_department_id sensitive identity_hiding auto_resolution_allowed sla_days required_fields default_priority',
    (r, fail) => {
      if (!keys[0].has(r.responsible_department_id))
        fail(`unknown department ${r.responsible_department_id}`);
      if (
        !r.category ||
        !r.subcategory ||
        !['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(r.default_priority)
      )
        fail('invalid category or priority');
      if (!positive(r.sla_days) || ![r.sensitive, r.identity_hiding, r.auto_resolution_allowed].every(flag))
        fail('invalid SLA or flag');
      if ((r.sensitive === 'True' || r.identity_hiding === 'True') && r.auto_resolution_allowed === 'True')
        fail(`unsafe closure ${r.category_id}`);
      for (const f of list(r.required_fields)) if (!keys[1].has(f)) fail(`unknown field ${f}`);
      if (version >= 3 && !['before_after', 'officer_note'].includes(r.evidence_mode))
        fail('invalid evidence_mode');
      if (
        version >= 4 &&
        (list(r.escalation_hours).length !== 2 || !list(r.escalation_hours).every(positive))
      )
        fail('invalid escalation_hours');
    },
  );
  check(3, 'category_id', 'category_id taluka department_id sla_days require_review', (r, fail) => {
    if (
      !r.taluka ||
      !keys[0].has(r.department_id) ||
      !keys[2].has(r.category_id) ||
      !positive(r.sla_days) ||
      !flag(r.require_review)
    )
      fail('invalid local override');
    rules[`${r.category_id}:${canonicalTaluka(r.taluka)}`] = {
      department_id: r.department_id,
      sla_days: +r.sla_days,
      review: r.require_review === 'True',
    };
  });
  const categories = parseCategoryMasterCsv(files[filenames[2]], version).map((c, i): Category => ({
    ...c,
    fields: list(rows[2][i].required_fields),
    mode: version >= 3 ? (rows[2][i].evidence_mode as Category['mode']) : 'original',
    hours: version >= 4 ? list(rows[2][i].escalation_hours).map(Number) : [24, 12],
  }));
  return {
    version,
    digest: hash.digest('hex'),
    categories,
    departments: parseDepartmentDirectoryCsv(files[filenames[0]]),
    fields,
    rules,
  };
}

export function effective(
  s: Snapshot | undefined,
  c: CategoryMaster,
  taluka: string,
  answers: Record<string, unknown> = {},
) {
  const master = s?.categories.find((x) => x.category_id === c.category_id);
  const rule = s?.rules[`${c.category_id}:${canonicalTaluka(taluka)}`];
  const departmentId = rule?.department_id ?? c.responsible_department_id;
  const dept = s?.departments.find((d) => d.department_id === departmentId);
  const review = !!(rule?.review || c.sensitive || c.identity_hiding || !c.auto_resolution_allowed);
  const category = {
    ...c,
    responsible_department_id: departmentId,
    responsible_department: dept?.department_name ?? c.responsible_department,
    sla_days: rule?.sla_days ?? c.sla_days,
    auto_resolution_allowed: !review,
  };
  const valid: Record<string, Answer> = {};
  const fields = (master?.fields ?? []).map((k) => s!.fields[k]);
  const missing = fields
    .filter((f) => {
      const a = answers?.[f.field_id];
      const [min, max] = f.constraint.split('..').map(Number);
      const ok =
        f.type === 'text'
          ? typeof a === 'string' && a.trim() && a.length <= 1000
          : f.type === 'integer'
            ? typeof a === 'number' && Number.isSafeInteger(a) && a >= min && a <= max
            : f.type === 'boolean'
              ? typeof a === 'boolean'
              : typeof a === 'string' && list(f.constraint).includes(a);
      if (ok) valid[f.field_id] = a as Answer;
      return !ok;
    })
    .map((f) => f.field_id);
  return {
    category,
    fields,
    missing,
    valid,
    review,
    hours: master?.hours ?? [24, 12],
    mode: master?.mode ?? ('original' as const),
  };
}
