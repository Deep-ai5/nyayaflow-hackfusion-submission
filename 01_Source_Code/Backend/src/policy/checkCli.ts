import fs from 'node:fs';
import path from 'node:path';
import { parseCsvRecords } from '../db/csvParser.ts';
import { buildAndValidatePolicySnapshot, evaluateAnswersAgainstSchema } from './snapshot.ts';
import { resolveEffectivePolicy } from './effective.ts';
import { loadV2BundleFromDisk, buildV3DemoBundle, buildV4DemoBundle } from './fixtures.ts';

function main() {
  const rootDir = process.cwd();
  const casesPath = path.join(rootDir, 'Database', 'seed', 'policy_cases_6e11d88b.csv');
  const v2Bundle = loadV2BundleFromDisk(rootDir);
  const v2Parsed = buildAndValidatePolicySnapshot({ bundle: v2Bundle, version: 2 });
  if (!v2Parsed.ok) {
    console.error('V2 snapshot failed:', v2Parsed.summary);
    process.exit(1);
  }
  const v3Parsed = buildAndValidatePolicySnapshot({ bundle: buildV3DemoBundle(rootDir), version: 3 });
  if (!v3Parsed.ok) {
    console.error('V3 snapshot failed:', v3Parsed.summary);
    process.exit(1);
  }
  const v4Parsed = buildAndValidatePolicySnapshot({ bundle: buildV4DemoBundle(rootDir), version: 4 });
  if (!v4Parsed.ok) {
    console.error('V4 snapshot failed:', v4Parsed.summary);
    process.exit(1);
  }

  const rawCsv = fs.readFileSync(casesPath, 'utf-8');
  const rows = parseCsvRecords(rawCsv);
  let checked = 0;
  let protectedLocked = 0;
  let localOverrides = 0;
  let missingCount = 0;
  let invalidCount = 0;
  let failures = 0;

  for (const r of rows) {
    const catId = (r.category_id ?? '').trim();
    const taluka = (r.taluka ?? '').trim();
    const submittedOn = (r.submitted_on ?? '2026-12-01').trim();
    let answers: Record<string, unknown> = {};
    try {
      answers = r.answers_json ? (JSON.parse(r.answers_json) as Record<string, unknown>) : {};
    } catch {
      answers = {};
    }

    const eff = resolveEffectivePolicy(v2Parsed.snapshot, catId, taluka, `${submittedOn}T00:00:00.000Z`);
    if (!eff) {
      failures += 1;
      continue;
    }

    // Invariant 1: protected categories never allow auto resolution
    if ((eff.sensitive || eff.identity_hiding) && eff.auto_resolution_allowed) {
      failures += 1;
    }
    if (eff.sensitive || eff.identity_hiding) protectedLocked += 1;
    if (eff.local_rule_applied) localOverrides += 1;

    // Invariant 2: department exists in snapshot
    if (!v2Parsed.snapshot.departments.has(eff.department_id)) {
      failures += 1;
    }

    // Invariant 3: due date is strictly after submission date
    if (Date.parse(eff.due_at) <= Date.parse(`${submittedOn}T00:00:00.000Z`)) {
      failures += 1;
    }

    // Invariant 4: schema validation flags missing/invalid answers cleanly
    const ansEval = evaluateAnswersAgainstSchema(v2Parsed.snapshot, eff.required_fields, answers);
    if (ansEval.missing_fields.length > 0) missingCount += 1;
    if (Object.keys(ansEval.invalid_fields).length > 0) invalidCount += 1;

    checked += 1;
  }

  // Also verify demo progression for C001 Nanded across V2 -> V3 -> V4
  const c001v2 = resolveEffectivePolicy(v2Parsed.snapshot, 'C001', 'Nanded', '2026-12-01T00:00:00.000Z');
  const c001v3 = resolveEffectivePolicy(v3Parsed.snapshot, 'C001', 'Nanded', '2026-12-01T00:00:00.000Z');
  const c001v4 = resolveEffectivePolicy(v4Parsed.snapshot, 'C001', 'Nanded', '2026-12-01T00:00:00.000Z');

  console.log(
    JSON.stringify(
      {
        v2_policy_cases_checked: checked,
        local_overrides_applied: localOverrides,
        protected_cases_locked: protectedLocked,
        rows_with_missing_answers: missingCount,
        rows_with_invalid_answers: invalidCount,
        invariant_failures: failures,
        c001_nanded_progression: {
          v2: c001v2 ? { dept: c001v2.department_id, sla_days: c001v2.sla_days, fields: c001v2.required_fields } : null,
          v3: c001v3 ? { dept: c001v3.department_id, sla_days: c001v3.sla_days, fields: c001v3.required_fields, evidence_mode: c001v3.evidence_mode } : null,
          v4: c001v4 ? { dept: c001v4.department_id, sla_days: c001v4.sla_days, fields: c001v4.required_fields, evidence_mode: c001v4.evidence_mode, escalation_hours: c001v4.escalation_hours } : null,
        },
        note: 'policy_cases_6e11d88b.csv evaluated read-only with 0 LLM calls and never imported into grievance history.',
      },
      null,
      2
    )
  );

  if (failures > 0 || checked === 0) process.exit(1);
}

main();
