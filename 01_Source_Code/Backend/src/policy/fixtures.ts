import fs from 'node:fs';
import path from 'node:path';
import type { PolicyBundleInput } from './snapshot.ts';

function readAsset(rootDir: string, filename: string): string {
  const fullPath = path.join(rootDir, 'Database', 'seed', filename);
  return fs.readFileSync(fullPath, 'utf-8');
}

/**
 * Loads the real V2 CSV pack already saved in /Database/seed/.
 */
export function loadV2BundleFromDisk(rootDir = process.cwd()): PolicyBundleInput {
  return {
    label: 'V2 (Official Uploaded Pack)',
    departments_csv: readAsset(rootDir, 'department_directory_40b22f88.csv'),
    categories_csv: readAsset(rootDir, 'grievance_category_master_ce921175.csv'),
    fields_csv: readAsset(rootDir, 'fields_a5a427e4.csv'),
    local_rules_csv: readAsset(rootDir, 'local_rules_cf2f43ce.csv'),
  };
}

/**
 * Synthesized compact V3 demo bundle matching the HackFusion 4.0 brief progression
 * (C001 Nanded: D021 Road Inspection Cell, 2 days, landmark|access_blocked, evidence_mode=before_after).
 */
export function buildV3DemoBundle(rootDir = process.cwd()): PolicyBundleInput {
  const depts = readAsset(rootDir, 'department_directory_40b22f88.csv');
  const fields = [
    'field_id,prompt,type,constraint',
    'landmark,Nearest public landmark,text,',
    'affected_sites,How many sites are affected?,integer,1..500',
    'recurring,Has this happened before?,boolean,',
    'impact,How widespread is the issue?,enum,single|street|area',
    'time_band,When did it occur?,enum,morning|afternoon|night',
    'access_blocked,Is access blocked?,boolean,',
  ].join('\n');

  const v2Cats = readAsset(rootDir, 'grievance_category_master_ce921175.csv')
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/);
  const catHeader = `${v2Cats[0]},evidence_mode`;
  const catRows = v2Cats.slice(1).map((line) => {
    if (line.startsWith('C001,')) {
      return 'C001,Roads and Infrastructure,Potholes / damaged roads,D021,Road Inspection Cell,Road Inspection Cell - Duty Officer (Demo),2,False,False,HIGH,True,Eligible subject to original safeguards,landmark|access_blocked,before_after';
    }
    if (line.startsWith('C003,')) {
      return `${line.replace(',1,', ',1,')},before_after`;
    }
    return `${line},officer_note`;
  });

  const localRules = readAsset(rootDir, 'local_rules_cf2f43ce.csv');
  return {
    label: 'V3 (Synthesized Demo Pack — 2d SLA, access_blocked, evidence_mode)',
    departments_csv: depts,
    categories_csv: [catHeader, ...catRows].join('\n'),
    fields_csv: fields,
    local_rules_csv: localRules,
  };
}

/**
 * Synthesized compact V4 bundle matching the exact V4 CSV specs provided in chat:
 * - 28 departments (D001-D028)
 * - 8 fields (affected_sites 1..100, impact includes district, time_band, access_blocked, days_seen 1..365, channel)
 * - 60 categories (C001-C060) with required_fields, evidence_mode, escalation_hours
 * - C001 Nanded: D021, 3 days, landmark|access_blocked|days_seen, before_after, 12|6
 * - C001 local overrides: Degloor, Kandhar, Mudkhed (require_review=True), Umri -> D001, 2 days (NO override for Nanded)
 */
export function buildV4DemoBundle(rootDir = process.cwd()): PolicyBundleInput {
  const depts = readAsset(rootDir, 'department_directory_40b22f88.csv');
  const fields = [
    'field_id,prompt,type,constraint',
    'landmark,Nearest public landmark,text,',
    'affected_sites,How many sites are affected?,integer,1..100',
    'recurring,Has this happened before?,boolean,',
    'impact,How widespread is the issue?,enum,single|street|area|district',
    'time_band,When did it occur?,enum,morning|afternoon|night',
    'access_blocked,Is access blocked?,boolean,',
    'days_seen,How many days has it persisted?,integer,1..365',
    'channel,Preferred reply channel,enum,portal|sms|email',
  ].join('\n');

  const v2Cats = readAsset(rootDir, 'grievance_category_master_ce921175.csv')
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/);

  const overrides: Record<string, string> = {
    C001: 'C001,Roads and Infrastructure,Potholes / damaged roads,D021,Road Inspection Cell,Road Inspection Cell - Duty Officer (Demo),3,False,False,HIGH,True,Eligible subject to original safeguards,landmark|access_blocked|days_seen,before_after,12|6',
    C002: 'C002,Roads and Infrastructure,Damaged footpath / sidewalk,D001,Public Works Department,Public Works Department - Duty Officer (Demo),7,False,False,MEDIUM,True,Eligible subject to original safeguards,affected_sites|days_seen,before_after,48|24',
    C003: 'C003,Water Supply,No water supply / irregular supply,D022,Water Operations Cell,Water Operations Cell - Duty Officer (Demo),1,False,False,HIGH,True,Eligible subject to original safeguards,recurring|channel,before_after,12|6',
    C004: 'C004,Water Supply,Pipeline leakage,D002,Water Supply Department,Water Supply Department - Duty Officer (Demo),2,False,False,HIGH,True,Eligible subject to original safeguards,impact|landmark,officer_note,48|24',
    C005: 'C005,Water Supply,Water quality / contamination,D002,Water Supply Department,Water Supply Department - Duty Officer (Demo),2,True,True,CRITICAL,False,Mandatory human review,time_band|affected_sites,officer_note,12|6',
    C008: 'C008,Sanitation,Drainage blockage,D023,Sewer Maintenance Cell,Sewer Maintenance Cell - Duty Officer (Demo),1,False,False,HIGH,True,Eligible subject to original safeguards,channel|time_band,before_after,12|6',
    C010: 'C010,Electricity,Exposed wire / electrical hazard,D005,Electricity Distribution Department,Electricity Distribution Department - Duty Officer (Demo),1,True,True,CRITICAL,False,Mandatory human review,affected_sites|days_seen,officer_note,12|6',
    C012: 'C012,Public Health,Sanitation-related health risk,D004,Public Health Department,Public Health Department - Duty Officer (Demo),2,True,True,HIGH,False,Mandatory human review,impact|landmark,officer_note,12|6',
    C014: 'C014,Revenue,Certificate delay,D006,Revenue Department,Revenue Department - Duty Officer (Demo),12,False,True,MEDIUM,False,Identity protection enforced,access_blocked|recurring,officer_note,48|24',
    C017: 'C017,Women and Child Safety,Harassment / unsafe space,D017,District Women Support Cell,District Women Support Cell - Duty Officer (Demo),1,True,True,CRITICAL,False,Mandatory human review,landmark|access_blocked,officer_note,12|6',
    C018: 'C018,Child Protection,Child safety concern,D018,District Child Protection Unit,District Child Protection Unit - Duty Officer (Demo),1,True,True,CRITICAL,False,Mandatory human review,affected_sites|days_seen,officer_note,12|6',
    C019: 'C019,Social Justice,Welfare scheme delay,D010,Social Justice Department,Social Justice Department - Duty Officer (Demo),7,False,True,MEDIUM,False,Identity protection enforced,recurring|channel,officer_note,48|24',
    C020: 'C020,Education,School facility concern,D011,Education Department,Education Department - Duty Officer (Demo),4,True,True,MEDIUM,False,Mandatory human review,impact|landmark,officer_note,48|24',
    C025: 'C025,Food and Civil Supplies,Ration access issue,D015,Food and Civil Supplies Department,Food and Civil Supplies Department - Duty Officer (Demo),7,True,True,MEDIUM,False,Mandatory human review,landmark|access_blocked,officer_note,48|24',
    C026: 'C026,Public Safety,Safety threat / intimidation,D016,Police / Public Safety Liaison,Police / Public Safety Liaison - Duty Officer (Demo),1,True,True,CRITICAL,False,Mandatory human review,affected_sites|days_seen,officer_note,12|6',
    C030: 'C030,Public Health,Emergency health access,D004,Public Health Department,Public Health Department - Duty Officer (Demo),3,True,True,HIGH,False,Mandatory human review,access_blocked|recurring,officer_note,12|6',
  };

  const catHeader = `${v2Cats[0]},evidence_mode,escalation_hours`;
  const seen = new Set<string>();
  const catRows: string[] = [];

  for (const line of v2Cats.slice(1)) {
    const id = line.split(',')[0].trim();
    seen.add(id);
    if (overrides[id]) {
      catRows.push(overrides[id]);
    } else {
      const isCritHigh = line.includes(',CRITICAL,') || line.includes(',HIGH,');
      catRows.push(`${line},officer_note,${isCritHigh ? '12|6' : '48|24'}`);
    }
  }

  // Ensure C041-C060 exist matching V4 specs (60 total categories)
  const protectedExtra = new Set(['C043', 'C046', 'C049', 'C060']);
  const idOnlyExtra = new Set(['C047', 'C057', 'C059']);
  const extraDepts = ['D021', 'D022', 'D023', 'D024', 'D025', 'D026', 'D027', 'D028', 'D013', 'D011', 'D015', 'D012', 'D010', 'D020'];
  for (let i = 31; i <= 60; i++) {
    const id = `C${String(i).padStart(3, '0')}`;
    if (seen.has(id)) continue;
    const deptId = extraDepts[i % extraDepts.length];
    const sens = protectedExtra.has(id) ? 'True' : 'False';
    const idHide = protectedExtra.has(id) || idOnlyExtra.has(id) ? 'True' : 'False';
    const auto = sens === 'True' || idHide === 'True' ? 'False' : 'True';
    catRows.push(
      `${id},District Services,Extended service ${id},${deptId},Cell ${deptId},Cell ${deptId} - Duty Officer (Demo),5,${sens},${idHide},MEDIUM,${auto},V4 extended category,landmark|days_seen,officer_note,48|24`
    );
  }

  // V4 local_rules: C001 overrides Degloor, Kandhar, Mudkhed (require_review=True), Umri -> D001, 2 days (NO Nanded override)
  const v2Local = readAsset(rootDir, 'local_rules_cf2f43ce.csv')
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/);
  const filteredLocal = v2Local.slice(1).filter((l) => !l.startsWith('C001,'));
  const v4C001Local = [
    'C001,Degloor,D001,2,False',
    'C001,Kandhar,D001,2,False',
    'C001,Mudkhed,D001,2,True',
    'C001,Umri,D001,2,False',
  ];

  return {
    label: 'V4 (Reconstructed Schema Pack — 60 categories, 8 fields, evidence_mode, escalation_hours)',
    departments_csv: depts,
    categories_csv: [catHeader, ...catRows].join('\n'),
    fields_csv: fields,
    local_rules_csv: [v2Local[0], ...v4C001Local, ...filteredLocal].join('\n'),
  };
}

/**
 * Generates the 4 intentionally invalid CSV bundles referenced in the HackFusion 4.0 plan
 * so judges can test atomic rejection with exact file, row, and cause.
 */
export function buildBadPolicyBundle(
  kind: 'duplicate_id' | 'unknown_department' | 'unsafe_closure' | 'unknown_field',
  rootDir = process.cwd()
): PolicyBundleInput {
  const base = loadV2BundleFromDisk(rootDir);
  const lines = base.categories_csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);

  if (kind === 'duplicate_id') {
    const c001 = lines.find((l) => l.startsWith('C001,'))!;
    lines.push(c001);
    return { ...base, label: 'Bad Update: duplicate_id.csv', categories_csv: lines.join('\n') };
  }
  if (kind === 'unknown_department') {
    lines[8] = lines[8].replace(/D\d{3}/, 'D999');
    return { ...base, label: 'Bad Update: unknown_department.csv', categories_csv: lines.join('\n') };
  }
  if (kind === 'unsafe_closure') {
    const idx = lines.findIndex((l) => l.startsWith('C017,'));
    if (idx >= 0) {
      const cols = lines[idx].split(',');
      cols[7] = 'True';
      cols[8] = 'True';
      cols[10] = 'True';
      lines[idx] = cols.join(',');
    }
    return { ...base, label: 'Bad Update: unsafe_closure.csv', categories_csv: lines.join('\n') };
  }
  // unknown_field
  if (lines[7]) {
    const cols = lines[7].split(',');
    cols[12] = 'floor_number';
    lines[7] = cols.join(',');
  }
  return { ...base, label: 'Bad Update: unknown_field.csv', categories_csv: lines.join('\n') };
}
