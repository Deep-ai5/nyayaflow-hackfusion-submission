import crypto from 'node:crypto';
import type {
  CategoryMaster,
  DepartmentDirectory,
  EscalationHoursConfig,
  EvidenceMode,
  IntakeFieldDef,
  IntakeFieldType,
  LocalRule,
  PolicySnapshotSummary,
  PolicyValidationErrorItem,
  PriorityLevel,
} from '../../../Other_Files/shared/types.ts';
import { parseCsvRecords } from '../db/csvParser.ts';

export interface PolicySnapshot {
  version: number;
  label: string;
  snapshot_hash: string;
  activated_at: string;
  departments: ReadonlyMap<string, DepartmentDirectory>;
  categories: ReadonlyMap<string, CategoryMaster>;
  fields: ReadonlyMap<string, IntakeFieldDef>;
  local_rules: ReadonlyMap<string, LocalRule>; // key: `${category_id}::${taluka.toLowerCase()}`
  has_evidence_mode: boolean;
  has_escalation_hours: boolean;
}

export interface PolicyBundleInput {
  label?: string;
  departments_csv?: string;
  categories_csv: string;
  fields_csv?: string;
  local_rules_csv?: string;
}

export type PolicyParseResult =
  | { ok: true; snapshot: PolicySnapshot }
  | { ok: false; errors: PolicyValidationErrorItem[]; summary: string };

export function computeBundleHash(input: PolicyBundleInput): string {
  const hash = crypto.createHash('sha256');
  const norm = (s: string | undefined) => (s ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  hash.update('DEPTS\n').update(norm(input.departments_csv)).update('\n');
  hash.update('CATS\n').update(norm(input.categories_csv)).update('\n');
  hash.update('FIELDS\n').update(norm(input.fields_csv)).update('\n');
  hash.update('LOCAL\n').update(norm(input.local_rules_csv)).update('\n');
  return hash.digest('hex');
}

export function localRuleKey(categoryId: string, taluka: string): string {
  return `${categoryId.trim()}::${taluka.trim().toLowerCase()}`;
}

function parseStrictBool(raw: string | undefined): { ok: true; value: boolean } | { ok: false } {
  const s = String(raw ?? '').trim();
  if (s === 'True' || s === 'true') return { ok: true, value: true };
  if (s === 'False' || s === 'false') return { ok: true, value: false };
  return { ok: false };
}

function parsePriorityStrict(raw: string | undefined): PriorityLevel | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === 'CRITICAL' || s === 'HIGH' || s === 'MEDIUM' || s === 'LOW') return s;
  return null;
}

function parseFieldConstraint(
  type: IntakeFieldType,
  rawConstraint: string
): { ok: true; min?: number; max?: number; enum_values?: string[] } | { ok: false; cause: string } {
  const text = rawConstraint.trim();
  if (type === 'integer') {
    if (!text) return { ok: true };
    const m = /^(-?\d+)\.\.(-?\d+)$/.exec(text);
    if (!m) {
      return { ok: false, cause: `Invalid integer range constraint "${text}". Expected format min..max.` };
    }
    const min = Number(m[1]);
    const max = Number(m[2]);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      return { ok: false, cause: `Invalid integer range "${text}": min must be <= max.` };
    }
    return { ok: true, min, max };
  }
  if (type === 'enum') {
    const vals = text
      .split('|')
      .map((v) => v.trim())
      .filter(Boolean);
    if (vals.length < 2) {
      return { ok: false, cause: `Invalid enum constraint "${text}". Expected at least 2 values separated by "|".` };
    }
    return { ok: true, enum_values: vals };
  }
  if (text && type === 'boolean') {
    return { ok: false, cause: `Boolean field should not have constraint "${text}".` };
  }
  return { ok: true };
}

/**
 * Parses and rigorously validates all policy files together into an immutable PolicySnapshot.
 * Never mutates live state. Returns file, row number, and cause with zero citizen data.
 */
export function buildAndValidatePolicySnapshot(params: {
  bundle: PolicyBundleInput;
  version: number;
  activatedAt?: string;
  fallbackDepartments?: ReadonlyMap<string, DepartmentDirectory>;
}): PolicyParseResult {
  const { bundle, version, activatedAt = new Date().toISOString(), fallbackDepartments } = params;
  const errors: PolicyValidationErrorItem[] = [];

  // 1. Departments
  const deptMap = new Map<string, DepartmentDirectory>();
  if (bundle.departments_csv && bundle.departments_csv.trim()) {
    const deptRows = parseCsvRecords(bundle.departments_csv);
    deptRows.forEach((r, idx) => {
      const rowNum = idx + 2;
      const id = (r.department_id ?? '').trim();
      if (!id) {
        errors.push({ file: 'department_directory.csv', row: rowNum, field: 'department_id', cause: 'Missing department_id.' });
        return;
      }
      if (deptMap.has(id)) {
        errors.push({ file: 'department_directory.csv', row: rowNum, field: 'department_id', cause: `Duplicate department_id "${id}".` });
        return;
      }
      const isReal = parseStrictBool(r.is_real_contact);
      if (!isReal.ok) {
        errors.push({
          file: 'department_directory.csv',
          row: rowNum,
          field: 'is_real_contact',
          cause: `Invalid boolean "${r.is_real_contact ?? ''}". Expected True or False.`,
        });
        return;
      }
      deptMap.set(id, {
        department_id: id,
        department_name: (r.department_name ?? id).trim(),
        service_scope: (r.service_scope ?? '').trim(),
        jurisdiction_type: (r.jurisdiction_type ?? '').trim(),
        jurisdiction_mapping: (r.jurisdiction_mapping ?? '').trim(),
        contact_email_demo: (r.contact_email_demo ?? '').trim(),
        contact_channel: (r.contact_channel ?? '').trim(),
        mock_webhook_id: (r.mock_webhook_id ?? `MOCK-WEBHOOK-${id}`).trim(),
        is_real_contact: isReal.value,
        notes: (r.notes ?? '').trim(),
      });
    });
  } else if (fallbackDepartments) {
    for (const [k, v] of fallbackDepartments.entries()) {
      deptMap.set(k, { ...v });
    }
  } else {
    errors.push({ file: 'department_directory.csv', row: 1, cause: 'Department directory is required.' });
  }

  // 2. Fields (schema)
  const fieldsMap = new Map<string, IntakeFieldDef>();
  if (bundle.fields_csv && bundle.fields_csv.trim()) {
    const fieldRows = parseCsvRecords(bundle.fields_csv);
    const validTypes = new Set<IntakeFieldType>(['text', 'integer', 'boolean', 'enum']);
    fieldRows.forEach((r, idx) => {
      const rowNum = idx + 2;
      const fieldId = (r.field_id ?? '').trim();
      if (!fieldId) {
        errors.push({ file: 'fields.csv', row: rowNum, field: 'field_id', cause: 'Missing field_id.' });
        return;
      }
      if (fieldsMap.has(fieldId)) {
        errors.push({ file: 'fields.csv', row: rowNum, field: 'field_id', cause: `Duplicate field_id "${fieldId}".` });
        return;
      }
      const prompt = (r.prompt ?? '').trim();
      if (!prompt) {
        errors.push({ file: 'fields.csv', row: rowNum, field: 'prompt', cause: `Field "${fieldId}" is missing prompt text.` });
      }
      const type = (r.type ?? '').trim().toLowerCase() as IntakeFieldType;
      if (!validTypes.has(type)) {
        errors.push({ file: 'fields.csv', row: rowNum, field: 'type', cause: `Invalid field type "${r.type ?? ''}" for "${fieldId}".` });
        return;
      }
      const constraint = (r.constraint ?? '').trim();
      const parsedConstraint = parseFieldConstraint(type, constraint);
      if (!parsedConstraint.ok) {
        errors.push({ file: 'fields.csv', row: rowNum, field: 'constraint', cause: parsedConstraint.cause });
        return;
      }
      fieldsMap.set(fieldId, {
        field_id: fieldId,
        prompt: prompt || fieldId,
        type,
        constraint,
        ...(parsedConstraint.min !== undefined ? { min: parsedConstraint.min } : {}),
        ...(parsedConstraint.max !== undefined ? { max: parsedConstraint.max } : {}),
        ...(parsedConstraint.enum_values ? { enum_values: parsedConstraint.enum_values } : {}),
      });
    });
  }

  // 3. Grievance Category Master
  const catsMap = new Map<string, CategoryMaster>();
  let hasEvidenceMode = false;
  let hasEscalationHours = false;
  const catRows = parseCsvRecords(bundle.categories_csv ?? '');
  if (catRows.length === 0) {
    errors.push({ file: 'grievance_category_master.csv', row: 1, cause: 'Category master CSV has no data rows.' });
  } else {
    catRows.forEach((r, idx) => {
      const rowNum = idx + 2;
      const catId = (r.category_id ?? '').trim();
      if (!catId) {
        errors.push({ file: 'grievance_category_master.csv', row: rowNum, field: 'category_id', cause: 'Missing category_id.' });
        return;
      }
      if (catsMap.has(catId)) {
        errors.push({
          file: 'grievance_category_master.csv',
          row: rowNum,
          field: 'category_id',
          cause: `${catId} appears twice.`,
        });
        return;
      }

      const deptId = (r.responsible_department_id ?? '').trim();
      if (!deptId || !deptMap.has(deptId)) {
        errors.push({
          file: 'grievance_category_master.csv',
          row: rowNum,
          field: 'responsible_department_id',
          cause: `Department "${deptId || '(empty)'}" does not exist in department_directory.csv.`,
        });
      }

      const slaRaw = String(r.sla_days ?? '').trim();
      const slaDays = Number(slaRaw);
      if (!slaRaw || !Number.isInteger(slaDays) || slaDays <= 0) {
        errors.push({
          file: 'grievance_category_master.csv',
          row: rowNum,
          field: 'sla_days',
          cause: `Invalid sla_days "${slaRaw}". Must be an integer greater than 0.`,
        });
      }

      const sens = parseStrictBool(r.sensitive);
      const idHide = parseStrictBool(r.identity_hiding);
      const autoAllow = parseStrictBool(r.auto_resolution_allowed);
      if (!sens.ok) {
        errors.push({ file: 'grievance_category_master.csv', row: rowNum, field: 'sensitive', cause: `Invalid boolean "${r.sensitive ?? ''}". Expected True or False.` });
      }
      if (!idHide.ok) {
        errors.push({ file: 'grievance_category_master.csv', row: rowNum, field: 'identity_hiding', cause: `Invalid boolean "${r.identity_hiding ?? ''}". Expected True or False.` });
      }
      if (!autoAllow.ok) {
        errors.push({ file: 'grievance_category_master.csv', row: rowNum, field: 'auto_resolution_allowed', cause: `Invalid boolean "${r.auto_resolution_allowed ?? ''}". Expected True or False.` });
      }

      if (sens.ok && idHide.ok && autoAllow.ok && (sens.value || idHide.value) && autoAllow.value) {
        errors.push({
          file: 'grievance_category_master.csv',
          row: rowNum,
          field: 'auto_resolution_allowed',
          cause: `${catId} is ${sens.value ? 'sensitive' : ''}${sens.value && idHide.value ? ' and ' : ''}${idHide.value ? 'identity_hiding' : ''} but allows auto closure.`,
        });
      }

      const prio = parsePriorityStrict(r.default_priority);
      if (!prio) {
        errors.push({
          file: 'grievance_category_master.csv',
          row: rowNum,
          field: 'default_priority',
          cause: `Invalid default_priority "${r.default_priority ?? ''}".`,
        });
      }

      const reqFields = (r.required_fields ?? '')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const fid of reqFields) {
        if (!fieldsMap.has(fid)) {
          errors.push({
            file: 'grievance_category_master.csv',
            row: rowNum,
            field: 'required_fields',
            cause: `Field "${fid}" is not in fields.csv.`,
          });
        }
      }

      let evidenceMode: EvidenceMode | undefined;
      if (Object.prototype.hasOwnProperty.call(r, 'evidence_mode') && String(r.evidence_mode ?? '').trim()) {
        hasEvidenceMode = true;
        const m = String(r.evidence_mode).trim();
        if (m !== 'before_after' && m !== 'officer_note' && m !== 'legacy') {
          errors.push({
            file: 'grievance_category_master.csv',
            row: rowNum,
            field: 'evidence_mode',
            cause: `Invalid evidence_mode "${m}". Expected before_after or officer_note.`,
          });
        } else {
          evidenceMode = m;
        }
      }

      let escalationHours: EscalationHoursConfig | undefined;
      if (Object.prototype.hasOwnProperty.call(r, 'escalation_hours') && String(r.escalation_hours ?? '').trim()) {
        hasEscalationHours = true;
        const parts = String(r.escalation_hours).split('|').map((s) => s.trim());
        const sup = parts.length === 2 ? Number(parts[0]) : NaN;
        const sen = parts.length === 2 ? Number(parts[1]) : NaN;
        if (!Number.isInteger(sup) || sup <= 0 || !Number.isInteger(sen) || sen <= 0) {
          errors.push({
            file: 'grievance_category_master.csv',
            row: rowNum,
            field: 'escalation_hours',
            cause: `Invalid escalation_hours "${r.escalation_hours}". Expected positive integers "supervisor|senior".`,
          });
        } else {
          escalationHours = { supervisor_hours: sup, senior_hours: sen };
        }
      }

      catsMap.set(catId, {
        category_id: catId,
        category: (r.category ?? '').trim(),
        subcategory: (r.subcategory ?? '').trim(),
        responsible_department_id: deptId,
        responsible_department: (r.responsible_department ?? deptMap.get(deptId)?.department_name ?? deptId).trim(),
        default_assignee: (r.default_assignee ?? `${deptMap.get(deptId)?.department_name ?? deptId} - Duty Officer (Demo)`).trim(),
        sla_days: Number.isInteger(slaDays) && slaDays > 0 ? slaDays : 1,
        sensitive: sens.ok ? sens.value : false,
        identity_hiding: idHide.ok ? idHide.value : false,
        default_priority: prio ?? 'MEDIUM',
        auto_resolution_allowed: autoAllow.ok ? autoAllow.value : false,
        policy_note: (r.policy_note ?? '').trim(),
        policy_version: version,
        required_fields: reqFields,
        ...(evidenceMode ? { evidence_mode: evidenceMode } : {}),
        ...(escalationHours ? { escalation_hours: escalationHours } : {}),
      });
    });
  }

  // 4. Local rules (taluka overrides)
  const localRulesMap = new Map<string, LocalRule>();
  if (bundle.local_rules_csv && bundle.local_rules_csv.trim()) {
    const localRows = parseCsvRecords(bundle.local_rules_csv);
    localRows.forEach((r, idx) => {
      const rowNum = idx + 2;
      const catId = (r.category_id ?? '').trim();
      const taluka = (r.taluka ?? '').trim();
      const deptId = (r.department_id ?? '').trim();
      if (!catId || !taluka) {
        errors.push({ file: 'local_rules.csv', row: rowNum, cause: 'Missing category_id or taluka.' });
        return;
      }
      if (!catsMap.has(catId)) {
        errors.push({ file: 'local_rules.csv', row: rowNum, field: 'category_id', cause: `Unknown category_id "${catId}".` });
      }
      if (!deptId || !deptMap.has(deptId)) {
        errors.push({
          file: 'local_rules.csv',
          row: rowNum,
          field: 'department_id',
          cause: `Department "${deptId || '(empty)'}" does not exist in department_directory.csv.`,
        });
      }
      const slaRaw = String(r.sla_days ?? '').trim();
      const slaDays = Number(slaRaw);
      if (!slaRaw || !Number.isInteger(slaDays) || slaDays <= 0) {
        errors.push({
          file: 'local_rules.csv',
          row: rowNum,
          field: 'sla_days',
          cause: `Invalid sla_days "${slaRaw}". Must be an integer greater than 0.`,
        });
      }
      const reqReview = parseStrictBool(r.require_review);
      if (!reqReview.ok) {
        errors.push({
          file: 'local_rules.csv',
          row: rowNum,
          field: 'require_review',
          cause: `Invalid boolean "${r.require_review ?? ''}". Expected True or False.`,
        });
      }
      const key = localRuleKey(catId, taluka);
      if (localRulesMap.has(key)) {
        errors.push({
          file: 'local_rules.csv',
          row: rowNum,
          cause: `Duplicate local rule for (${catId}, ${taluka}).`,
        });
        return;
      }
      localRulesMap.set(key, {
        category_id: catId,
        taluka,
        department_id: deptId,
        sla_days: Number.isInteger(slaDays) && slaDays > 0 ? slaDays : 1,
        require_review: reqReview.ok ? reqReview.value : false,
      });
    });
  }

  if (errors.length > 0) {
    const first = errors[0];
    const summary = `Validation failed (${errors.length} error${errors.length === 1 ? '' : 's'}): ${first.file} row ${first.row} — ${first.cause}`;
    return { ok: false, errors, summary };
  }

  const snapshot: PolicySnapshot = {
    version,
    label: bundle.label?.trim() || `Policy V${version}`,
    snapshot_hash: computeBundleHash(bundle),
    activated_at: activatedAt,
    departments: deptMap,
    categories: catsMap,
    fields: fieldsMap,
    local_rules: localRulesMap,
    has_evidence_mode: hasEvidenceMode,
    has_escalation_hours: hasEscalationHours,
  };

  return { ok: true, snapshot };
}

export function serializeSnapshotSummary(snapshot: PolicySnapshot): PolicySnapshotSummary {
  return {
    version: snapshot.version,
    label: snapshot.label,
    snapshot_hash: snapshot.snapshot_hash,
    activated_at: snapshot.activated_at,
    categories_count: snapshot.categories.size,
    departments_count: snapshot.departments.size,
    fields_count: snapshot.fields.size,
    local_rules_count: snapshot.local_rules.size,
    has_evidence_mode: snapshot.has_evidence_mode,
    has_escalation_hours: snapshot.has_escalation_hours,
    fields: Array.from(snapshot.fields.values()),
  };
}

export function validateFieldAnswer(
  field: IntakeFieldDef,
  rawValue: unknown
): { ok: true; normalized: string | number | boolean } | { ok: false; missing?: boolean; cause: string } {
  if (rawValue === undefined || rawValue === null || (typeof rawValue === 'string' && rawValue.trim() === '')) {
    return { ok: false, missing: true, cause: 'Missing required answer.' };
  }
  if (field.type === 'text') {
    const str = String(rawValue).trim();
    if (!str) return { ok: false, missing: true, cause: 'Value cannot be empty.' };
    return { ok: true, normalized: str };
  }
  if (field.type === 'boolean') {
    if (typeof rawValue === 'boolean') return { ok: true, normalized: rawValue };
    const s = String(rawValue).trim().toLowerCase();
    if (s === 'true' || s === 'yes' || s === '1') return { ok: true, normalized: true };
    if (s === 'false' || s === 'no' || s === '0') return { ok: true, normalized: false };
    return { ok: false, cause: `Expected boolean (yes/no or true/false), got "${String(rawValue)}".` };
  }
  if (field.type === 'integer') {
    const num = typeof rawValue === 'number' ? rawValue : Number(String(rawValue).trim());
    if (!Number.isInteger(num)) {
      return { ok: false, cause: `Expected an integer, got "${String(rawValue)}".` };
    }
    if (field.min !== undefined && num < field.min) {
      return { ok: false, cause: `Value ${num} is below minimum ${field.min}.` };
    }
    if (field.max !== undefined && num > field.max) {
      return { ok: false, cause: `Value ${num} exceeds maximum ${field.max}.` };
    }
    return { ok: true, normalized: num };
  }
  if (field.type === 'enum') {
    const str = String(rawValue).trim().toLowerCase();
    const allowed = field.enum_values ?? [];
    const matched = allowed.find((v) => v.toLowerCase() === str);
    if (!matched) {
      return { ok: false, cause: `Value "${String(rawValue)}" must be one of: ${allowed.join(', ')}.` };
    }
    return { ok: true, normalized: matched };
  }
  return { ok: false, cause: 'Unsupported field type.' };
}

export function evaluateAnswersAgainstSchema(
  snapshot: PolicySnapshot,
  requiredFieldIds: string[],
  answers: Record<string, unknown> | undefined
): {
  missing_fields: string[];
  invalid_fields: Record<string, string>;
  normalized_answers: Record<string, string | number | boolean>;
} {
  const safeAnswers = answers && typeof answers === 'object' ? answers : {};
  const missing_fields: string[] = [];
  const invalid_fields: Record<string, string> = {};
  const normalized_answers: Record<string, string | number | boolean> = {};

  for (const [k, v] of Object.entries(safeAnswers)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      normalized_answers[k] = v;
    }
  }

  for (const fieldId of requiredFieldIds) {
    const def = snapshot.fields.get(fieldId);
    if (!def) continue;
    const res = validateFieldAnswer(def, safeAnswers[fieldId]);
    if (!res.ok) {
      if (res.missing) {
        missing_fields.push(fieldId);
      } else {
        invalid_fields[fieldId] = res.cause;
        missing_fields.push(fieldId);
      }
    } else {
      normalized_answers[fieldId] = res.normalized;
    }
  }

  return { missing_fields, invalid_fields, normalized_answers };
}
