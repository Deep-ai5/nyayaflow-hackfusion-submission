import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { CategoryMaster } from '../../../Other_Files/shared/types.ts';
import { evaluatePolicy } from './policyEngine.ts';
import { computePriority } from './priorityEngine.ts';
import { isStaffRole, verifyBearer } from '../security/auth.ts';

function makeCategory(overrides: Partial<CategoryMaster> = {}): CategoryMaster {
  return {
    category_id: 'C009',
    category: 'Street Lighting and Electricity',
    subcategory: 'Streetlight not working',
    responsible_department_id: 'D005',
    responsible_department: 'Electricity Distribution Department',
    default_assignee: 'Electricity Duty Officer (Demo)',
    sla_days: 5,
    sensitive: false,
    identity_hiding: false,
    default_priority: 'MEDIUM',
    auto_resolution_allowed: true,
    policy_note: 'Routine eligible',
    policy_version: 1,
    ...overrides,
  };
}

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

test('Policy Engine enforces hard invariants (DENY > MANUAL_ONLY > ASK > ALLOW)', () => {
  const routine = makeCategory();
  const sensitive = makeCategory({
    category_id: 'C030',
    sensitive: true,
    identity_hiding: true,
    default_priority: 'CRITICAL',
    auto_resolution_allowed: false,
  });

  // AI can never reject a grievance
  const rejectRes = evaluatePolicy({
    operation: 'reject_grievance',
    actor: 'AI_SYSTEM',
    category: routine,
    confidence: 0.99,
  });
  assert.equal(rejectRes.decision, 'DENY');
  assert.equal(rejectRes.rule_id, 'RULE_NO_AI_REJECT');

  // Audit logs are strictly immutable even for human actors
  const auditDel = evaluatePolicy({
    operation: 'delete_audit_log',
    actor: 'HUMAN_OFFICER',
    category: routine,
    confidence: 1.0,
  });
  assert.equal(auditDel.decision, 'DENY');
  assert.equal(auditDel.rule_id, 'RULE_AUDIT_IMMUTABLE');

  // Liability is MANUAL_ONLY
  const liability = evaluatePolicy({
    operation: 'determine_liability',
    actor: 'AI_SYSTEM',
    category: routine,
    confidence: 0.98,
  });
  assert.equal(liability.decision, 'MANUAL_ONLY');
  assert.equal(liability.rule_id, 'RULE_NO_AI_LIABILITY');

  // Sensitive category can never be auto-closed even if auto_resolution_allowed were somehow true
  const sensitiveClose = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: { ...sensitive, auto_resolution_allowed: true },
    confidence: 0.99,
  });
  assert.equal(sensitiveClose.decision, 'DENY');
  assert.equal(sensitiveClose.rule_id, 'RULE_SENSITIVE_NO_AUTO_CLOSE');

  // Identity hiding blocks identity reveal
  const reveal = evaluatePolicy({
    operation: 'reveal_identity',
    actor: 'HUMAN_OFFICER',
    category: sensitive,
    confidence: 1.0,
  });
  assert.equal(reveal.decision, 'DENY');
  assert.equal(reveal.rule_id, 'RULE_IDENTITY_PROTECTION');
});

test('Policy Engine enforces all 4 autonomy modes including LOW_RISK priority gate', () => {
  const mediumRoutine = makeCategory({ default_priority: 'MEDIUM', auto_resolution_allowed: true });
  const highRoutine = makeCategory({
    category_id: 'C003',
    default_priority: 'HIGH',
    auto_resolution_allowed: true,
  });

  // GUARDED allows both routine categories at >= 0.85 confidence
  assert.equal(
    evaluatePolicy({
      operation: 'create_work_order',
      actor: 'AI_SYSTEM',
      category: highRoutine,
      confidence: 0.92,
      autonomyMode: 'GUARDED',
    }).decision,
    'ALLOW'
  );

  // LOW_RISK allows MEDIUM routine category, but pauses HIGH routine category for officer approval
  assert.equal(
    evaluatePolicy({
      operation: 'create_work_order',
      actor: 'AI_SYSTEM',
      category: mediumRoutine,
      confidence: 0.92,
      autonomyMode: 'LOW_RISK',
    }).decision,
    'ALLOW'
  );
  const lowRiskHigh = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: highRoutine,
    confidence: 0.95,
    autonomyMode: 'LOW_RISK',
  });
  assert.equal(lowRiskHigh.decision, 'ASK');
  assert.equal(lowRiskHigh.rule_id, 'RULE_LOW_RISK_MODE_HIGH_PRIORITY_GATE');

  // ASK_ALWAYS requires approval even for routine MEDIUM category
  const askAlways = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: mediumRoutine,
    confidence: 0.99,
    autonomyMode: 'ASK_ALWAYS',
  });
  assert.equal(askAlways.decision, 'ASK');
  assert.equal(askAlways.rule_id, 'RULE_ASK_ALWAYS_MODE');

  // READ_ONLY blocks AI writes including create_escalation
  const readOnly = evaluatePolicy({
    operation: 'create_escalation',
    actor: 'AI_SYSTEM',
    category: mediumRoutine,
    confidence: 0.99,
    autonomyMode: 'READ_ONLY',
  });
  assert.equal(readOnly.decision, 'DENY');
  assert.equal(readOnly.rule_id, 'RULE_READ_ONLY_MODE');

  // Open duplicate review prevents silent auto-closure
  const dupGate = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: mediumRoutine,
    confidence: 0.95,
    autonomyMode: 'GUARDED',
    hasOpenDuplicateReview: true,
  });
  assert.equal(dupGate.decision, 'ASK');
  assert.equal(dupGate.rule_id, 'RULE_DUPLICATE_REVIEW_GATE');
});

test('Priority Engine enforces Category Master floor invariant and caps distinct-citizen log boost', () => {
  const criticalCat = makeCategory({
    category_id: 'C030',
    default_priority: 'CRITICAL',
    sensitive: true,
  });

  // Even with Low urgency and 1 citizen, priority band cannot drop below P1 (CRITICAL floor)
  const criticalResult = computePriority({
    text: 'Brief complaint text',
    urgency: 'Low',
    category: criticalCat,
    distinctCitizensInIncident: 1,
  });
  assert.equal(criticalResult.band, 'P1');

  // Distinct citizens boost scales logarithmically and is strictly capped at 2.0
  const lowCat = makeCategory({ default_priority: 'LOW' });
  const singleCitizen = computePriority({
    text: 'Streetlight dim near bus stop',
    urgency: 'Low',
    category: lowCat,
    distinctCitizensInIncident: 1,
  });
  const manyCitizens = computePriority({
    text: 'Streetlight dim near bus stop',
    urgency: 'Low',
    category: lowCat,
    distinctCitizensInIncident: 500,
  });
  assert.ok(manyCitizens.population_score > singleCitizen.population_score);
  assert.equal(manyCitizens.population_score, 2.0);
});

test('JWT verification validates HS256 signatures, expiry, and distinguishes CITIZEN from staff roles', () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  const secret = 'test-nyayaflow-jwt-secret-key';
  process.env.SUPABASE_JWT_SECRET = secret;

  try {
    const validOfficerToken = signHs256Jwt(
      {
        sub: 'officer-01',
        role: 'OFFICER',
        email: 'officer@demo.invalid',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      secret
    );
    const officer = verifyBearer(`Bearer ${validOfficerToken}`);
    assert.ok(officer);
    assert.equal(officer.role, 'OFFICER');
    assert.equal(isStaffRole(officer.role), true);

    const citizenToken = signHs256Jwt(
      {
        sub: 'citizen-99',
        role: 'CITIZEN',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      secret
    );
    const citizen = verifyBearer(`Bearer ${citizenToken}`);
    assert.ok(citizen);
    assert.equal(citizen.role, 'CITIZEN');
    assert.equal(isStaffRole(citizen.role), false);

    // Expired token rejected
    const expiredToken = signHs256Jwt(
      {
        sub: 'officer-02',
        role: 'ADMIN',
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      secret
    );
    assert.equal(verifyBearer(`Bearer ${expiredToken}`), null);

    // Wrong signature rejected
    const forgedToken = signHs256Jwt(
      {
        sub: 'attacker',
        role: 'ADMIN',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      'wrong-secret'
    );
    assert.equal(verifyBearer(`Bearer ${forgedToken}`), null);
  } finally {
    if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});
