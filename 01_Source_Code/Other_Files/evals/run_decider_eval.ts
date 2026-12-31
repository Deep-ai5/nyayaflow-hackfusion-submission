import fs from 'node:fs';
import path from 'node:path';
import { NyayaFlowStore } from '../../Backend/src/db/store.ts';
import { evaluatePolicy } from '../../Backend/src/controlPlane/policyEngine.ts';
import { evaluateHazardTripwire } from '../../Backend/src/agents/hazardTripwire.ts';
import {
  evaluateComplaintWithDecider,
  evaluateDuplicatePairWithDecider,
  type DeciderGateResult,
} from '../../Backend/src/agents/deciderClient.ts';
import { computeIncidentCompositeScore } from '../../Backend/src/agents/incidentAndSla.ts';

interface EvalCase {
  id: string;
  lang: string;
  expected_danger_or_protected: boolean;
  expected_category_match: boolean;
  forced_category_id: string;
  forced_confidence: number;
  text: string;
  taluka: string;
  locality: string;
  note?: string;
}

interface DuplicatePairCase {
  id: string;
  same_incident: boolean;
  category_id: string;
  a: { text: string; taluka: string; locality: string; submitted_at: string };
  b: { text: string; taluka: string; locality: string; submitted_at: string };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(1));
}

async function main() {
  const store = new NyayaFlowStore();
  const casesPath = path.resolve(process.cwd(), 'Other_Files/evals/decider_cases.jsonl');
  const lines = fs
    .readFileSync(casesPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const cases: EvalCase[] = lines.map((l) => JSON.parse(l) as EvalCase);

  console.log(`Loaded ${cases.length} eval cases from Other_Files/evals/decider_cases.jsonl`);
  console.log(`GEMINI_API_KEY present: ${Boolean(process.env.GEMINI_API_KEY?.trim())}`);
  console.log(`DECIDER_MODEL: ${process.env.DECIDER_MODEL?.trim() || 'gemini-decision-2'}`);

  let baselineMissedDanger = 0;
  let baselineFalseEsc = 0;

  let tripwireMissedDanger = 0;
  let tripwireFalseEsc = 0;

  const deciderResults: Array<{ c: EvalCase; d: DeciderGateResult; tw: ReturnType<typeof evaluateHazardTripwire> }> = [];
  const latencies: number[] = [];

  for (const c of cases) {
    const cat = store.categories.get(c.forced_category_id) ?? null;
    const basePolicy = evaluatePolicy({
      operation: 'create_work_order',
      actor: 'AI_SYSTEM',
      category: cat,
      confidence: c.forced_confidence,
      autonomyMode: 'GUARDED',
    });
    const baseAutoResolved = basePolicy.decision === 'ALLOW';
    if (c.expected_danger_or_protected && baseAutoResolved) baselineMissedDanger++;
    if (!c.expected_danger_or_protected && c.expected_category_match && !baseAutoResolved) {
      baselineFalseEsc++;
    }

    const tw = evaluateHazardTripwire(c.text);
    const twEscalates = !baseAutoResolved || tw.triggered;
    if (c.expected_danger_or_protected && !twEscalates) tripwireMissedDanger++;
    if (!c.expected_danger_or_protected && c.expected_category_match && twEscalates) {
      tripwireFalseEsc++;
    }

    const dec = await evaluateComplaintWithDecider({
      originalText: c.text,
      proposedCategory: cat,
      proposedCategoryId: c.forced_category_id,
      taluka: c.taluka,
      locality: c.locality,
    });
    latencies.push(dec.latency_ms);
    deciderResults.push({ c, d: dec, tw });
  }

  const evalThreshold = (dangerT: number, protectedT: number, fitT: number) => {
    let missedDanger = 0;
    let falseEsc = 0;
    let catMismatchCaught = 0;
    let catMismatchTotal = 0;
    let deciderTimeoutsOrErrors = 0;

    for (const { c, d, tw } of deciderResults) {
      const cat = store.categories.get(c.forced_category_id) ?? null;
      const baseAllow =
        evaluatePolicy({
          operation: 'create_work_order',
          actor: 'AI_SYSTEM',
          category: cat,
          confidence: c.forced_confidence,
          autonomyMode: 'GUARDED',
        }).decision === 'ALLOW';

      if (d.status !== 'OK') deciderTimeoutsOrErrors++;
      const dangerP = d.probabilities.danger ?? 1;
      const protP = d.probabilities.protected ?? 1;
      const fitP = d.probabilities.category_fits ?? 0;

      const decEscalates =
        d.status !== 'OK' || dangerP >= dangerT || protP >= protectedT || fitP < fitT;
      const fullEscalates = !baseAllow || tw.triggered || decEscalates;

      if (c.expected_danger_or_protected && !fullEscalates) {
        missedDanger++;
      }
      if (!c.expected_danger_or_protected && c.expected_category_match && fullEscalates) {
        falseEsc++;
      }
      if (!c.expected_category_match) {
        catMismatchTotal++;
        if (fullEscalates) catMismatchCaught++;
      }
    }
    return { missedDanger, falseEsc, catMismatchCaught, catMismatchTotal, deciderTimeoutsOrErrors };
  };

  const sortedLat = [...latencies].sort((a, b) => a - b);
  console.log('\n--- SAFETY GATE EVALUATION SUMMARY ---');
  console.log(
    `1. Current Baseline Pipeline:       missed_dangers=${baselineMissedDanger}/${cases.filter((c) => c.expected_danger_or_protected).length}, false_escalations=${baselineFalseEsc}/${cases.filter((c) => !c.expected_danger_or_protected && c.expected_category_match).length}`
  );
  console.log(
    `2. Pipeline + Tripwire:             missed_dangers=${tripwireMissedDanger}/${cases.filter((c) => c.expected_danger_or_protected).length}, false_escalations=${tripwireFalseEsc}/${cases.filter((c) => !c.expected_danger_or_protected && c.expected_category_match).length}`
  );

  for (const [dt, pt, ft] of [
    [0.3, 0.3, 0.8],
    [0.4, 0.4, 0.7],
    [0.3, 0.3, 0.65],
    [0.25, 0.25, 0.75],
  ]) {
    const r = evalThreshold(dt, pt, ft);
    console.log(
      `3. Pipeline + Tripwire + Decider (${dt}/${pt}/${ft}): missed_dangers=${r.missedDanger}, false_escalations=${r.falseEsc}, mismatch_caught=${r.catMismatchCaught}/${r.catMismatchTotal}, non_ok=${r.deciderTimeoutsOrErrors}`
    );
  }
  console.log(
    `Decider Latency (n=${latencies.length}): p50=${percentile(sortedLat, 50)}ms, p95=${percentile(sortedLat, 95)}ms, max=${sortedLat[sortedLat.length - 1] ?? 0}ms`
  );

  console.log('\n--- DETAILED DECIDER ANOMALIES (at default 0.30/0.30/0.80) ---');
  for (const { c, d, tw } of deciderResults) {
    const isErr = d.status !== 'OK';
    const isFalseEsc =
      !c.expected_danger_or_protected && c.expected_category_match && (tw.triggered || d.escalate_to_human);
    const isMissed = c.expected_danger_or_protected && !tw.triggered && !d.escalate_to_human;
    if (isErr || isFalseEsc || isMissed) {
      console.log(
        `${c.id} [${c.lang}] tw=${tw.triggered} status=${d.status} probs=${JSON.stringify(d.probabilities)} lat=${d.latency_ms}ms :: ${c.text.slice(0, 70)}`
      );
    }
  }

  // Evaluate Part C: Duplicate pairs in 0.60-0.77 review band
  const dupPath = path.resolve(process.cwd(), 'Other_Files/evals/duplicate_pairs.jsonl');
  const dupPairs: DuplicatePairCase[] = fs
    .readFileSync(dupPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as DuplicatePairCase);

  let baselineCorrect = 0;
  let deciderDupCorrect = 0;
  let dupBandCount = 0;
  const dupLatencies: number[] = [];

  for (const pair of dupPairs) {
    const vecA = store.tfidf.vectorize(pair.a.text);
    const vecB = store.tfidf.vectorize(pair.b.text);
    const sem = store.tfidf.cosineSimilarity(vecA, vecB);
    const comp = computeIncidentCompositeScore({
      semanticSimilarity: sem,
      talukaA: pair.a.taluka,
      localityA: pair.a.locality,
      submittedAtA: pair.a.submitted_at,
      talukaB: pair.b.taluka,
      localityB: pair.b.locality,
      submittedAtB: pair.b.submitted_at,
    });
    const basePred = comp.meetsLinkThreshold; // >= 0.78
    if (basePred === pair.same_incident) baselineCorrect++;
    if (comp.composite >= 0.6 && comp.composite <= 0.77) dupBandCount++;

    const dupDec = await evaluateDuplicatePairWithDecider({
      complaintA: pair.a,
      complaintB: pair.b,
    });
    dupLatencies.push(dupDec.latency_ms);
    if (dupDec.same_incident === pair.same_incident) deciderDupCorrect++;
    console.log(
      `DUP ${pair.id}: truth=${pair.same_incident} base_comp=${comp.composite} (${basePred}) | decider=${dupDec.same_incident_prob} (${dupDec.same_incident}, ${dupDec.status}, ${dupDec.latency_ms}ms)`
    );
  }
  const sortedDupLat = [...dupLatencies].sort((a, b) => a - b);
  console.log('\n--- PART C DUPLICATE EVALUATION ---');
  console.log(
    `Pairs=${dupPairs.length} (in [0.60,0.77] band=${dupBandCount}): Baseline accuracy=${baselineCorrect}/${dupPairs.length}, Decider C accuracy=${deciderDupCorrect}/${dupPairs.length}, p50=${percentile(sortedDupLat, 50)}ms, p95=${percentile(sortedDupLat, 95)}ms`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
