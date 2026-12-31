import crypto from 'node:crypto';
import type {
  AgentSpan,
  ApprovalRequest,
  CaseHistory,
  CopilotDraft,
  Grievance,
  Incident,
  LanguageCode,
  RagEvidenceCase,
  SentimentType,
} from '../../../Other_Files/shared/types.ts';
import { computeApprovalPayloadHash, verifyAndConsumeApproval } from '../controlPlane/approvalGate.ts';
import { evaluatePolicy } from '../controlPlane/policyEngine.ts';
import { checkReportText, detectPromptInjection, historyForEmbedding, historyView } from '../controlPlane/untrusted.ts';
import { detectPromptInjection as detectExtensionInjection } from '../security/injectionDetector.ts';
import { computePriority } from '../controlPlane/priorityEngine.ts';
import {
  maskCitizenIdentity,
  redactPayloadForIdentityHiding,
  redactPiiText,
} from '../controlPlane/redactor.ts';
import { persistence } from '../db/persistence.ts';
import { pgRepository } from '../db/pgRepository.ts';
import { NyayaFlowStore } from '../db/store.ts';
import { computeDisputeLearningSignal } from './disputeMemory.ts';
import { applyPolicy, escalate, event, stageReassignment, workflow, tick, orderKey, stageApproval, stageTelegramUpdate } from '../workflow/cases.ts';
import { currentApproval, needsApproval } from '../../../Other_Files/shared/caseProgress.ts';
import {effective} from '../workflow/policy.ts';
import { generateCopilotDraftWithGemini } from './geminiClient.ts';
import {
  computeIncidentCompositeScore,
  evaluateProactiveSlaRisk,
} from './incidentAndSla.ts';
import { denseCosineSimilarity } from './denseVectorIndex.ts';
import type { SparseVector } from './vectorSearch.ts';
import { buildPublicTraceUrl } from '../../../Other_Files/shared/publicUrl.ts';
import { localOnlyCase } from '../workflow/privacy.ts';
import { stageIncidentMember } from '../workflow/incidents.ts';
import {
  buildExpectedPipelineStages,
  initialTraceLinks,
} from '../observability/traceExporter.ts';
import { recordToolCall } from './toolRegistry.ts';
import { evaluateHazardTripwire } from './hazardTripwire.ts';
import {
  evaluateComplaintWithDecider,
  evaluateDuplicatePairWithDecider,
  type DeciderDuplicateResult,
  type DeciderGateResult,
} from './deciderClient.ts';

import { isMissingLocationValue } from '../workflow/taluka.ts';

const INCIDENT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'near', 'with', 'from', 'that', 'this', 'are', 'not', 'been',
]);
const grievanceTokenCache = new WeakMap<Grievance, Set<string>>();

function extractIncidentTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length >= 3 && !INCIDENT_STOP_WORDS.has(w)) {
      out.add(w);
    }
  }
  return out;
}

function getCachedGrievanceTokens(g: Grievance): Set<string> {
  let cached = grievanceTokenCache.get(g);
  if (!cached) {
    cached = extractIncidentTokens(g.normalized_english_query);
    grievanceTokenCache.set(g, cached);
  }
  return cached;
}

function computeTokenJaccard(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let inter = 0;
  for (const w of smaller) {
    if (larger.has(w)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

export interface SubmitGrievanceInput {
  citizen_session_id?: string;
  internal_example?: boolean;
  citizen_name?: string;
  citizen_contact?: string;
  original_text: string;
  normalized_english_query: string;
  ai_summary?: string;
  language: LanguageCode;
  category_id: string | null;
  taluka: string;
  locality: string;
  landmark?: string | null;
  urgency: string;
  sentiment: SentimentType;
  confidence: number;
  use_gemini_copilot?: boolean;
  localProtection?: boolean;
  used_deterministic_fallback?: boolean;
  intake_model_used?: string;
  decider_override?: DeciderGateResult;
  decider_duplicate_override?: DeciderDuplicateResult;
  precomputed_query_vec?: SparseVector;
  precomputed_sparse_history?: { item: CaseHistory; sim: number; key: string }[];
  preassigned_grievance_id?: string;
  public_app_origin?: string;
  defer_db_persistence?: boolean;
  defer_copilot_enrichment?: boolean;
  answers?: Record<string,unknown>;
  submission_key?:string;
  submission_digest?:string;
  submission_id?: string;
}

export async function runGrievancePipeline(
  store: NyayaFlowStore,
  input: SubmitGrievanceInput
): Promise<Grievance> {
  const started = performance.now();
  const elapsed = (since: number) => Number((performance.now() - since).toFixed(3));
  const sandbox = persistence.isSandbox;
  const reportCheck = checkReportText(input);
  const extInjection = detectExtensionInjection(
    [input.original_text, input.normalized_english_query, input.ai_summary].filter(Boolean).join('\n')
  );
  const ctxRedaction = { citizenName: input.citizen_name, citizenPhone: input.citizen_contact };
  const display = (text: string) => redactPiiText(text, ctxRedaction);
  // Keep the exact report in the authoritative record. Use redacted copies in
  // all derived fields including the audit, incident title and officer draft.
  const redactedText = display(input.original_text);
  input = {
    ...input,
    normalized_english_query: display(input.normalized_english_query),
    ai_summary: input.ai_summary && display(input.ai_summary),
    taluka: display(input.taluka),
    locality: display(input.locality),
    landmark: input.landmark && display(input.landmark),
  };
  const traceId = `TRC-${crypto.randomBytes(5).toString('hex')}`;
  const spans: AgentSpan[] = [];
  const nowIso = store.getEffectiveNowIso();
  const grievanceId = input.preassigned_grievance_id&&!store.grievances.has(input.preassigned_grievance_id)?input.preassigned_grievance_id:store.nextGrievanceId();
  const sessionId = input.citizen_session_id || `CIT-${crypto.randomBytes(3).toString('hex')}`;

  // Look up Category Master dynamically at runtime (never hardcoded)
  const categoryStart = performance.now();
  const snapshot = store.snapshot;
  const master = input.category_id ? store.categories.get(input.category_id) : null;
  const category = master ? effective(snapshot,master,input.taluka,input.answers).category : null;
  const department = store.intakeDepartment(category);
  const categoryMs = elapsed(categoryStart);
  const tripwire = evaluateHazardTripwire(input.original_text);
  const protectedInput = !!(category?.sensitive || category?.identity_hiding || tripwire.triggered || input.localProtection);
  const localOnly = protectedInput || sandbox || reportCheck.detected;

  const locationMissing =
    isMissingLocationValue(input.taluka) || isMissingLocationValue(input.locality);
  const usedDeterministicFallback = Boolean(
    input.used_deterministic_fallback ||
      (input.intake_model_used && /deterministic|fallback/i.test(input.intake_model_used))
  );

  const { maskedName, maskedContact } = maskCitizenIdentity(
    input.citizen_name,
    input.citizen_contact
  );
  // Node 1: IntakeAgent span
  spans.push({
    span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
    agent_name: 'IntakeAgent',
    status: 'OK',
    latency_ms: elapsed(started),
    confidence: input.confidence,
    summary: `Extracted ${category?.category_id ?? 'UNMATCHED'} in ${input.taluka}/${input.locality} (${input.language.toUpperCase()})`,
    tool_calls: [
      recordToolCall({
        tool_name: 'get_category_rules',
        tool_mode: 'READ',
        args: { category_id: input.category_id ?? 'UNMATCHED' },
        policy_decision: 'ALLOW',
        rule_id: 'RULE_READ_CATEGORY_MASTER',
        status: 'OK',
        duration_ms: categoryMs,
        result_summary: category
          ? `Matched ${category.category_id} (${category.subcategory}) · sensitive=${category.sensitive}, identity_hiding=${category.identity_hiding}, auto_resolve=${category.auto_resolution_allowed}`
          : 'No matching Category Master row — will fail closed to human review.',
        result_payload: category
          ? {
              category_id: category.category_id,
              department_id: category.responsible_department_id,
              sensitive: category.sensitive,
              identity_hiding: category.identity_hiding,
              sla_days: category.sla_days,
              policy_version: category.policy_version,
            }
          : { matched: false },
        timestamp: nowIso,
      }),
    ],
    metadata: {
      language: input.language,
      taluka: input.taluka,
      locality: input.locality,
      sentiment: input.sentiment,
    },
  });

  // Node 2 + Node 3b overlap: run RetrievalAgent (DenseVectorManager.rankCandidates) and DeciderSafetyGate
  // concurrently when localOnly is false and no prompt injection is present on input or precomputed shortlist.
  const retrievalStart = performance.now();
  const queryVec = input.precomputed_query_vec ?? store.tfidf.vectorize(input.normalized_english_query);

  const historyPool = store.getHistoryPool(category?.category_id);
  const precomputedHistoryInjection = Boolean(
    input.precomputed_sparse_history?.slice(0, 5).some(({ item: h }) =>
      detectPromptInjection(
        [h.complaint_text, h.resolution_text, h.citizen_feedback, h.broad_location_locality, h.broad_location_taluka]
          .filter(Boolean)
          .join('\n')
      ).detected
    )
  );
  const redactedOrigForDecider = redactPiiText(input.original_text, ctxRedaction);
  const redactedTalukaForDecider = redactPiiText(input.taluka, ctxRedaction);
  const redactedLocalityForDecider = redactPiiText(input.locality, ctxRedaction);

  const rankPromise = store.denseVectors.rankCandidates({
    localOnly,
    queryKey: `grv:${grievanceId}`,
    queryText: `${redactPiiText(input.normalized_english_query, ctxRedaction)} ${category?.category ?? ''} ${category?.subcategory ?? ''}`.trim(),
    querySparse: queryVec,
    candidates: historyPool,
    getKey: (h) => `hist:${h.grievance_id}`,
    getText: historyForEmbedding,
    getSparse: (h) => store.historyVectors.get(h.grievance_id),
    tfidf: store.tfidf,
    topK: 5,
    densePoolSize: 16,
    precomputedSparseScored: input.precomputed_sparse_history,
  });

  const canOverlapDecider = Boolean(
    !input.decider_override &&
      !localOnly &&
      !extInjection.detected &&
      !precomputedHistoryInjection
  );

  let rankResult: Awaited<typeof rankPromise>;
  let overlappedDeciderGate: DeciderGateResult | undefined;
  if (canOverlapDecider) {
    const [r, d] = await Promise.all([
      rankPromise,
      evaluateComplaintWithDecider({
        localOnly: protectedInput,
        offline: false,
        originalText: redactedOrigForDecider,
        proposedCategory: category,
        proposedCategoryId: input.category_id,
        taluka: redactedTalukaForDecider,
        locality: redactedLocalityForDecider,
      }),
    ]);
    rankResult = r;
    overlappedDeciderGate = d;
  } else {
    rankResult = await rankPromise;
  }

  const retrievalEngine = rankResult.engine;
  const historyCheck = detectPromptInjection(rankResult.ranked.flatMap(({item: h}) => [
    h.complaint_text, h.resolution_text, h.citizen_feedback, h.broad_location_locality, h.broad_location_taluka,
  ]).join('\n'));
  const untrustedDirective = reportCheck.detected || historyCheck.detected || extInjection.detected;
  const evidenceCases: RagEvidenceCase[] = rankResult.ranked.map(({ item, similarity: sim }) => {
    const h = historyView(item);
    return {
      grievance_id: h.grievance_id,
      complaint_text: h.complaint_text,
      resolution_text: h.resolution_text || 'Pending resolution in historical archive.',
      citizen_feedback: h.citizen_feedback || 'No citizen feedback recorded.',
      data_origin: h.data_origin || 'synthetic_nanded_corpus',
      taluka: h.broad_location_taluka,
      locality: h.broad_location_locality,
      similarity_score: Number(sim.toFixed(3)),
      resolution_actor: h.resolution_actor,
      status: h.status,
      advisory_label: 'Supporting Recommendation, Not Policy',
    };
  });

  const historicalDurations = store.getHistoricalDurations(category?.category_id);
  const p75Hours = store.getHistoricalP75Hours(category?.category_id ?? null);
  const p75Summary = p75Hours > 0 ? `P75=${p75Hours}h` : 'P75 unavailable';
  const p75Metadata = { p75_hours: p75Hours || null, p75_sample_count: historicalDurations.length };
  const searchMs = elapsed(retrievalStart);

  let actionPlan = [
    `Verify site conditions in ${input.locality}, ${input.taluka} taluka.`,
    `Dispatch ${department?.department_name ?? 'District Coordination'} inspection unit.`,
    category?.sensitive
      ? 'Mandatory confidential officer review and verification prior to any closure.'
      : 'Confirm field completion and send bilingual status update to citizen.',
  ];
  let citizenReplyEn = `Your complaint (${grievanceId}) regarding ${
    category?.subcategory ?? 'civic service'
  } in ${input.locality}, ${input.taluka} is logged with ${
    department?.department_name ?? 'District Coordination Cell'
  }.`;
  let citizenReplyMr = `${input.locality}, ${input.taluka} येथील तुमची तक्रार (${grievanceId}) ${
    department?.department_name ?? 'जिल्हा तक्रार कक्ष'
  } कडे नोंदवली आहे.`;

  const shouldEnrichCopilot = Boolean(
    !localOnly && !historyCheck.detected && input.use_gemini_copilot && process.env.GEMINI_API_KEY
  );
  const copilotEvidence = shouldEnrichCopilot
    ? evidenceCases.filter((_, i) => {
        const h = rankResult.ranked[i].item;
        return !h.sensitive && !h.identity_hiding;
      })
    : [];
  const copilotInput = shouldEnrichCopilot
    ? {
        normalizedEnglish: redactPiiText(input.normalized_english_query, ctxRedaction),
        category,
        departmentName: department?.department_name ?? 'District Grievance Coordination Cell',
        taluka: redactPiiText(input.taluka, ctxRedaction),
        locality: redactPiiText(input.locality, ctxRedaction),
        evidenceCases: copilotEvidence,
      }
    : null;

  if (copilotInput && !input.defer_copilot_enrichment) {
    try {
      const aiDraft = await generateCopilotDraftWithGemini(copilotInput);
      actionPlan = aiDraft.action_plan;
      citizenReplyEn = aiDraft.citizen_reply_en;
      citizenReplyMr = aiDraft.citizen_reply_mr;
    } catch {
      // Keep deterministic copilot draft when upstream LLM is unavailable
    }
  }

  const disputeLearning = computeDisputeLearningSignal({
    categoryId: category?.category_id ?? null,
    taluka: input.taluka,
    grievances: store.getGrievancesByCategory(category?.category_id ?? null),
    caseHistory: historyPool,
  });

  const copilotDraft: CopilotDraft = {
    summary: input.ai_summary || input.normalized_english_query,
    recommended_department_id: department?.department_id ?? '',
    recommended_department_name:
      department?.department_name ?? 'Awaiting classification',
    action_plan: actionPlan,
    citizen_reply_en: citizenReplyEn,
    citizen_reply_mr: citizenReplyMr,
    evidence_cases: evidenceCases.slice(0, 3),
    p75_resolution_hours: p75Hours,
    dispute_learning: disputeLearning,
  };

  spans.push({
    span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
    agent_name: 'RetrievalAgent',
    status: 'OK',
    latency_ms: elapsed(retrievalStart),
    summary: `Retrieved ${evidenceCases.length} historical Nanded cases via ${retrievalEngine} (top sim=${evidenceCases[0]?.similarity_score ?? 0}, ${p75Summary})`,
    tool_calls: [
      recordToolCall({
        tool_name: 'search_historical_cases',
        tool_mode: 'READ',
        args: {
          normalized_english_query: input.normalized_english_query.slice(0, 120),
          category_id: category?.category_id ?? null,
          retrieval_engine: retrievalEngine,
          top_k: 5,
        },
        policy_decision: 'ALLOW',
        rule_id: 'RULE_RAG_ADVISORY_ONLY',
        status: 'OK',
        duration_ms: searchMs,
        result_summary: `Returned ${evidenceCases.length} supporting precedents via ${retrievalEngine} (top=${evidenceCases[0]?.grievance_id ?? 'none'}, sim=${evidenceCases[0]?.similarity_score ?? 0})`,
        result_payload: {
          retrieval_engine: retrievalEngine,
          dense_dimension: rankResult.denseDimension,
          retrieved_ids: evidenceCases.map((e) => e.grievance_id),
          p75_resolution_hours: p75Hours || null,
          p75_sample_count: historicalDurations.length,
          advisory_only: true,
        },
        timestamp: nowIso,
      }),
    ],
    metadata: {
      embedding_pipeline:
        retrievalEngine === 'gemini-embedding-2'
          ? `gemini-embedding-2 dense cosine (dim=${rankResult.denseDimension ?? 'n/a'})`
          : 'normalized_english_query -> TF-IDF cosine fallback',
      corpus_size: store.caseHistory.length,
      pool_size: historyPool.length,
      p75_sample_count: historicalDurations.length,
      retrieval_engine: retrievalEngine,
      dense_dimension: rankResult.denseDimension,
      retrieved_ids: evidenceCases.map((e) => e.grievance_id),
      top_similarity: evidenceCases[0]?.similarity_score ?? 0,
    },
  });

  // Node 3: IncidentAgent (O(1) category bucket + bounded window, cached token sets, honest semantic+geo+temporal scoring; zero silent merge)
  let linkedIncidentId: string | null = null;
  let distinctCitizensInIncident = 1;
  let hasOpenDuplicateReview = false;
  let advisoryDuplicateDecider: DeciderDuplicateResult | null = null;

  const deciderGate: DeciderGateResult =
    input.decider_override ??
    (overlappedDeciderGate && !untrustedDirective
      ? overlappedDeciderGate
      : await evaluateComplaintWithDecider({
          localOnly: protectedInput,
          offline: sandbox || untrustedDirective,
          originalText: redactedOrigForDecider,
          proposedCategory: category,
          proposedCategoryId: input.category_id,
          taluka: redactedTalukaForDecider,
          locality: redactedLocalityForDecider,
        }));
  const deciderIsDangerOrProtected = Boolean(deciderGate.is_danger || deciderGate.is_protected);
  const incidentStart = performance.now();
  let stageIncident:(()=>void)|undefined;
  if (category && !locationMissing && !protectedInput && !deciderIsDangerOrProtected && !['C010','C026'].includes(category.category_id)) {
    const categoryPool = store.getGrievancesByCategory(category.category_id);
    const nowMs = Date.parse(nowIso);
    // Bound worst-case scan per insert to most recent 150 active tickets in category
    const maxScanStart = Math.max(0, categoryPool.length - 150);

    let bestMatch: {
      grievance: Grievance;
      score: ReturnType<typeof computeIncidentCompositeScore>;
    } | null = null;

    const queryTokens = extractIncidentTokens(input.normalized_english_query);
    const queryDense = store.denseVectors.getVector(`grv:${grievanceId}`);
    for (let idx = categoryPool.length - 1; idx >= maxScanStart; idx -= 1) {
      const other = categoryPool[idx];
      if(other.taluka.trim().toLowerCase()!==input.taluka.trim().toLowerCase()||isMissingLocationValue(other.locality))continue;
      if(other.incident_id&&(store.incidents.get(other.incident_id)?.members.length??250)>=250)continue;
      const diffDays = Math.abs(nowMs - Date.parse(other.submitted_at)) / 86400000;
      if (diffDays > 14||other.status==='RESOLVED'||other.workflow?.repairedAt||other.sensitive||other.identity_hiding||other.is_danger_case) continue;

      const otherDense = store.denseVectors.getVector(`grv:${other.id}`);
      const otherVec = store.grievanceVectors.get(other.id);
      const tfidfOrDense =
        queryDense && otherDense
          ? denseCosineSimilarity(queryDense, otherDense)
          : otherVec
          ? store.tfidf.cosineSimilarity(queryVec, otherVec)
          : 0;
      const lexicalOverlap = computeTokenJaccard(queryTokens, getCachedGrievanceTokens(other));
      const honestSemantic = Math.min(1, Math.max(tfidfOrDense, lexicalOverlap));

      const score = computeIncidentCompositeScore({
        semanticSimilarity: honestSemantic,
        talukaA: input.taluka,
        localityA: input.locality,
        submittedAtA: nowIso,
        talukaB: other.taluka,
        localityB: other.locality,
        submittedAtB: other.submitted_at,
      });

      if (score.meetsReviewThreshold && (!bestMatch || score.composite > bestMatch.score.composite)) {
        bestMatch = { grievance: other, score };
      }
    }

    // Cross-worker pgvector 14-day HNSW search when active & dense vector is ready
    if (!localOnly && !bestMatch && pgRepository.isEnabled && queryDense) {
      const pgMatches = await pgRepository.matchRecentTalukaGrievances({
        queryEmbedding: queryDense,
        taluka: input.taluka,
        matchThreshold: 0.78,
        matchCount: 5,
      });
      for (const m of pgMatches) {
        if (m.category_id && m.category_id !== category.category_id) continue;
        const localG = store.grievances.get(m.ticket_id);
        if (!localG||localG.sensitive||localG.identity_hiding||localG.is_danger_case||localG.status==='RESOLVED'||localG.workflow?.repairedAt) continue;
        if(localG.category_id!==category.category_id||localG.taluka!==input.taluka||isMissingLocationValue(localG.locality))continue;
        if(localG.incident_id&&(store.incidents.get(localG.incident_id)?.members.length??250)>=250)continue;
        const score = computeIncidentCompositeScore({
          semanticSimilarity: Math.min(1, Math.max(0, m.similarity)),
          talukaA: input.taluka,
          localityA: input.locality,
          submittedAtA: nowIso,
          talukaB: localG.taluka,
          localityB: localG.locality,
          submittedAtB: localG.submitted_at,
        });
        if (score.meetsReviewThreshold && (!bestMatch || score.composite > bestMatch.score.composite)) {
          bestMatch = { grievance: localG, score };
        }
      }
    }

    if (bestMatch) {
      if (!bestMatch.score.meetsLinkThreshold) {
        hasOpenDuplicateReview = true;
        // Part C (advisory only): run Decisions API same_incident check for [0.60, 0.77] review band
        if (input.decider_duplicate_override) {
          advisoryDuplicateDecider = input.decider_duplicate_override;
        } else if (!localOnly && !untrustedDirective && !input.decider_override && !checkReportText(bestMatch.grievance).detected) {
          advisoryDuplicateDecider = await evaluateDuplicatePairWithDecider({
            complaintA: {
              text: bestMatch.grievance.redacted_text ?? redactPiiText(bestMatch.grievance.original_text),
              taluka: bestMatch.grievance.taluka,
              locality: bestMatch.grievance.locality,
              submitted_at: bestMatch.grievance.submitted_at,
            },
            complaintB: {
              text: redactPiiText(input.original_text, ctxRedaction),
              taluka: input.taluka,
              locality: input.locality,
              submitted_at: nowIso,
            },
          });
        }
      }

      const anchor=bestMatch.grievance;
      const prior=anchor.incident_id?store.incidents.get(anchor.incident_id):undefined;
      let incident: Incident | undefined = prior?.status==='REJECTED'?undefined:structuredClone(prior);

      if (!incident) {
        const incId = store.nextIncidentId();
        incident = {
          incident_id: incId,
          title: `${category.subcategory} cluster in ${input.locality}, ${input.taluka}`,
          category_id: category.category_id,
          taluka: input.taluka,
          locality: input.locality,
          status: 'AI_PROPOSED',
          distinct_citizen_count: 1,
          created_at: nowIso,
          members: [
            {
              id: `MEM-${crypto.randomBytes(3).toString('hex')}`,
              incident_id: incId,
              grievance_id: bestMatch.grievance.id,
              citizen_session_id: bestMatch.grievance.citizen_session_id,
              similarity_score: bestMatch.score.semantic,
              geo_score: bestMatch.score.geo,
              temporal_score: bestMatch.score.temporal,
              composite_score: bestMatch.score.composite,
              relationship_type: bestMatch.score.relationshipType,
              link_state: 'AI_PROPOSED',
            },
          ],
        };
      }

        incident.status = 'AI_PROPOSED';
        incident.members.push({
          id: `MEM-${crypto.randomBytes(3).toString('hex')}`,
          incident_id: incident.incident_id,
          grievance_id: grievanceId,
          citizen_session_id: sessionId,
          similarity_score: bestMatch.score.semantic,
          geo_score: bestMatch.score.geo,
          temporal_score: bestMatch.score.temporal,
          composite_score: bestMatch.score.composite,
          relationship_type: bestMatch.score.relationshipType,
          link_state: 'AI_PROPOSED',
        });
        incident.distinct_citizen_count = new Set(incident.members.map(m => m.citizen_session_id)).size;

      linkedIncidentId = incident.incident_id;
      distinctCitizensInIncident = incident.distinct_citizen_count;
      const proposal=incident;
      stageIncident=()=>{
        if(store.grievances.get(anchor.id)!==anchor||(prior&&store.incidents.get(prior.incident_id)!==prior))throw Error('Incident changed during intake; retry');
        for (const member of proposal.members) {
          if (member.grievance_id === grievanceId) continue;
          const current = store.grievances.get(member.grievance_id);
          if (!current || current.incident_id !== anchor.incident_id || current.sensitive || current.identity_hiding || current.is_danger_case) {
            throw Error('Incident membership changed during intake; retry');
          }
          stageIncidentMember(store, current, proposal, nowIso);
        }
        persistence.persistIncident(proposal,prior?.incident_id!==proposal.incident_id);
        persistence.afterCommit(()=>store.incidents.set(proposal.incident_id,proposal));
      };
    }
  }

  const incidentMs = elapsed(incidentStart);
  spans.push({
    span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
    agent_name: 'IncidentAgent',
    status: 'OK',
    latency_ms: incidentMs,
    summary: linkedIncidentId
      ? `Linked ${grievanceId} -> ${linkedIncidentId} (AI_PROPOSED, distinct_citizens=${distinctCitizensInIncident})`
      : 'No duplicate cluster above review threshold; standalone case',
    tool_calls: [
      recordToolCall({
        tool_name: 'detect_duplicate_incidents',
        tool_mode: 'READ',
        args: {
          category_id: category?.category_id ?? null,
          taluka: input.taluka,
          locality: input.locality,
        },
        policy_decision: 'ALLOW',
        rule_id: 'RULE_ZERO_SILENT_MERGE',
        status: 'OK',
        duration_ms: incidentMs,
        result_summary: linkedIncidentId
          ? `Proposed reversible link to ${linkedIncidentId} (${distinctCitizensInIncident} distinct citizens); individual ID ${grievanceId} preserved.${advisoryDuplicateDecider ? ` Part C advisory same_incident=${advisoryDuplicateDecider.same_incident_prob}` : ''}`
          : 'No active duplicate cluster exceeded 0.60 review threshold.',
        result_payload: {
          incident_id: linkedIncidentId,
          distinct_citizens: distinctCitizensInIncident,
          has_open_duplicate_review: hasOpenDuplicateReview,
          advisory_duplicate_decider: advisoryDuplicateDecider,
        },
        timestamp: nowIso,
      }),
    ],
    metadata: {
      incident_id: linkedIncidentId,
      distinct_citizens: distinctCitizensInIncident,
      has_open_duplicate_review: hasOpenDuplicateReview,
      advisory_duplicate_decider: advisoryDuplicateDecider,
    },
  });

  // Node 3b: Hazard Tripwire + Gemini Decider Gate (A: danger/protected on ORIGINAL text, B: category_fits)
  const effectiveSensitive = Boolean(
    category?.sensitive || input.localProtection || tripwire.is_danger || tripwire.is_protected || deciderIsDangerOrProtected
  );
  const isDangerCase = Boolean(
    tripwire.is_danger ||
      deciderGate.is_danger ||
      category?.category_id === 'C010' ||
      category?.category_id === 'C026'
  );

  const escalationReasons: string[] = [];
  if (untrustedDirective) {
    const sources = [reportCheck.detected && 'citizen report', historyCheck.detected && 'retrieved history'].filter(Boolean);
    escalationReasons.push(`RULE_PROMPT_INJECTION_BLOCKED · ${sources.join(' and ')} contained an unauthorized directive. Officer review required.`);
  }
  if (tripwire.triggered) {
    escalationReasons.push(`Rule 1 · ${tripwire.rule_id}: ${tripwire.reason}`);
  }
  if (usedDeterministicFallback) {
    escalationReasons.push(
      `Rule 2 · RULE_FALLBACK_INTAKE_HUMAN_REVIEW: Intake used deterministic fallback (${input.intake_model_used ?? 'deterministic-local-fallback'}).`
    );
  }
  if (deciderGate.is_danger || deciderGate.is_protected) {
    escalationReasons.push(`Rule 3 · ${deciderGate.rule_fired ?? 'RULE_DECIDER_DANGER_OR_PROTECTED'}: ${deciderGate.reason}`);
  } else if (
    deciderGate.status === 'OK' &&
    deciderGate.probabilities.category_fits !== null &&
    deciderGate.probabilities.category_fits < deciderGate.thresholds.category_fits_min
  ) {
    escalationReasons.push(`Rule 4 · ${deciderGate.rule_fired ?? 'RULE_DECIDER_CATEGORY_MISMATCH'}: ${deciderGate.reason}`);
  } else if (deciderGate.status !== 'OK') {
    escalationReasons.push(`Rule 5 · ${deciderGate.rule_fired ?? 'RULE_DECIDER_UNAVAILABLE_HUMAN_REVIEW'}: ${deciderGate.reason}`);
  }
  if (locationMissing) {
    escalationReasons.push(
      `Rule 6 · RULE_MISSING_LOCATION_HUMAN_REVIEW: Location is missing (${input.taluka} / ${input.locality}); human verification required.`
    );
  }

  spans.push({
    span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
    agent_name: 'DeciderSafetyGate',
    status: tripwire.triggered || deciderGate.escalate_to_human ? 'PAUSED' : 'OK',
    latency_ms: deciderGate.latency_ms,
    confidence: deciderGate.probabilities.category_fits ?? 0,
    summary: `${deciderGate.model} (${deciderGate.status}) · danger=${deciderGate.probabilities.danger ?? 'null'}, protected=${deciderGate.probabilities.protected ?? 'null'}, category_fits=${deciderGate.probabilities.category_fits ?? 'null'}${tripwire.triggered ? ` · tripwire=${tripwire.rule_id}` : ''}`,
    tool_calls: [
      recordToolCall({
        tool_name: 'evaluate_decider_and_tripwire',
        tool_mode: 'POLICY_GATE',
        args: {
          model: deciderGate.model,
          proposed_category_id: category?.category_id ?? null,
          thresholds: deciderGate.thresholds,
          redacted_input_preview: redactPiiText(deciderGate.redacted_input_preview, ctxRedaction),
        },
        policy_decision: tripwire.triggered || deciderGate.escalate_to_human ? 'ASK' : 'ALLOW',
        rule_id:
          tripwire.rule_id ??
          deciderGate.rule_fired ??
          'RULE_DECIDER_PASS',
        status: tripwire.triggered || deciderGate.escalate_to_human ? 'PAUSED' : 'OK',
        duration_ms: deciderGate.latency_ms,
        result_summary: redactPiiText(
          tripwire.triggered ? `${tripwire.reason} | ${deciderGate.reason}` : deciderGate.reason,
          ctxRedaction
        ),
        result_payload: {
          model: deciderGate.model,
          status: deciderGate.status,
          probabilities: deciderGate.probabilities,
          thresholds: deciderGate.thresholds,
          rule_fired: tripwire.rule_id ?? deciderGate.rule_fired,
          latency_ms: deciderGate.latency_ms,
          tripwire_signals: tripwire.matched_signals,
        },
        timestamp: nowIso,
      }),
    ],
    metadata: {
      model: deciderGate.model,
      status: deciderGate.status,
      probabilities: deciderGate.probabilities,
      thresholds: deciderGate.thresholds,
      rule_fired: tripwire.rule_id ?? deciderGate.rule_fired,
      latency_ms: deciderGate.latency_ms,
      tripwire_triggered: tripwire.triggered,
      tripwire_rule_id: tripwire.rule_id,
    },
  });

  // Node 4: PolicyAgent (Deterministic Control Plane check — only authority; can never downgrade)
  const policyStart = performance.now();
  const policyEval = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category,
    confidence: input.confidence,
    autonomyMode: store.autonomyMode,
    hasOpenDuplicateReview,
    hazardTripwireTriggered: tripwire.triggered,
    hazardTripwireRuleId: tripwire.rule_id,
    hazardTripwireReason: tripwire.reason,
    usedDeterministicFallback,
    deciderEscalated: deciderGate.escalate_to_human,
    deciderRuleId: deciderGate.rule_fired,
    deciderReason: deciderGate.reason,
    deciderIsDangerOrProtected,
    locationMissing,
    untrustedDirective,
  });
  if (policyEval.decision === 'ALLOW' && !department) {
    policyEval.decision = 'ASK';
    policyEval.rule_id = 'RULE_MISSING_DEPARTMENT';
    policyEval.reason = 'Choose a department from the active directory before dispatch.';
    escalationReasons.push(policyEval.reason);
  }
  if(policyEval.decision==='ALLOW'&&category&&effective(snapshot,category,input.taluka,{landmark:input.landmark,...input.answers}).missing.length){
    policyEval.decision='ASK';policyEval.rule_id='RULE_REQUIRED_DETAILS';policyEval.reason='Required policy answers are missing. Follow up before dispatch.';
    escalationReasons.push(policyEval.reason);
  }

  const policyMs = elapsed(policyStart);
  spans.push({
    span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
    agent_name: 'PolicyAgent',
    status: policyEval.decision === 'ALLOW' ? 'OK' : policyEval.decision === 'ASK' ? 'PAUSED' : 'BLOCKED',
    latency_ms: policyMs,
    confidence: input.confidence,
    summary: `${policyEval.decision} (${policyEval.rule_id}) · Zero-LLM Deterministic Gate`,
    tool_calls: [
      recordToolCall({
        tool_name: 'evaluate_policy_gate',
        tool_mode: 'POLICY_GATE',
        args: {
          operation: 'create_work_order',
          actor: 'AI_SYSTEM',
          category_id: category?.category_id ?? null,
          confidence: input.confidence,
          autonomy_mode: store.autonomyMode,
          hazard_tripwire: tripwire.triggered,
          used_fallback: usedDeterministicFallback,
          decider_escalated: deciderGate.escalate_to_human,
          location_missing: locationMissing,
          untrusted_directive: untrustedDirective,
        },
        policy_decision: policyEval.decision,
        rule_id: policyEval.rule_id,
        status: policyEval.decision === 'ALLOW' ? 'OK' : policyEval.decision === 'ASK' ? 'PAUSED' : 'BLOCKED',
        duration_ms: policyMs,
        result_summary: policyEval.reason,
        result_payload: {
          decision: policyEval.decision,
          rule_id: policyEval.rule_id,
          policy_version: policyEval.policy_version,
        },
        timestamp: nowIso,
      }),
    ],
    metadata: {
      engine: 'deterministic-control-plane (0 LLMs)',
      rule_id: policyEval.rule_id,
      sensitive: effectiveSensitive,
      identity_hiding: category?.identity_hiding ?? false,
      auto_resolution_allowed: category?.auto_resolution_allowed ?? false,
      escalation_reasons: escalationReasons,
    },
  });

  // Node 5: PriorityAndSLAAgent (Deterministic math only)
  const priorityStart = performance.now();
  const rawPriority = computePriority({
    text: `${input.original_text} ${input.normalized_english_query}`,
    urgency: input.urgency,
    category,
    distinctCitizensInIncident,
    communityScope: input.normalized_english_query.toLowerCase().includes('residents'),
  });
  const priorityBreakdown =
    isDangerCase && rawPriority.band !== 'P1'
      ? {
          ...rawPriority,
          band: 'P1' as const,
          total_score: Math.max(rawPriority.total_score, 2.55),
          floor_applied: true,
          reasons: [
            ...rawPriority.reasons,
            'Physical safety / danger signal detected on original text -> elevated to P1 floor',
          ],
        }
      : rawPriority;

  const slaDays = category?.sla_days ?? 5;
  const dueDate = new Date(Date.parse(nowIso) + slaDays * 24 * 60 * 60 * 1000).toISOString();

  const priorityMs = elapsed(priorityStart);
  spans.push({
    span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
    agent_name: 'PriorityAndSLAAgent',
    status: 'OK',
    latency_ms: priorityMs,
    summary: `${priorityBreakdown.band} (score=${priorityBreakdown.total_score}) · SLA ${slaDays}d (${p75Summary})`,
    tool_calls: [
      recordToolCall({
        tool_name: 'compute_priority_and_sla',
        tool_mode: 'READ',
        args: {
          urgency: input.urgency,
          distinct_citizens: distinctCitizensInIncident,
          sla_days: slaDays,
        },
        policy_decision: 'ALLOW',
        rule_id: 'RULE_PRIORITY_FLOOR_PRESERVED',
        status: 'OK',
        duration_ms: priorityMs,
        result_summary: `Band ${priorityBreakdown.band} (score ${priorityBreakdown.total_score}, floor_applied=${priorityBreakdown.floor_applied}); due ${dueDate}`,
        result_payload: {
          band: priorityBreakdown.band,
          total_score: priorityBreakdown.total_score,
          due_at: dueDate,
          ...p75Metadata,
        },
        timestamp: nowIso,
      }),
    ],
    metadata: {
      priority_band: priorityBreakdown.band,
      priority_score: priorityBreakdown.total_score,
      sla_days: slaDays,
      ...p75Metadata,
    },
  });

  // Assemble Grievance record (preserve original_text verbatim; individual row never merged/dropped)
  const grievance: Grievance = {
    submission_key:input.submission_key,submission_digest:input.submission_digest,
    submission_id: input.submission_id ?? null,
    id: grievanceId,
    ...(input.internal_example ? { internal_example: true } : {}),
    citizen_session_id: sessionId,
    citizen_name_masked: maskedName,
    citizen_contact_masked: maskedContact,
    original_text: input.original_text,
    redacted_text: redactedText === input.original_text ? undefined : redactedText,
    normalized_english_query: input.normalized_english_query,
    ai_summary: input.ai_summary || input.normalized_english_query,
    language: input.language,
    category_id: category?.category_id ?? null,
    category_name: category?.category ?? 'Unclassified',
    subcategory_name: category?.subcategory ?? 'Requires Human Classification',
    department_id: department?.department_id ?? null,
    department_name:
      department?.department_name ?? 'Awaiting classification',
    taluka: input.taluka,
    locality: input.locality,
    landmark: input.landmark ?? null,
    urgency: input.urgency,
    sentiment: input.sentiment,
    confidence: input.confidence,
    priority_score: priorityBreakdown.total_score,
    priority_band: priorityBreakdown.band,
    priority_breakdown: priorityBreakdown,
    status: 'SUBMITTED',
    policy_decision: policyEval.decision,
    policy_rule_id: policyEval.rule_id,
    sensitive: effectiveSensitive,
    identity_hiding: category?.identity_hiding ?? false,
    ai_auto_closed: false,
    resolution_actor: null,
    resolution_notes: null,
    copilot_draft: copilotDraft,
    incident_id: linkedIncidentId,
    submitted_at: nowIso,
    due_at: dueDate,
    case_version: 1,
    trace_id: traceId,
    spans,
    retrieval_engine: retrievalEngine,
    used_deterministic_fallback: usedDeterministicFallback,
    intake_model_used: input.intake_model_used,
    escalation_rule_id: policyEval.decision === 'ALLOW' ? null : policyEval.rule_id,
    escalation_reasons: escalationReasons,
    is_danger_case: isDangerCase,
    injection_blocked: untrustedDirective,
    injection_flags: untrustedDirective
      ? Array.from(new Set([...reportCheck.matched_patterns, ...historyCheck.matched_patterns, ...extInjection.signals]))
      : [],
    decider_result: {
      status: deciderGate.status,
      model: deciderGate.model,
      latency_ms: deciderGate.latency_ms,
      escalate_to_human: deciderGate.escalate_to_human,
      rule_fired: deciderGate.rule_fired,
      is_danger: deciderGate.is_danger,
      is_protected: deciderGate.is_protected,
      probabilities: deciderGate.probabilities,
      thresholds: deciderGate.thresholds,
    },
  };

  // Node 6 & Durable Atomic Persistence Transaction (batches 5-8 SQLite writes into 1 WAL transaction, or defers to Redis Stream write-behind)
  const commitStage6 = () => {
    const gateStart = performance.now();
    if(snapshot!==store.snapshot) throw Error('Policy changed during intake. Retry this submission.');
    persistence.expectInsert(grievanceId);
    stageIncident?.();
    applyPolicy(grievance,snapshot,nowIso,{landmark:input.landmark,...input.answers});
    if(input.landmark&&!snapshot)workflow(grievance).answers.landmark=input.landmark;
    event(grievance,nowIso,'Intake','Report accepted · '+policyEval.rule_id);
    if (untrustedDirective) {
      event(grievance, nowIso, 'Policy', `INJECTION_BLOCKED · ${escalationReasons[0]}`);
      store.appendAuditLog({
        grievance_id: grievance.id,
        actor: 'CONTROL_PLANE', agent_name: 'PolicyAgent', model: 'deterministic-control-plane', confidence: 1,
        operation: 'block_untrusted_directive', policy_decision: 'DENY',
        rule_id: 'RULE_PROMPT_INJECTION_BLOCKED', policy_version: policyEval.policy_version,
        reasoning_summary: escalationReasons[0], trace_id: traceId,
        span_json: { report: reportCheck.matched_patterns, history: historyCheck.matched_patterns },
        result: 'DIRECTIVE_BLOCKED_REPORT_RETAINED',
      });
      if (extInjection.detected) {
        store.appendAuditLog({
          grievance_id: grievance.id,
          actor: 'CONTROL_PLANE', agent_name: 'InjectionGuard', model: 'deterministic-control-plane', confidence: 1,
          operation: 'block_prompt_injection', policy_decision: 'DENY',
          rule_id: 'INJECTION_BLOCKED', policy_version: policyEval.policy_version,
          reasoning_summary: `Prompt injection patterns (${extInjection.signals.join(', ')}) neutralized while retaining civic grievance.`,
          trace_id: traceId,
          span_json: { signals: extInjection.signals },
          result: 'INJECTION_BLOCKED',
        });
      }
    }

    let dispatched;
    const actionStart = performance.now();
    if (policyEval.decision === 'ALLOW' && department) {
      const rawWorkOrderPayload = {
        grievance_id: grievance.id,
        department_id: grievance.department_id,
        department_name: grievance.department_name,
        category_id: grievance.category_id,
        taluka: grievance.taluka,
        locality: grievance.locality,
        summary: redactPiiText(grievance.ai_summary, ctxRedaction),
        priority_band: grievance.priority_band,
      };

      const sanitizedPayload = redactPayloadForIdentityHiding(
        rawWorkOrderPayload,
        grievance.identity_hiding||grievance.sensitive,
        ctxRedaction
      );

      dispatched=store.dispatchOutbox({
        idempotencyKey: orderKey(grievance),
        grievanceId: grievance.id,
        grievance,
        channel: 'WORK_ORDER',
        department,
        recipient: department.department_name,
        payload: sanitizedPayload,
      });
      grievance.status = 'WORK_ORDER_DISPATCHED';

      event(grievance,nowIso,'Dispatch','Work order recorded · awaiting independent completion');

      const dispatchMs = elapsed(actionStart);
      spans.push({
        span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
        agent_name: 'ControlPlaneGate',
        status: 'OK',
        latency_ms: elapsed(gateStart),
        summary: 'Work order recorded · awaiting field completion',
        tool_calls: [
          recordToolCall({
            tool_name: 'create_work_order',
            tool_mode: 'WRITE',
            args: {
              grievance_id: grievance.id,
              department_id: grievance.department_id,
              recipient: department.department_name,
            },
            policy_decision: 'ALLOW',
            rule_id: policyEval.rule_id,
            status: 'OK',
            duration_ms: dispatchMs,
            idempotency_key: orderKey(grievance),
            result_summary: 'Work order recorded. See the outbox for external delivery receipts.',
            timestamp: nowIso,
          }),
        ],
        metadata: {
          final_status: grievance.status,
          ai_auto_closed: grievance.ai_auto_closed,
          simulated_completion: false,
          procedural_skill: 'skill:routine-civic-fasttrack',
        },
      });
    } else {
      grievance.status = 'PENDING_HUMAN_REVIEW';
      const proposedPayload = grievance.identity_hiding||grievance.sensitive||grievance.is_danger_case ? {
        grievance_id:grievance.id,department_id:grievance.department_id,category_id:grievance.category_id,summary:'Protected case'
      } : redactPayloadForIdentityHiding(
        {
          grievance_id: grievance.id,
          department_id: grievance.department_id,
          department_name: grievance.department_name,
          taluka: grievance.taluka,
          locality: grievance.locality,
          citizen_name: maskedName,
          citizen_contact: maskedContact,
          summary: redactPiiText(grievance.ai_summary, ctxRedaction),
        },
        grievance.identity_hiding||grievance.sensitive,
        ctxRedaction
      );

      const approvalId = store.nextApprovalId();
      workflow(grievance).approvalId=approvalId;
      const policyVersion = category?.policy_version ?? 1;
      const payloadHash = computeApprovalPayloadHash({
        grievance_id: grievance.id,
        proposed_action: 'assign_department_and_dispatch',
        action_payload: proposedPayload,
        case_version: grievance.case_version,
        policy_version: policyVersion,
      });

      const expiresAt = new Date(Date.parse(nowIso) + 48 * 60 * 60 * 1000).toISOString();
      const approval: ApprovalRequest = {
        approval_id: approvalId,
        grievance_id: grievance.id,
        proposed_action: 'assign_department_and_dispatch',
        action_payload: proposedPayload,
        payload_hash: payloadHash,
        case_version: grievance.case_version,
        policy_version: policyVersion,
        rule_id: policyEval.rule_id,
        status: 'PENDING',
        approver_id: null,
        approver_role: null,
        created_at: nowIso,
        expires_at: expiresAt,
        consumed_at: null,
      };
      persistence.afterCommit(()=>store.approvals.set(approvalId, approval));
      persistence.persistApproval(approval);

      const reviewMs = elapsed(actionStart);
      spans.push({
        span_id: `SPN-${crypto.randomBytes(3).toString('hex')}`,
        agent_name: 'ControlPlaneGate',
        status: policyEval.decision === 'ASK' ? 'PAUSED' : 'BLOCKED',
        latency_ms: elapsed(gateStart),
        summary: `${policyEval.decision} (${policyEval.rule_id}) -> Held for Officer Approval ${approvalId}`,
        tool_calls: [
          recordToolCall({
            tool_name: 'request_human_review',
            tool_mode: 'WRITE',
            args: {
              grievance_id: grievance.id,
              proposed_action: 'assign_department_and_dispatch',
              identity_hiding: grievance.identity_hiding,
            },
            policy_decision: policyEval.decision,
            rule_id: policyEval.rule_id,
            status: policyEval.decision === 'ASK' ? 'PAUSED' : 'BLOCKED',
            duration_ms: reviewMs,
            idempotency_key: approvalId,
            result_summary: `Created SHA-256 bound single-use ApprovalRequest ${approvalId} (digest=${payloadHash.slice(0, 16)}...)`,
            result_payload: {
              approval_id: approvalId,
              payload_hash_prefix: payloadHash.slice(0, 16),
              status: 'PENDING_HUMAN_REVIEW',
            },
            timestamp: nowIso,
          }),
        ],
        metadata: {
          approval_id: approvalId,
          payload_hash: payloadHash.slice(0, 16) + '...',
          identity_masked: grievance.identity_hiding,
          procedural_skill: grievance.sensitive
            ? 'skill:whistleblower-shield-gate'
            : 'skill:zero-silent-merge-cluster',
        },
      });
    }

    // Build exact 5-stage Section C Expected Pipeline using O(1) outbox lookup
    syncGrievanceGraph(store, grievance, dispatched ? [dispatched] : undefined);
    grievance.external_traces = initialTraceLinks(grievance, sandbox);
    if (input.public_app_origin !== undefined && grievance.external_traces && !localOnlyCase(grievance)) {
      grievance.external_traces = {
        ...grievance.external_traces,
        public_portal_url: buildPublicTraceUrl(grievance.trace_id, {
          explicitPublicUrl: input.public_app_origin,
        }),
      };
    }

    // Evaluate proactive SLA risk on creation using precomputed category historical durations
    const initialAlert = evaluateProactiveSlaRisk({
      grievance,
      category: category ?? undefined,
      effectiveNowIso: nowIso,
      historicalDurations,
    });
    if (initialAlert) {
      persistence.afterCommit(()=>store.alerts.set(initialAlert.alert_id, initialAlert));
      persistence.persistAlert(initialAlert);
    }

    store.appendAuditLog({
      grievance_id: grievance.id,
      actor: 'AI_SYSTEM',
      agent_name: 'DeciderSafetyGate',
      model: deciderGate.model,
      confidence: deciderGate.probabilities.category_fits ?? 0,
      operation: 'decider_safety_and_category_gate',
      policy_decision: policyEval.decision,
      rule_id: tripwire.rule_id ?? deciderGate.rule_fired ?? policyEval.rule_id,
      policy_version: category?.policy_version ?? 1,
      reasoning_summary: redactPiiText(
        `model=${deciderGate.model} status=${deciderGate.status} probs={danger:${deciderGate.probabilities.danger},protected:${deciderGate.probabilities.protected},category_fits:${deciderGate.probabilities.category_fits}} thresholds={danger>=${deciderGate.thresholds.danger_escalate_at},protected>=${deciderGate.thresholds.protected_escalate_at},category_fits<${deciderGate.thresholds.category_fits_min}} rule_fired=${tripwire.rule_id ?? deciderGate.rule_fired ?? 'NONE'} latency_ms=${deciderGate.latency_ms}`,
        ctxRedaction
      ),
      trace_id: traceId,
      span_json: {
        model: deciderGate.model,
        status: deciderGate.status,
        probabilities: deciderGate.probabilities,
        thresholds: deciderGate.thresholds,
        rule_fired: tripwire.rule_id ?? deciderGate.rule_fired,
        latency_ms: deciderGate.latency_ms,
        tripwire_triggered: tripwire.triggered,
        tripwire_rule_id: tripwire.rule_id,
        used_deterministic_fallback: usedDeterministicFallback,
        location_missing: locationMissing,
        redacted_input_preview: redactPiiText(deciderGate.redacted_input_preview, ctxRedaction),
      },
      result: deciderGate.escalate_to_human || tripwire.triggered ? 'ESCALATED_TO_HUMAN' : 'PASS',
    });

    const intakeModel = input.intake_model_used || (usedDeterministicFallback ? 'deterministic-local-fallback' : 'unspecified-intake');
    const deciderModel = deciderGate.status === 'OK' ? deciderGate.model : `decider:${deciderGate.status}`;
    store.appendAuditLog({
      grievance_id: grievance.id,
      actor: 'AI_SYSTEM',
      agent_name: 'LangGraphPipeline',
      model: `${intakeModel} + ${deciderModel} + ${retrievalEngine} + deterministic-control-plane`,
      confidence: grievance.confidence,
      operation: 'process_grievance',
      policy_decision: grievance.policy_decision,
      rule_id: grievance.policy_rule_id,
      policy_version: category?.policy_version ?? 1,
      reasoning_summary: redactPiiText(
        `Processed ${grievance.id} (${grievance.category_id ?? 'UNMATCHED'}) via ${retrievalEngine}. Decision=${grievance.policy_decision} (${grievance.policy_rule_id}). Priority=${grievance.priority_band}.`,
        ctxRedaction
      ),
      trace_id: traceId,
      span_json: { spans, retrieval_engine: retrievalEngine, intake_model: intakeModel, used_deterministic_fallback: usedDeterministicFallback },
      result: grievance.status,
    });

      if (!input.defer_db_persistence) {
        persistence.persistGrievance(grievance);
      }
    };

  if (input.defer_db_persistence) {
    commitStage6();
  } else {
    const batchEmbeddings = new Map<string, number[]>();
    const qDense = store.denseVectors.getVector(`grv:${grievanceId}`);
    if (qDense && qDense.length > 0) {
      batchEmbeddings.set(grievance.id, qDense);
    }
    await persistence.runInTransactionAsync(() => {
      commitStage6();
    }, { embeddings: batchEmbeddings.size > 0 ? batchEmbeddings : undefined });
  }

  persistence.afterCommit(() => {
    store.grievanceVectors.set(grievanceId, queryVec);
    store.upsertGrievance(grievance);

    const runTraceExport = Boolean(
      !sandbox &&
        (grievance.external_traces?.langfuse.configured || grievance.external_traces?.langsmith.configured)
    );
    const runBgCopilot = Boolean(!sandbox && input.defer_copilot_enrichment && copilotInput);

    if (runTraceExport || runBgCopilot) {
      void (async () => {
        const [copilotRes] = await Promise.allSettled([
          runBgCopilot && copilotInput ? generateCopilotDraftWithGemini(copilotInput) : Promise.resolve(null),
          runTraceExport ? store.syncExternalTrace(grievance) : Promise.resolve(undefined),
        ]);

        const aiDraft = copilotRes.status === 'fulfilled' ? copilotRes.value : null;
        if (!aiDraft) return;

        const latest = store.grievances.get(grievance.id);
        if (!latest || latest.case_version !== grievance.case_version || !latest.copilot_draft) return;

        const updated: Grievance = {
          ...latest,
          copilot_draft: {
            ...latest.copilot_draft,
            action_plan: aiDraft.action_plan,
            citizen_reply_en: aiDraft.citizen_reply_en,
            citizen_reply_mr: aiDraft.citizen_reply_mr,
          },
        };
        await persistence.runInTransactionAsync(() => persistence.persistGrievance(updated), {
          expectedCase: { id: grievance.id, version: grievance.case_version },
        });
        if (store.grievances.get(grievance.id)?.case_version === grievance.case_version) {
          store.upsertGrievance(updated);
        }
      })().catch(() => undefined);
    }
  });
  return grievance;
}

export function executeOfficerApproval(params: {
  store: NyayaFlowStore;
  approvalId: string;
  approverId: string;
  approverRole: string;
  submittedPayload?: Record<string, unknown>;
}) {
  const { store, approvalId, approverId, approverRole, submittedPayload } = params;
  const approval = structuredClone(store.approvals.get(approvalId));
  if (!approval) {
    return {
      ok: false,
      httpStatus: 404,
      rule_id: 'RULE_APPROVAL_NOT_FOUND',
      reason: `Approval ${approvalId} not found.`,
    };
  }

  const grievance = structuredClone(store.grievances.get(approval.grievance_id));
  if (!grievance) {
    return {
      ok: false,
      httpStatus: 404,
      rule_id: 'RULE_GRIEVANCE_NOT_FOUND',
      reason: `Grievance ${approval.grievance_id} not found.`,
    };
  }

  const category = grievance.category_id ? store.categories.get(grievance.category_id) : undefined;
  const currentPolicyVersion = category?.policy_version ?? 1;
  const nowIso = store.getEffectiveNowIso();

  const verification = verifyAndConsumeApproval({
    approval,
    currentCaseVersion: grievance.case_version,
    currentPolicyVersion,
    submittedPayload,
    nowIso,
  });

  if (!verification.ok) {
    store.appendAuditLog({
      grievance_id: grievance.id,
      actor: approverId,
      agent_name: 'ApprovalGate',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'approve_action',
      policy_decision: 'DENY',
      rule_id: verification.rule_id,
      policy_version: currentPolicyVersion,
      reasoning_summary: verification.reason,
      trace_id: grievance.trace_id,
      span_json: { approval_id: approvalId },
      result: 'REJECTED',
    });
    return verification;
  }

  const dept = grievance.department_id ? store.departments.get(grievance.department_id) : undefined;
  if (!category || !dept) {
    return { ok: false, httpStatus: 409, rule_id: 'RULE_MISSING_DEPARTMENT', reason: 'Confirm the classification and current department before dispatch.' };
  }
  if (store.autonomyMode === 'READ_ONLY' || grievance.workflow?.missing.length ||
      !currentApproval(grievance, [approval], nowIso, currentPolicyVersion)) {
    return { ok: false, httpStatus: 409, rule_id: 'RULE_APPROVAL_INVALID_STATE', reason: 'Review the current assignment and required answers before dispatch.' };
  }
  persistence.runInTransaction(() => {
    // Consume approval
    approval.status = 'CONSUMED';
    approval.approver_id = approverId;
    approval.approver_role = approverRole;
    approval.consumed_at = nowIso;

    // The order and the single-use approval commit together.
    store.dispatchOutbox({
      idempotencyKey: orderKey(grievance),
      grievanceId: grievance.id,
      grievance,
      channel: 'WORK_ORDER',
      department: dept,
      recipient: dept.department_name,
      payload: approval.action_payload,
    });

    workflow(grievance).approvedAssignment=workflow(grievance).assignment;
    event(grievance,nowIso,approverId,'Assignment approved · work order authorized');
    grievance.status = 'WORK_ORDER_DISPATCHED';
    grievance.case_version += 1;
    stageTelegramUpdate(store, grievance, 'An officer approved the work order.');
    grievance.resolution_actor = approverId;
    grievance.resolution_notes = `Approved by ${approverId} (${approverRole}) via SHA-256 bound token ${approval.approval_id}.`;

    store.appendAuditLog({
      grievance_id: grievance.id,
      actor: approverId,
      agent_name: 'ApprovalGate',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'approve_action',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_APPROVAL_VERIFIED',
      policy_version: currentPolicyVersion,
      reasoning_summary: `Officer ${approverId} cryptographically approved ${approval.proposed_action} for ${grievance.id}.`,
      trace_id: grievance.trace_id,
      span_json: { approval_id: approvalId, payload_hash: approval.payload_hash, case_version: grievance.case_version },
      result: 'CONSUMED',
    });

    syncGrievanceGraph(store, grievance);

    persistence.afterCommit(()=>{
      store.approvals.set(approvalId,approval);store.upsertGrievance(grievance);
      store.markMutated('approval_consumed', { grievance_id: grievance.id, approval_id: approvalId });
    });
    persistence.persistGrievance(grievance);
    persistence.persistApproval(approval);
  });

  return {
    ok: true,
    httpStatus: 200,
    rule_id: 'RULE_APPROVAL_VERIFIED',
    reason: 'Assignment approved and work order recorded. Check the outbox for delivery receipts.',
    grievance,
    approval,
  };
}

export function disputeAndReopenGrievance(
  store: NyayaFlowStore,
  grievanceId: string,
  reason = 'Citizen reported issue remains unresolved'
): Grievance | null {
  const grievance = structuredClone(store.grievances.get(grievanceId));
  if (!grievance) return null;
  if (grievance.status === 'REOPENED_DISPUTE') return grievance;

  persistence.runInTransaction(() => {
    const w=workflow(grievance);
    w.confirmation=false; delete w.waitingSince; delete w.repairedAt; delete w.note; delete w.proof;
    if(w.finding){(w.priorFindings??=[]).push(w.finding);delete w.finding;}
    w.reminders=0;w.attention=false;
    const prevBand = grievance.priority_band;
    const elevatedBand: Grievance['priority_band'] =
      prevBand === 'P4' ? 'P3' : prevBand === 'P3' ? 'P2' : 'P1';

    grievance.status = 'REOPENED_DISPUTE';
    if(store.snapshot&&w.version!==store.snapshot.version)applyPolicy(grievance,store.snapshot,store.getEffectiveNowIso());
    const reopenedAt = store.getEffectiveNowIso();
    escalate(grievance, reopenedAt, 'Citizen dispute · ' + redactPiiText(reason.slice(0, 300)), reopenedAt, 'reopened');
    grievance.ai_auto_closed = false;
    grievance.case_version += 1;
    grievance.priority_band = elevatedBand;
    grievance.priority_score = Number(Math.min(3.0, grievance.priority_score + 0.35).toFixed(3));
    const publish=stageApproval(store,grievance,store.getEffectiveNowIso());
    persistence.afterCommit(()=>{publish?.();store.upsertGrievance(grievance)});
    grievance.priority_breakdown = {
      ...grievance.priority_breakdown,
      band: elevatedBand,
      total_score: grievance.priority_score,
      reasons: [
        ...grievance.priority_breakdown.reasons,
        `Citizen dispute reopened closed case (${prevBand} -> ${elevatedBand}, priority elevated)`,
      ],
    };
    grievance.resolution_notes = `Disputed by citizen: ${redactPiiText(reason)}`;

    // Closed-Loop Learning: refresh dispute learning advisory across all active grievances in same (category_id, taluka)
    const sameCat = store.getGrievancesByCategory(grievance.category_id).map(g=>g.id===grievance.id?grievance:g);
    const sameCatHistory = store.getHistoryPool(grievance.category_id);
    const updatedSignal = computeDisputeLearningSignal({
      categoryId: grievance.category_id,
      taluka: grievance.taluka,
      grievances: sameCat,
      caseHistory: sameCatHistory,
    });
    if (updatedSignal) {
      for (const item of sameCat) {
        if (
          item.category_id === grievance.category_id &&
          item.taluka.trim().toLowerCase() === grievance.taluka.trim().toLowerCase() &&
          item.copilot_draft
        ) {
          const draft={...item.copilot_draft,dispute_learning:updatedSignal};
          if(item.id===grievance.id)item.copilot_draft=draft;
          // Sibling advice is derived data; never overwrite another case during a dispute.
          else persistence.afterCommit(()=>{if(store.grievances.get(item.id)===item)item.copilot_draft=draft});
        }
      }
    }

    const dept = grievance.department_id ? store.departments.get(grievance.department_id) : undefined;
    store.dispatchOutbox({
      idempotencyKey: `${grievance.id}-DISPUTE-V${grievance.case_version}`,
      grievanceId: grievance.id,
      grievance,
      channel: 'WORKFLOW_ALERT',
      department: dept,
      recipient: w.owner,
      payload: {
        event: 'CITIZEN_DISPUTE_REOPENED',
        grievance_id: grievance.id,
        case_version: grievance.case_version,
        priority_band: grievance.priority_band,
        reason: grievance.sensitive||grievance.identity_hiding||grievance.is_danger_case?'Citizen dispute':redactPiiText(reason),
        closed_loop_dispute_rate_pct: updatedSignal?.live_dispute_rate_pct ?? 0,
      },
    });

    store.appendAuditLog({
      grievance_id: grievance.id,
      actor: grievance.citizen_session_id,
      agent_name: 'DisputeHandler',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'dispute_repair',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_CITIZEN_DISPUTE_REOPEN',
      policy_version: w.version,
      reasoning_summary: `Citizen disputed repair on ${grievance.id}; status=REOPENED_DISPUTE, priority elevated (${prevBand} -> ${elevatedBand}), case_version=${grievance.case_version}.`,
      trace_id: grievance.trace_id,
      span_json: {
        case_version: grievance.case_version,
        priority_transition: `${prevBand} -> ${elevatedBand}`,
        live_dispute_rate_pct: updatedSignal?.live_dispute_rate_pct ?? 0,
      },
      result: 'REOPENED_DISPUTE',
    });

    syncGrievanceGraph(store, grievance);

    persistence.afterCommit(()=>store.markMutated('grievance_disputed', { grievance_id: grievance.id }));
    persistence.persistGrievance(grievance);
  });

  return grievance;
}

export function advanceDemoClockAndEvaluateSla(
  store: NyayaFlowStore,
  advanceHours: number
): { offset_hours: number; effective_now: string; alerts: ReturnType<typeof evaluateProactiveSlaRisk>[] } {
  const offset = Math.max(0, advanceHours);
  const nowIso = new Date(Date.now()+offset*3600000).toISOString();

  const fired: NonNullable<ReturnType<typeof evaluateProactiveSlaRisk>>[] = [];
  persistence.runInTransaction(() => {
    persistence.withoutLiveDelivery(() => tick(store,nowIso));
    for (const g of store.grievances.values()) {
      if (g.status === 'RESOLVED' || g.status === 'DRAFT') continue;
      const cat = g.category_id ? store.categories.get(g.category_id) : undefined;
      const durations = store.getHistoricalDurations(g.category_id);
      const alert = evaluateProactiveSlaRisk({
        grievance: g,
        category: cat,
        effectiveNowIso: nowIso,
        historicalDurations: durations,
      });
      if (alert) {
        persistence.persistAlert(alert);
        fired.push(alert);

        // PRD v2 FR-05 / FR-06: Emit idempotent proactive SLA escalation webhook (unless READ_ONLY)
        if (store.autonomyMode !== 'READ_ONLY') {
          const dept = g.department_id ? store.departments.get(g.department_id) ?? null : null;
          store.dispatchOutbox({
            idempotencyKey: `${g.id}-SLA-ESCALATION-${alert.alert_type}`,
            grievanceId: g.id,
            channel: 'MOCK_WEBHOOK',
            department: dept,
            recipient: dept?.mock_webhook_id ?? 'District duty officer',
            payload: {
              event: 'PROACTIVE_SLA_ESCALATION',
              alert_id: alert.alert_id,
              alert_type: alert.alert_type,
              grievance_id: g.id,
              department_id: g.department_id,
              priority_band: g.priority_band,
              predicted_p75_hours: alert.predicted_hours || null,
              sla_hours: alert.sla_hours,
              evidence_summary: redactPiiText(alert.evidence_summary),
            },
          });
        }
      }
    }

    store.appendAuditLog({
      grievance_id: 'SYSTEM',
      actor: 'ADMIN',
      agent_name: 'PredictiveSLAAgent',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'advance_demo_clock',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_DEMO_CLOCK_EVALUATION',
      policy_version: store.snapshot?.version ?? 1,
      reasoning_summary: `Demo clock set to +${offset}h (${nowIso}); evaluated ${store.grievances.size} active cases -> ${fired.length} SLA alerts.`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: { offset_hours: offset, alert_count: fired.length },
      result: `${fired.length}_ALERTS`,
    });
    persistence.afterCommit(()=>{
      store.demoClockOffsetHours=offset;
      store.alerts.clear();for(const alert of fired)store.alerts.set(alert.alert_id,alert);
      store.markMutated('demo_clock', { offset_hours: offset, alerts: fired.length });
    });
  });

  return {
    offset_hours: offset,
    effective_now: nowIso,
    alerts: fired,
  };
}

export function rejectOfficerApproval(params: {
  store: NyayaFlowStore;
  approvalId: string;
  approverId: string;
  approverRole: string;
  reason: string;
}) {
  const { store, approvalId, approverId, approverRole, reason } = params;
  const approval = structuredClone(store.approvals.get(approvalId));
  if (!approval) {
    return {
      ok: false,
      httpStatus: 404,
      rule_id: 'RULE_APPROVAL_NOT_FOUND',
      reason: `Approval ${approvalId} not found.`,
    };
  }
  if (approval.status !== 'PENDING') {
    return {
      ok: false,
      httpStatus: 403,
      rule_id: 'RULE_APPROVAL_INVALID_STATE',
      reason: `Approval ${approvalId} is ${approval.status}, cannot reject.`,
    };
  }

  const grievance = structuredClone(store.grievances.get(approval.grievance_id));
  const nowIso = store.getEffectiveNowIso();
  if (!grievance || store.autonomyMode === 'READ_ONLY') {
    return { ok: false, httpStatus: 409, rule_id: 'RULE_APPROVAL_INVALID_STATE', reason: 'An open writable case is required.' };
  }
  const currentPolicyVersion = store.categories.get(grievance.category_id ?? '')?.policy_version ?? 1;
  const check = verifyAndConsumeApproval({ approval, currentCaseVersion: grievance.case_version, currentPolicyVersion, nowIso });
  if (!check.ok) return check;
  if (!currentApproval(grievance, [approval], nowIso, currentPolicyVersion)) {
    return { ok: false, httpStatus: 409, rule_id: 'RULE_APPROVAL_INVALID_STATE', reason: 'Review the current assignment before taking responsibility.' };
  }
  persistence.runInTransaction(() => {
    approval.status = 'REJECTED';
    approval.approver_id = approverId;
    approval.approver_role = approverRole;
    approval.consumed_at = nowIso;

    grievance.status = 'IN_PROGRESS';
    const w = workflow(grievance);
    w.approvedAssignment = w.assignment;
    event(grievance, nowIso, approverId, 'Officer rejected automated dispatch and assumed manual responsibility');
    grievance.case_version += 1;
    grievance.resolution_actor = approverId;
    grievance.resolution_notes = `Proposed AI dispatch rejected by ${approverId}: ${redactPiiText(reason)}`;

    store.appendAuditLog({
      grievance_id: approval.grievance_id,
      actor: approverId,
      agent_name: 'ApprovalGate',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'reject_proposed_action',
      policy_decision: 'DENY',
      rule_id: 'RULE_OFFICER_REJECTED_PROPOSAL',
      policy_version: approval.policy_version,
      reasoning_summary: `Officer rejected ${approval.approval_id} and took responsibility for field work.`,
      trace_id: grievance.trace_id,
      span_json: { approval_id: approvalId, case_version: grievance.case_version },
      result: 'REJECTED_BY_OFFICER',
    });

    if (grievance) syncGrievanceGraph(store, grievance);

    persistence.afterCommit(()=>{
      store.approvals.set(approvalId,approval);store.upsertGrievance(grievance);
      store.markMutated('approval_rejected', { approval_id: approvalId, grievance_id: grievance.id });
    });
    persistence.persistGrievance(grievance);
    persistence.persistApproval(approval);
  });

  return {
    ok: true,
    httpStatus: 200,
    rule_id: 'RULE_OFFICER_REJECTED_PROPOSAL',
    reason: `Approval ${approvalId} rejected by officer; case routed to manual officer workflow.`,
    approval,
    grievance,
  };
}

export function officerUpdateGrievance(params: {
  store: NyayaFlowStore;
  grievanceId: string;
  version: number;
  officerId: string;
  departmentId?: string;
  status?: Grievance['status'];
  note?: string;
}) {
  const { store, grievanceId, officerId, departmentId, status, note } = params;
  const original = store.grievances.get(grievanceId);
  if (!original?.category_id || original.case_version !== params.version ||
      original.status === 'RESOLVED' || store.autonomyMode === 'READ_ONLY') return null;
  const dept = departmentId ? store.departments.get(departmentId) : undefined;
  if (departmentId ? !dept || status : status !== 'IN_PROGRESS') return null;
  if (status && (needsApproval(original) || original.workflow?.missing.length || original.workflow?.confirmation)) return null;
  if (dept?.department_id === original.department_id || status === original.status) return original;
  const g = structuredClone(original);

  persistence.runInTransaction(() => {
    const nowIso = store.getEffectiveNowIso();
    const w = workflow(g);
    if (dept) {
      w.assignment++;
      if (w.confirmation) g.resolution_notes = null;
      w.confirmation = false;
      delete w.note;
      delete w.proof;
      w.manualDepartment = dept.department_id;
      if (!w.missing.length) {
        delete w.waitingSince;
        w.reminders = 0;
        w.attention = w.level === 'Human intervention';
      }
      w.owner = `${dept.department_id} · ${w.level === 'Duty' ? 'Duty officer' : w.level}`;
      event(g, nowIso, officerId, `Reassignment ${g.department_id} → ${departmentId}`);
      g.department_id = dept.department_id;
      g.department_name = dept.department_name;
      stageReassignment(store, original, g);
    } else if (status) {
      g.status = status;
      event(g,nowIso,officerId,'Field work started');
    }
    g.case_version += 1;
    stageTelegramUpdate(store, g, dept ? `Assigned to ${g.department_name}` : 'Field work started');
    const publish=stageApproval(store,g,nowIso);
    if (note) {
      g.resolution_notes = redactPiiText(note);
    }

    store.appendAuditLog({
      grievance_id: g.id,
      actor: officerId,
      agent_name: 'OfficerWorkflow',
      model: 'human-officer-override',
      confidence: 1.0,
      operation: status ? 'officer_update_status' : 'officer_reassign_department',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_HUMAN_AUTHORIZED',
      policy_version: w.version,
      reasoning_summary: `Officer ${officerId} updated ${g.id} (dept=${g.department_id}, status=${g.status}, v=${g.case_version}).`,
      trace_id: g.trace_id,
      span_json: { department_id: g.department_id, status: g.status, case_version: g.case_version },
      result: g.status,
    });

    syncGrievanceGraph(store, g);

    persistence.afterCommit(()=>{publish?.();store.upsertGrievance(g);store.markMutated('grievance_updated', { grievance_id: g.id, status: g.status });});
    persistence.persistGrievance(g);
  });

  return g;
}

export function syncGrievanceGraph(
  store: NyayaFlowStore,
  grievance: Grievance | null | undefined,
  explicitOutbox?: import('../../../Other_Files/shared/types.ts').OutboxMessage[]
): void {
  if (!grievance || !grievance.spans?.length) return;
  const relatedOutbox = explicitOutbox ?? store.outboxByGrievance.get(grievance.id) ?? [];
  grievance.expected_pipeline = buildExpectedPipelineStages(grievance, relatedOutbox);
}
