import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseHistory,
  CategoryMaster,
  DepartmentDirectory,
  PriorityLevel,
} from '../../../Other_Files/shared/types.ts';

export function parseCsvWithHeaders(csvContent: string): {
  headers: string[];
  records: Record<string, string>[];
} {
  const clean = csvContent.replace(/^\uFEFF/, '').trim();
  if (!clean) return { headers: [], records: [] };

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    const nextChar = clean[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (char === '\r' && nextChar === '\n') {
        currentRow.push(currentField.trim());
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
        i++;
      } else if (char === '\n' || char === '\r') {
        currentRow.push(currentField.trim());
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  if (inQuotes) throw new Error('Unterminated CSV quotation');
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  const headers = rows[0] ?? [''];
  if (headers.includes('') || new Set(headers).size !== headers.length) throw new Error('Invalid or repeated CSV header');
  const records: Record<string, string>[] = [];

  for (let r = 1; r < rows.length; r++) {
    const values = rows[r];
    if (values.length === 1 && values[0] === '') continue;
    if (values.length !== headers.length) throw new Error(`Row ${r+1}: wrong column count`);
    const obj: Record<string, string> = Object.create(null);
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = values[c] ?? '';
    }
    records.push(obj);
  }

  return { headers, records };
}

export function parseCsvRecords(csvContent: string): Record<string, string>[] {
  return parseCsvWithHeaders(csvContent).records;
}

function validateDataset(
  { headers, records }: ReturnType<typeof parseCsvWithHeaders>,
  dataset: string,
  primaryKey: string,
  requiredValues: string[],
  additionalHeaders: string[],
): void {
  if (!headers.length) throw new Error(`Invalid ${dataset} CSV: empty content or missing header row.`);
  const nonempty = [primaryKey, ...requiredValues];
  const missing = [...nonempty, ...additionalHeaders].filter((name) => !headers.includes(name));
  if (missing.length) {
    throw new Error(`Invalid ${dataset} CSV: missing required column(s): ${missing.join(', ')}.`);
  }
  if (!records.length) throw new Error(`Invalid ${dataset} CSV: contains header row but zero data rows.`);

  const seen = new Set<string>();
  records.forEach((row, i) => {
    const blank = nonempty.find((name) => !row[name]);
    if (blank) throw new Error(`Invalid ${dataset} row ${i + 2}: missing ${blank}.`);
    const id = row[primaryKey];
    if (seen.has(id)) throw new Error(`Duplicate ${primaryKey} "${id}" in ${dataset} CSV at row ${i + 2}.`);
    seen.add(id);
  });
}

function toBool(val: string | undefined): boolean {
  return String(val ?? '').trim().toLowerCase() === 'true';
}

function toPriority(val: string | undefined): PriorityLevel {
  const norm = String(val ?? 'MEDIUM').trim().toUpperCase();
  if (norm === 'CRITICAL' || norm === 'HIGH' || norm === 'MEDIUM' || norm === 'LOW') {
    return norm;
  }
  return 'MEDIUM';
}

export function parseCategoryMasterCsv(csvText: string, policyVersion = 1): CategoryMaster[] {
  const csv = parseCsvWithHeaders(csvText);
  validateDataset(csv, 'category_master', 'category_id', ['responsible_department_id'], [
    'category', 'subcategory', 'sla_days', 'sensitive', 'identity_hiding', 'default_priority',
    'auto_resolution_allowed',
  ]);
  return csv.records.map((r, i) => {
    if (!/^[1-9]\d{0,4}$/.test(r.sla_days)) throw new Error(`Row ${i + 2}: invalid SLA`);
    return {
      category_id: r.category_id,
      category: r.category,
      subcategory: r.subcategory,
      responsible_department_id: r.responsible_department_id,
      responsible_department: r.responsible_department ?? '',
      default_assignee: r.default_assignee ?? '',
      sla_days: Number(r.sla_days),
      sensitive: toBool(r.sensitive),
      identity_hiding: toBool(r.identity_hiding),
      default_priority: toPriority(r.default_priority),
      auto_resolution_allowed: toBool(r.auto_resolution_allowed),
      policy_note: r.policy_note || '',
      policy_version: policyVersion,
    };
  });
}

export function parseDepartmentDirectoryCsv(csvText: string, { seed = false } = {}): DepartmentDirectory[] {
  const csv = parseCsvWithHeaders(csvText);
  // Workflow policy bundles can specify only the mock webhook for routing.
  validateDataset(csv, 'department_directory', 'department_id', ['department_name'], [
    'mock_webhook_id', 'is_real_contact', ...(seed ? ['contact_channel'] : []),
  ]);
  return csv.records.map((r) => ({
    department_id: r.department_id,
    department_name: r.department_name,
    service_scope: r.service_scope ?? '',
    jurisdiction_type: r.jurisdiction_type ?? '',
    jurisdiction_mapping: r.jurisdiction_mapping ?? '',
    contact_email_demo: r.contact_email_demo ?? '',
    contact_channel: r.contact_channel ?? '',
    mock_webhook_id: r.mock_webhook_id,
    is_real_contact: toBool(r.is_real_contact),
    notes: r.notes || '',
  }));
}

export function parseCaseHistoryCsv(csvText: string, { seed = false } = {}): CaseHistory[] {
  const csv = parseCsvWithHeaders(csvText);
  // Duration analysis also consumes a two-column projection, never a valid seed file.
  const datesOnly = csv.headers.length === 2 && csv.headers.includes('submission_date') &&
    csv.headers.includes('resolution_date');
  if (seed || !datesOnly || !csv.records.length) {
    validateDataset(csv, 'case_history', 'grievance_id', ['category_id', 'department_id'], [
      'complaint_text', 'broad_location_taluka', 'submission_date', 'status',
    ]);
  }
  return csv.records.map((r) => {
    let resolutionHours: number | null = null;
    if (r.submission_date && r.resolution_date) {
      const start = Date.parse(r.submission_date);
      const end = Date.parse(r.resolution_date);
      if (end > start) {
        resolutionHours = (end - start) / 3600000;
      }
    }
    const actorRaw = (r.resolution_actor || 'NOT_RESOLVED').trim();
    const actor =
      actorRaw === 'AI_SYSTEM_DEMO' || actorRaw === 'HUMAN_OFFICER'
        ? actorRaw
        : 'NOT_RESOLVED';

    return {
      grievance_id: r.grievance_id,
      complaint_text: r.complaint_text,
      category_id: r.category_id,
      category: r.category ?? '',
      subcategory: r.subcategory ?? '',
      department_id: r.department_id,
      broad_location_taluka: r.broad_location_taluka,
      broad_location_locality: r.broad_location_locality ?? '',
      submission_date: r.submission_date,
      resolution_date: r.resolution_date || null,
      status: r.status,
      resolution_text: r.resolution_text || '',
      citizen_feedback: r.citizen_feedback || 'Not yet provided',
      priority: toPriority(r.priority),
      sla_days: Math.max(1, parseInt(r.sla_days || '5', 10) || 5),
      sensitive: toBool(r.sensitive),
      identity_hiding: toBool(r.identity_hiding),
      resolution_actor: actor,
      ai_auto_closed: toBool(r.ai_auto_closed),
      data_origin: r.data_origin || 'SYNTHETIC_DEMO',
      resolution_hours: resolutionHours,
    };
  });
}

export function loadSeedDatasetsFromDisk(rootDir = process.cwd()) {
  const assetsDir = path.join(rootDir, 'Database', 'seed');

  const resolveCsv = (preferredHashed: string, unhashedFallback: string): string => {
    const hashedPath = path.join(assetsDir, preferredHashed);
    if (fs.existsSync(hashedPath)) return fs.readFileSync(hashedPath, 'utf-8');
    const unhashedPath = path.join(assetsDir, unhashedFallback);
    if (fs.existsSync(unhashedPath)) return fs.readFileSync(unhashedPath, 'utf-8');
    const rootUnhashed = path.join(rootDir, 'Database', unhashedFallback);
    if (fs.existsSync(rootUnhashed)) return fs.readFileSync(rootUnhashed, 'utf-8');
    throw new Error(`Dataset not found: neither ${preferredHashed} nor ${unhashedFallback} exist in ${assetsDir}`);
  };

  const categoryText = resolveCsv('grievance_category_master_ac74d7cf.csv', 'grievance_category_master.csv');
  const deptText = resolveCsv('department_directory_b4d2be04.csv', 'department_directory.csv');
  const historyText = resolveCsv('mock_grievance_history_75c0dc27.csv', 'mock_grievance_history.csv');

  const categories = parseCategoryMasterCsv(categoryText, 1);
  const departments = parseDepartmentDirectoryCsv(deptText, { seed: true });
  const history = parseCaseHistoryCsv(historyText, { seed: true });

  // Verify foreign-key integrity
  const catIds = new Set(categories.map((c) => c.category_id));
  const deptIds = new Set(departments.map((d) => d.department_id));

  for (const c of categories) {
    if (!deptIds.has(c.responsible_department_id)) {
      throw new Error(`FK violation in category_master: ${c.category_id} -> ${c.responsible_department_id}`);
    }
  }
  for (const h of history) {
    if (!catIds.has(h.category_id)) {
      throw new Error(`FK violation in case_history: ${h.grievance_id} -> ${h.category_id}`);
    }
    if (!deptIds.has(h.department_id)) {
      throw new Error(`FK violation in case_history: ${h.grievance_id} -> ${h.department_id}`);
    }
  }

  return { categories, departments, history };
}
