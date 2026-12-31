import crypto from 'node:crypto';
import type {
  ApprovalRequest,
  AssistantConversation,
  AuditLog,
  AutonomyMode,
  CaseHistory,
  CategoryMaster,
  CitizenFeedback,
  DepartmentBottleneck,
  DepartmentDirectory,
  EvidencePhotoRecord,
  ForumPost,
  Grievance,
  Incident,
  OutboxMessage,
  SlaAlert,
  TalukaHotspot,
  WebhookBridgeConfig,
} from '../../../Other_Files/shared/types.ts';
import { loadSeedDatasetsFromDisk, parseCategoryMasterCsv } from './csvParser.ts';
import { hydrateRowsIntoState, persistence, type PersistedRow } from './persistence.ts';
import { pgRepository } from './pgRepository.ts';
import { broadcastClusterSync, onClusterSync, type ClusterSyncKind } from '../cache/clusterIpc.ts';
import { userService } from '../security/userService.ts';
import { type SparseVector, TfidfIndex } from '../agents/vectorSearch.ts';
import { DenseVectorManager } from '../agents/denseVectorIndex.ts';
import { embedTextsWithGemini } from '../agents/geminiClient.ts';
import {
  computeDepartmentBottlenecksAndHotspots,
  computeHistoricalP75Hours,
  isResolutionSample,
} from '../agents/incidentAndSla.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { localOnlyCase } from '../workflow/privacy.ts';
import { receiptStatus } from '../controlPlane/notificationChannels.ts';
import { planDelivery, queueDelivery } from '../controlPlane/outboxDelivery.ts';
import { buildExpectedPipelineStages, exportTraceToExternalPlatforms, initialTraceLinks } from '../observability/traceExporter.ts';
import { publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl.ts';
import {
  buildAndValidatePolicySnapshot,
  type PolicyBundleInput,
  type PolicySnapshot,
} from '../policy/snapshot.ts';

export interface StoreRealtimeEvent {
  type: string;
  version: number;
  timestamp: string;
  data: Record<string, unknown>;
}

const MAX_HOT_AUDIT_LOGS = 1000;
const MAX_HOT_OUTBOX = 1000;
const MAX_HOT_FEEDBACKS = 5000;
const MAX_HOT_CONVS = 1000;
const submittedAtMsCache = new WeakMap<Grievance, number>();

function createSyncedMap<K, V>(hooks: {
  onSet?: (key: K, value: V) => void;
  onDelete?: (key: K) => void;
  onClear?: () => void;
}): Map<K, V> {
  const map = new Map<K, V>();
  const baseSet = Map.prototype.set;
  const baseDelete = Map.prototype.delete;
  const baseClear = Map.prototype.clear;

  Object.defineProperty(map, 'set', {
    value(this: Map<K, V>, key: K, value: V): Map<K, V> {
      baseSet.call(this, key, value);
      hooks.onSet?.(key, value);
      return this;
    },
    enumerable: false,
    configurable: true,
    writable: true,
  });

  if (hooks.onDelete) {
    Object.defineProperty(map, 'delete', {
      value(this: Map<K, V>, key: K): boolean {
        const existed = baseDelete.call(this, key);
        if (existed) hooks.onDelete?.(key);
        return existed;
      },
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }

  if (hooks.onClear) {
    Object.defineProperty(map, 'clear', {
      value(this: Map<K, V>): void {
        if (this.size > 0) {
          baseClear.call(this);
          hooks.onClear?.();
        }
      },
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }

  return map;
}

function getSubmittedAtMs(g: Grievance): number {
  let ms = submittedAtMsCache.get(g);
  if (ms === undefined) {
    ms = Date.parse(g.submitted_at) || 0;
    submittedAtMsCache.set(g, ms);
  }
  return ms;
}

export class NyayaFlowStore {
  public categories: Map<string, CategoryMaster> = new Map();
  public departments: Map<string, DepartmentDirectory> = new Map();
  public caseHistory: CaseHistory[] = [];
  public historyByCategory: Map<string, CaseHistory[]> = new Map();
  public historyDurationsByCategory: Map<string, number[]> = new Map();
  public sortedHistoryDurationsByCategory: Map<string, number[]> = new Map();
  public allHistoryDurations: number[] = [];
  public historicalP75ByCategory: Map<string, number> = new Map();
  public historyVectors: Map<string, SparseVector> = new Map();
  public grievanceVectors: Map<string, SparseVector> = new Map();
  public tfidf = new TfidfIndex();
  public denseVectors = new DenseVectorManager(embedTextsWithGemini, (key, vec) => {
    persistence.persistEmbedding(key, vec);
  });

  public grievances: Map<string, Grievance> = new Map();
  public grievancesByCategory: Map<string, Grievance[]> = new Map();
  public grievanceByTraceId: Map<string, Grievance> = new Map();
  public submissionIds=new Map<string,string>();
  private suppressIpcDepth = 0;
  public incidents: Map<string, Incident> = createSyncedMap<string, Incident>({
    onSet: (_id, inc) => {
      if (this.suppressIpcDepth === 0 && !persistence.isSandbox) {
        this.emitClusterSync('incident', inc);
      }
    },
  });
  public approvals: Map<string, ApprovalRequest> = createSyncedMap<string, ApprovalRequest>({
    onSet: (_id, apr) => {
      if (this.suppressIpcDepth === 0 && !persistence.isSandbox) {
        this.emitClusterSync('approval', apr);
      }
    },
  });
  public auditLogs: AuditLog[] = [];
  public auditLogsByGrievance: Map<string, AuditLog[]> = new Map();
  public auditLogsByTraceId: Map<string, AuditLog[]> = new Map();
  public outbox: OutboxMessage[] = [];
  public outboxKeys: Set<string> = new Set();
  public outboxByKey: Map<string, OutboxMessage> = new Map();
  public outboxByGrievance: Map<string, OutboxMessage[]> = new Map();
  public alerts: Map<string, SlaAlert> = createSyncedMap<string, SlaAlert>({
    onSet: (_id, al) => {
      if (this.suppressIpcDepth === 0 && !persistence.isSandbox) {
        this.emitClusterSync('alert', al);
      }
    },
    onDelete: (id) => {
      if (this.suppressIpcDepth === 0 && !persistence.isSandbox) {
        this.emitClusterSync('alert', { alert_id: id, __deleted: true });
      }
    },
    onClear: () => {
      if (this.suppressIpcDepth === 0 && !persistence.isSandbox) {
        this.emitClusterSync('alert', { __clear: true });
      }
    },
  });
  public evidencePhotos: Map<string, EvidencePhotoRecord> = new Map();
  public feedbacks: Map<string, CitizenFeedback> = new Map();
  public assistantConversations: Map<string, AssistantConversation> = new Map();
  public submissionIdIndex: Map<string, string> = new Map();
  public activePolicySnapshot: PolicySnapshot | null = null;
  public activePolicyVersion = 1;
  public demoClockOffsetHours = 0;
  public snapshot?: import('../../../Other_Files/shared/workflow').Snapshot;
  public installSnapshot(value:import('../../../Other_Files/shared/workflow').Snapshot, publish=false){
    if(this.snapshot && value.version<=this.snapshot.version) return;
    this.snapshot=value;
    this.categories=new Map(value.categories.map(c=>[c.category_id,c]));
    this.departments=new Map(value.departments.map(d=>[d.department_id,d]));
    this.rebuildHistoryIndexes();
    this.markMutated('categories_reloaded',{version:value.version});
    if(publish) broadcastClusterSync('snapshot',value);
  }
  public autonomyMode: AutonomyMode = 'GUARDED';
  public webhookBridge: WebhookBridgeConfig = {
    enabled: false,
    target_url: null,
    label: 'Workflow webhook',
    last_delivery_status: null,
    last_delivery_at: null,
    last_latency_ms: null,
    last_error: null,
  };

  public forumPosts = new Map<string, ForumPost>();

  public ensureDefaultForumPosts(): void {
    if (this.forumPosts.size > 0) return;
    const enabled = process.env.NYAYAFLOW_SEED_DEMO;
    const localDev = process.env.NODE_ENV !== 'production' && !persistence.isSharedDbEnabled &&
      !process.env.K_SERVICE && !process.env.RAILWAY_ENVIRONMENT && !process.env.RENDER;
    if (enabled !== 'true' && (enabled || !localDev)) return;
    const seed: ForumPost[] = [
      {
        id: 'FRM-SEED-001',
        title: 'Save Water: Report Pipeline Leaks Early in Vazirabad & CIDCO',
        body: 'Several morning supply lines near Vazirabad lose clean drinking water for hours before anyone logs a report. If you spot a leaking valve or broken standpost, click a quick photo or speak it on NyayaFlow so Water Supply crews can patch it before evening supply.',
        category: 'AWARENESS',
        taluka: 'Nanded',
        author_user_id: 'CIT-SEED-01',
        author_name: 'Asha Deshmukh',
        author_role: 'CITIZEN',
        upvotes: 14,
        upvoted_by: ['CIT-SEED-01'],
        comments: [
          {
            id: 'CMT-SEED-001',
            post_id: 'FRM-SEED-001',
            author_user_id: 'CIT-SEED-02',
            author_name: 'Ramesh Kulkarni',
            author_role: 'CITIZEN',
            body: 'Agreed — reporting with the exact landmark near Shivaji Chowk helped our ward get a repair within 24 hours.',
            created_at: '2026-12-29T09:15:00.000Z',
          },
        ],
        created_at: '2026-12-29T08:00:00.000Z',
        updated_at: '2026-12-29T09:15:00.000Z',
      },
      {
        id: 'FRM-SEED-002',
        title: 'Pre-Monsoon Storm Drain Clearing — Ward Volunteer Checklist',
        body: 'Before heavy rains start, let us list blocked culverts and open nallahs across Mudkhed and Ardhapur so municipal sanitation teams can prioritize high-waterlogging junctions first.',
        category: 'CIVIC_IDEA',
        taluka: 'Mudkhed',
        author_user_id: 'CIT-SEED-03',
        author_name: 'Prakash Jadhav',
        author_role: 'CITIZEN',
        upvotes: 9,
        upvoted_by: ['CIT-SEED-03'],
        comments: [],
        created_at: '2026-12-29T14:30:00.000Z',
        updated_at: '2026-12-29T14:30:00.000Z',
      },
      {
        id: 'FRM-SEED-003',
        title: 'Dark Streetlight Stretches Near School Zones — Citizen Thoughts',
        body: 'Evening tuition students walk along unlit stretches near Taroda Naka and Bus Stand Road. Would love to see automated LED pole audits every month and public visibility on how long repairs actually take.',
        category: 'THOUGHTS',
        taluka: 'Ardhapur',
        author_user_id: 'CIT-SEED-04',
        author_name: 'Sneha Patil',
        author_role: 'CITIZEN',
        upvotes: 11,
        upvoted_by: ['CIT-SEED-04'],
        comments: [],
        created_at: '2026-12-30T06:45:00.000Z',
        updated_at: '2026-12-30T06:45:00.000Z',
      },
    ];
    for (const p of seed) {
      this.forumPosts.set(p.id, p);
    }
  }

  public mutationsVersion = 0;
  public grievancesVersion = 0;
  public logsVersion = 0;
  public feedbacksVersion = 0;
  private sortedNewestCache: { version: number; items: Grievance[] } | null = null;
  private sortedPriorityCache: { version: number; items: Grievance[] } | null = null;
  private categoriesListCache: CategoryMaster[] | null = null;
  private bottlenecksCache: {
    version: number;
    data: { bottlenecks: DepartmentBottleneck[]; hotspots: TalukaHotspot[] };
  } | null = null;
  private traceSummariesCache: {
    version: number;
    items: Grievance[];
  } | null = null;
  private eventListeners: Set<(event: StoreRealtimeEvent) => void> = new Set();

  private grievanceSeq = 1000;
  private incidentSeq = 100;
  private lastDeltaSyncMs = 0;
  private lastDeltaCursorIso = new Date(0).toISOString();
  private pgCursor?: string;
  private inflightSyncPromise: Promise<number> | null = null;
  private readonly nodeShardPrefix: string;

  constructor(rootDir = process.cwd()) {
    this.nodeShardPrefix = NyayaFlowStore.computeNodeShardPrefix();
    this.seedFromDisk(rootDir);
  }

  /**
   * Produces a numeric shard prefix when running multiple cluster workers, multiple Railway/cloud
   * replicas, or multiple services, guaranteeing zero primary-key collisions on concurrent writes
   * while keeping IDs purely numeric after the prefix (preserving Telegram /track GRV-YYYY-NNNN regex compatibility).
   */
  public static computeNodeShardPrefix(env: NodeJS.ProcessEnv = process.env): string {
    const explicitShard = env.NYAYAFLOW_SERVICE_SHARD?.trim();
    const workerIdRaw = env.NYAYAFLOW_WORKER_ID?.trim();
    const replicaId =
      env.RAILWAY_REPLICA_ID?.trim() ||
      env.K_REVISION?.trim() ||
      env.RENDER_INSTANCE_ID?.trim() ||
      '';
    const isCloudReplica = Boolean(
      replicaId ||
        env.RAILWAY_ENVIRONMENT?.trim() ||
        env.K_SERVICE?.trim() ||
        env.RENDER?.trim()
    );
    const isMulti =
      Boolean(explicitShard) ||
      Boolean(workerIdRaw) ||
      Number(env.NYAYAFLOW_ACTIVE_WORKERS || 1) > 1 ||
      env.NYAYAFLOW_MULTI_SERVICE === 'true' ||
      isCloudReplica;

    if (!isMulti) return '';

    let svcNum: string;
    if (explicitShard) {
      svcNum = String(Math.abs(parseInt(explicitShard, 10) || 10) % 90 + 10);
    } else if (replicaId) {
      const digest = crypto.createHash('sha256').update(replicaId).digest();
      svcNum = String(10 + (digest.readUInt16BE(0) % 90));
    } else {
      svcNum = String(crypto.randomInt(10, 99));
    }

    const wrkNum = workerIdRaw
      ? String(Math.max(1, parseInt(workerIdRaw, 10) || 1)).padStart(2, '0').slice(-2)
      : isCloudReplica
      ? String(crypto.randomInt(10, 99))
      : String(process.pid % 100).padStart(2, '0');
    return `${svcNum}${wrkNum}`;
  }

  private emitClusterSync(kind: ClusterSyncKind, payload: unknown): void {
    broadcastClusterSync(kind, payload);
  }

  public runWithoutIpc<T>(fn: () => T): T {
    this.suppressIpcDepth += 1;
    try {
      return fn();
    } finally {
      this.suppressIpcDepth -= 1;
    }
  }

  public markMutated(type = 'state_changed', data: Record<string, unknown> = {}): void {
    this.mutationsVersion += 1;
    if (type === 'demo_clock' && this.suppressIpcDepth === 0 && !persistence.isSandbox) {
      this.emitClusterSync('demo_clock', this.demoClockOffsetHours);
    }
    if (
      type === 'categories_reloaded' ||
      type === 'category_mutated' ||
      type === 'categories_reset' ||
      type === 'policy_hot_reload' ||
      type === 'hydrated'
    ) {
      this.categoriesListCache = null;
    }
    if (
      type === 'grievance' ||
      type === 'grievances' ||
      type === 'grievance_updated' ||
      type === 'grievance_disputed' ||
      type === 'approval_consumed' ||
      type === 'approval_rejected' ||
      type === 'demo_clock' ||
      type === 'policy_hot_reload' ||
      type === 'categories_reloaded' ||
      type === 'category_mutated' ||
      type === 'categories_reset' ||
      type === 'incidents' ||
      type === 'hydrated'
    ) {
      this.grievancesVersion += 1;
    }
    if (this.eventListeners.size > 0) {
      const event: StoreRealtimeEvent = {
        type,
        version: this.mutationsVersion,
        timestamp: new Date().toISOString(),
        data,
      };
      for (const listener of this.eventListeners) {
        try {
          listener(event);
        } catch {
          // Ignore broken SSE listener cleanup handled on close
        }
      }
    }
  }

  public subscribeEvents(listener: (event: StoreRealtimeEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public seedFromDisk(rootDir = process.cwd()): void {
    const { categories, departments, history } = loadSeedDatasetsFromDisk(rootDir);
    this.categories.clear();
    for (const c of categories) this.categories.set(c.category_id, c);
    this.categoriesListCache = null;

    this.departments.clear();
    for (const d of departments) this.departments.set(d.department_id, d);

    this.caseHistory = history;
    this.rebuildHistoryIndexes();
    this.rebuildVectorIndex();
  }

  public getCategoriesList(): CategoryMaster[] {
    if (!this.categoriesListCache) {
      this.categoriesListCache = Array.from(this.categories.values());
    }
    return this.categoriesListCache;
  }

  private rebuildHistoryIndexes(): void {
    this.historyByCategory.clear();
    this.historyDurationsByCategory.clear();
    this.sortedHistoryDurationsByCategory.clear();
    this.allHistoryDurations = [];
    this.historicalP75ByCategory.clear();
    for (const h of this.caseHistory) {
      let bucket = this.historyByCategory.get(h.category_id);
      if (!bucket) {
        bucket = [];
        this.historyByCategory.set(h.category_id, bucket);
      }
      bucket.push(h);
      if (isResolutionSample(h.resolution_hours)) {
        this.allHistoryDurations.push(h.resolution_hours);
        let durBucket = this.historyDurationsByCategory.get(h.category_id);
        if (!durBucket) {
          durBucket = [];
          this.historyDurationsByCategory.set(h.category_id, durBucket);
        }
        durBucket.push(h.resolution_hours);
      }
    }
    for (const [catId, durBucket] of this.historyDurationsByCategory.entries()) {
      this.sortedHistoryDurationsByCategory.set(
        catId,
        durBucket.slice().sort((a, b) => a - b)
      );
    }
    for (const cat of this.categories.values()) {
      const pool = this.historyByCategory.get(cat.category_id) ?? [];
      this.historicalP75ByCategory.set(
        cat.category_id,
        computeHistoricalP75Hours(pool, cat.category_id)
      );
    }
  }

  public getHistoricalP75Hours(categoryId: string | null, _slaDays?: number): number {
    if (!categoryId) return 0;
    const cached = this.historicalP75ByCategory.get(categoryId);
    if (cached !== undefined) return cached;
    const computed = computeHistoricalP75Hours(this.getHistoryPool(categoryId), categoryId);
    this.historicalP75ByCategory.set(categoryId, computed);
    return computed;
  }

  public getHistoricalDurations(categoryId?: string | null): number[] {
    if (!categoryId) return [];
    return this.historyDurationsByCategory.get(categoryId) ?? [];
  }

  public getSortedHistoricalDurations(categoryId?: string | null): number[] {
    if (!categoryId) return [];
    return this.sortedHistoryDurationsByCategory.get(categoryId) ?? [];
  }

  public getHistoryPool(categoryId?: string | null): CaseHistory[] {
    if (!categoryId) return this.caseHistory;
    return this.historyByCategory.get(categoryId) ?? [];
  }

  public intakeDepartment(category: CategoryMaster | null) {
    if (category) return this.departments.get(category.responsible_department_id);
    // Unclassified reports can be queued with the directory's coordination
    // desk, but still require a classification and approval before dispatch.
    return [...this.departments.values()].find(d => /cross-department routing/i.test(d.service_scope));
  }

  public upsertGrievance(
    grievance: Grievance,
    options?: { fromIpc?: boolean; fromDeltaSync?: boolean }
  ): void {
    const existing = this.grievances.get(grievance.id);
    if (existing && (existing.case_version ?? 1) > (grievance.case_version ?? 1)) {
      return;
    }
    this.grievances.set(grievance.id, grievance);
    if(grievance.submission_key)this.submissionIds.set(grievance.submission_key,grievance.id);
    this.grievanceByTraceId.set(grievance.trace_id, grievance);
    if (grievance.submission_id) {
      this.submissionIdIndex.set(grievance.submission_id, grievance.id);
    }
    if (!existing) {
      const catKey = grievance.category_id ?? '__UNMATCHED__';
      let bucket = this.grievancesByCategory.get(catKey);
      if (!bucket) {
        bucket = [];
        this.grievancesByCategory.set(catKey, bucket);
      }
      bucket.push(grievance);
    } else if (existing.category_id !== grievance.category_id) {
      const oldBucket = this.grievancesByCategory.get(existing.category_id ?? '__UNMATCHED__');
      if (oldBucket) {
        const idx = oldBucket.findIndex((item) => item.id === grievance.id);
        if (idx >= 0) oldBucket.splice(idx, 1);
      }
      const nextKey = grievance.category_id ?? '__UNMATCHED__';
      let nextBucket = this.grievancesByCategory.get(nextKey);
      if (!nextBucket) {
        nextBucket = [];
        this.grievancesByCategory.set(nextKey, nextBucket);
      }
      nextBucket.push(grievance);
    } else if(existing!==grievance){
      const bucket=this.grievancesByCategory.get(grievance.category_id??'__UNMATCHED__');
      const index=bucket?.findIndex(g=>g.id===grievance.id)??-1;
      if(bucket&&index>=0)bucket[index]=grievance;
    }
    this.markMutated('grievance', { grievance_id: grievance.id, status: grievance.status });
    if (!options?.fromIpc && !options?.fromDeltaSync && !persistence.isSandbox) {
      broadcastClusterSync('grievance', grievance);
    }
  }

  // Intake, manual sync and notifications can race. Share one export per case and
  // attach its links to the latest version without undoing an officer's changes.
  private traceExports = new Map<string, Promise<Grievance | undefined>>();

  public async syncExternalTrace(g: Grievance, timeoutMs?: number): Promise<Grievance | undefined> {
    if (persistence.isSandbox || !g.spans?.length || localOnlyCase(g)) return;
    let pending = this.traceExports.get(g.trace_id);
    if (!pending) {
      const stages = buildExpectedPipelineStages(g, this.outboxByGrievance.get(g.id));
      pending = exportTraceToExternalPlatforms(g, stages).then(async links => {
        const current = this.grievances.get(g.id);
        if (!current || current.trace_id !== g.trace_id || localOnlyCase(current)) return;
        const updated = { ...current, external_traces: links };
        await persistence.runInTransactionAsync(() => persistence.persistGrievance(updated), {
          expectedCase: { id: current.id, version: current.case_version },
        });
        if (this.grievances.get(g.id) !== current) return;
        this.upsertGrievance(updated);
        return updated;
      }).finally(() => this.traceExports.delete(g.trace_id));
      this.traceExports.set(g.trace_id, pending);
    }
    if (!timeoutMs) return pending;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([pending, new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  public async notificationShare(g: Grievance): Promise<string | null> {
    const current = this.grievances.get(g.id);
    if (!current || current.trace_id !== g.trace_id || persistence.isSandbox || !current.spans?.length || localOnlyCase(current)) return null;
    const url = publicLangsmithUrl(current.external_traces?.langsmith.trace_url);
    if (url || !initialTraceLinks(current).langsmith.configured) return url;
    const synced = await this.syncExternalTrace(current, 12500);
    return publicLangsmithUrl(synced?.external_traces?.langsmith.trace_url);
  }

  public getGrievancesByCategory(categoryId: string | null): Grievance[] {
    return this.grievancesByCategory.get(categoryId ?? '__UNMATCHED__') ?? [];
  }

  public getGrievancesNewestFirst(): Grievance[] {
    if (!this.sortedNewestCache || this.sortedNewestCache.version !== this.grievancesVersion) {
      const items = Array.from(this.grievances.values()).sort(
        (a, b) => getSubmittedAtMs(b) - getSubmittedAtMs(a) || b.id.localeCompare(a.id)
      );
      this.sortedNewestCache = { version: this.grievancesVersion, items };
    }
    return this.sortedNewestCache.items;
  }

  public getGrievancesByPriority(): Grievance[] {
    if (!this.sortedPriorityCache || this.sortedPriorityCache.version !== this.grievancesVersion) {
      const items = Array.from(this.grievances.values()).sort(
        (a, b) => b.priority_score - a.priority_score || getSubmittedAtMs(b) - getSubmittedAtMs(a) || b.id.localeCompare(a.id)
      );
      this.sortedPriorityCache = { version: this.grievancesVersion, items };
    }
    return this.sortedPriorityCache.items;
  }

  public getBottlenecksAndHotspots(): {
    bottlenecks: DepartmentBottleneck[];
    hotspots: TalukaHotspot[];
  } {
    if (!this.bottlenecksCache || this.bottlenecksCache.version !== this.grievancesVersion) {
      const data = computeDepartmentBottlenecksAndHotspots({
        history: this.caseHistory,
        grievances: Array.from(this.grievances.values()),
        departments: Array.from(this.departments.values()),
        categories: Array.from(this.categories.values()),
      });
      this.bottlenecksCache = { version: this.grievancesVersion, data };
    }
    return this.bottlenecksCache.data;
  }

  public rebuildVectorIndex(): void {
    const docs = [
      ...this.caseHistory.map((h) => `${h.complaint_text} ${h.category} ${h.subcategory}`),
      ...Array.from(this.grievances.values()).map((g) => g.normalized_english_query),
    ];
    this.tfidf.fit(docs);
    this.historyVectors.clear();
    for (const h of this.caseHistory) {
      this.historyVectors.set(
        h.grievance_id,
        this.tfidf.vectorize(`${h.complaint_text} ${h.category} ${h.subcategory}`)
      );
    }
    this.grievanceVectors.clear();
    for (const g of this.grievances.values()) {
      this.grievanceVectors.set(g.id, this.tfidf.vectorize(g.normalized_english_query));
    }
  }

  public async hydrateFromPersistence(): Promise<number> {
    // Capture before loading: any concurrent commit is eligible for the next refresh.
    if (persistence.postgresPoolEnabled) this.pgCursor = await pgRepository.captureSnapshot();
    const hydrated = await persistence.loadAll();
    const parseSeq = (id: string, fallback: number): number => {
      const m = id.match(/(\d+)$/);
      if (!m) return fallback;
      const digits = m[1];
      if (this.nodeShardPrefix) {
        if (digits.startsWith(this.nodeShardPrefix) && digits.length > this.nodeShardPrefix.length) {
          const ownSeq = parseInt(digits.slice(this.nodeShardPrefix.length), 10);
          return Number.isFinite(ownSeq) ? Math.max(fallback, ownSeq) : fallback;
        }
        // Advance from legacy unsharded IDs (<= 6 digits), ignore other worker shards
        if (digits.length <= 6) {
          return Math.max(fallback, parseInt(digits, 10));
        }
        return fallback;
      }
      return Math.max(fallback, parseInt(digits, 10));
    };

    if (hydrated.categories.length > 0) {
      this.categories.clear();
      for (const c of hydrated.categories) {
        this.categories.set(c.category_id, c);
      }
      this.rebuildHistoryIndexes();
    }
    if (hydrated.snapshot) this.installSnapshot(hydrated.snapshot);
    if (hydrated.autonomyMode) {
      this.autonomyMode = hydrated.autonomyMode;
    }
    if (hydrated.webhookBridge) {
      this.webhookBridge = hydrated.webhookBridge;
    }

    if (!this.snapshot && hydrated.policyBundle) {
      const restored = buildAndValidatePolicySnapshot({
        bundle: hydrated.policyBundle,
        version: hydrated.policyBundle.version,
        activatedAt: hydrated.policyBundle.activated_at,
        fallbackDepartments: this.departments,
      });
      if (restored.ok) {
        this.applySnapshotInMemory(restored.snapshot);
      }
    }

    this.grievances.clear();
    this.submissionIds.clear();
    this.grievancesByCategory.clear();
    this.grievanceByTraceId.clear();
    this.submissionIdIndex.clear();
    this.runWithoutIpc(() => {
      for (const g of hydrated.grievances) {
        this.upsertGrievance(g, { fromIpc: true });
        this.grievanceSeq = parseSeq(g.id, this.grievanceSeq);
      }
      for (const inc of hydrated.incidents) {
        this.incidents.set(inc.incident_id, inc);
        this.incidentSeq = parseSeq(inc.incident_id, this.incidentSeq);
      }
      for (const apr of hydrated.approvals) {
        this.approvals.set(apr.approval_id, apr);
      }
      if (hydrated.auditLogs.length > 0) {
        this.auditLogs = hydrated.auditLogs
          .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
          .slice(0, MAX_HOT_AUDIT_LOGS);
        this.rebuildAuditLogIndexes();
      }
      if (hydrated.outbox.length > 0) {
        this.outbox = hydrated.outbox
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .slice(0, MAX_HOT_OUTBOX);
        this.outboxKeys.clear();
        this.outboxByKey.clear();
        this.outboxByGrievance.clear();
        for (const m of this.outbox) {
          this.outboxKeys.add(m.idempotency_key);
          this.outboxByKey.set(m.idempotency_key, m);
          let list = this.outboxByGrievance.get(m.grievance_id);
          if (!list) {
            list = [];
            this.outboxByGrievance.set(m.grievance_id, list);
          }
          list.push(m);
        }
      }
      for (const al of hydrated.alerts) {
        this.alerts.set(al.alert_id, al);
      }
    });
    for (const emb of hydrated.embeddings) {
      this.denseVectors.setVector(emb.key, emb.vector, true);
    }
    for (const photo of hydrated.evidencePhotos) {
      this.cacheEvidencePhoto(photo);
    }
    if (hydrated.users.length > 0) {
      userService.hydrateUsers(hydrated.users);
    }
    this.feedbacks.clear();
    const initialFeedbacks =
      persistence.mode !== 'memory' && hydrated.feedbacks.length > MAX_HOT_FEEDBACKS
        ? hydrated.feedbacks
            .slice()
            .sort((a, b) => a.created_at.localeCompare(b.created_at))
            .slice(-MAX_HOT_FEEDBACKS)
        : hydrated.feedbacks;
    for (const fb of initialFeedbacks) {
      this.feedbacks.set(fb.feedback_id, fb);
    }
    this.feedbacksVersion += 1;

    this.assistantConversations.clear();
    const initialConvs =
      persistence.mode !== 'memory' && hydrated.assistantConversations.length > MAX_HOT_CONVS
        ? hydrated.assistantConversations
            .slice()
            .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
            .slice(-MAX_HOT_CONVS)
        : hydrated.assistantConversations;
    for (const conv of initialConvs) {
      this.assistantConversations.set(conv.conversation_id, conv);
    }
    this.forumPosts.clear();
    for (const post of hydrated.forumPosts) {
      this.forumPosts.set(post.id, post);
    }
    this.ensureDefaultForumPosts();

    if (hydrated.grievances.length > 0) {
      this.rebuildVectorIndex();
    }
    this.lastDeltaSyncMs = Date.now();
    if (hydrated.latestUpdatedAt) {
      this.lastDeltaCursorIso = hydrated.latestUpdatedAt;
    }
    this.markMutated('hydrated', { grievances: hydrated.grievances.length });
    return hydrated.grievances.length;
  }

  /**
   * Merges delta rows fetched from a sibling Railway replica or worker cleanly,
   * preserving monotonic case_version and terminal approval state invariants.
   */
  public mergePersistedRows(rawRows: PersistedRow[]): number {
    if (rawRows.length === 0) return 0;
    const hydrated = hydrateRowsIntoState(rawRows);
    let applied = 0;

    if(hydrated.snapshot) this.installSnapshot(hydrated.snapshot);
    if (!this.snapshot && hydrated.categories.length > 0) {
      for (const c of hydrated.categories) {
        const existing = this.categories.get(c.category_id);
        if (!existing || c.policy_version >= existing.policy_version) {
          this.categories.set(c.category_id, c);
          applied += 1;
        }
      }
      this.rebuildHistoryIndexes();
      this.markMutated('categories_reloaded', { count: this.categories.size });
    }
    if (hydrated.autonomyMode && hydrated.autonomyMode !== this.autonomyMode) {
      this.autonomyMode = hydrated.autonomyMode;
      this.markMutated('autonomy_mode', { mode: hydrated.autonomyMode });
      applied += 1;
    }
    if (hydrated.webhookBridge) {
      this.webhookBridge = hydrated.webhookBridge;
    }

    for (const g of hydrated.grievances) {
      const existing = this.grievances.get(g.id);
      if (
        !existing ||
        (g.case_version ?? 1) > (existing.case_version ?? 1) ||
        ((g.case_version ?? 1) === (existing.case_version ?? 1) &&
          (g.status !== existing.status ||
            g.resolution_notes !== existing.resolution_notes ||
            g.incident_id !== existing.incident_id))
      ) {
        this.upsertGrievance(g, { fromDeltaSync: true });
        applied += 1;
      }
    }

    return this.runWithoutIpc(() => {
    for (const inc of hydrated.incidents) {
      const existing = this.incidents.get(inc.incident_id);
      if (
        !existing ||
        (inc.case_version??0)>(existing.case_version??0) ||
        (!inc.case_version&&!existing.case_version&&(inc.status!==existing.status||inc.members.length>=existing.members.length))
      ) {
        this.incidents.set(inc.incident_id, inc);
        this.markMutated('incidents', { incident_id: inc.incident_id });
        applied += 1;
      }
    }

    for (const apr of hydrated.approvals) {
      const existing = this.approvals.get(apr.approval_id);
      const isTerminal = (s: string) => s === 'CONSUMED' || s === 'APPROVED' || s === 'REJECTED' || s === 'EXPIRED';
      if (
        !existing ||
        (!isTerminal(existing.status) && apr.status !== existing.status)
      ) {
        this.approvals.set(apr.approval_id, apr);
        this.markMutated('approval_synced', { approval_id: apr.approval_id });
        applied += 1;
      }
    }

    if (hydrated.auditLogs.length > 0) {
      const seenLogIds = new Set(this.auditLogs.map((l) => l.log_id));
      let addedLogs = 0;
      for (const l of hydrated.auditLogs) {
        if (!seenLogIds.has(l.log_id)) {
          this.auditLogs.push(l);
          seenLogIds.add(l.log_id);
          addedLogs += 1;
        }
      }
      if (addedLogs > 0) {
        this.auditLogs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        if (this.auditLogs.length > MAX_HOT_AUDIT_LOGS) {
          this.auditLogs.length = MAX_HOT_AUDIT_LOGS;
        }
        this.rebuildAuditLogIndexes();
        this.logsVersion += 1;
        applied += addedLogs;
      }
    }

    if (hydrated.outbox.length > 0) {
      const seenMsgIds = new Set(this.outbox.map((m) => m.message_id));
      let addedOutbox = 0;
      for (const m of hydrated.outbox) {
        const current = this.outboxByKey.get(m.idempotency_key);
        if (current?.message_id === m.message_id && m.updated_at && (!current.updated_at || m.updated_at > current.updated_at)) {
          Object.assign(current, m, { auto_delivery: m.auto_delivery });
          addedOutbox += 1;
          continue;
        }
        if (!seenMsgIds.has(m.message_id) && !this.outboxByKey.has(m.idempotency_key)) {
          this.outbox.push(m);
          seenMsgIds.add(m.message_id);
          this.outboxKeys.add(m.idempotency_key);
          this.outboxByKey.set(m.idempotency_key, m);
          let list = this.outboxByGrievance.get(m.grievance_id);
          if (!list) {
            list = [];
            this.outboxByGrievance.set(m.grievance_id, list);
          }
          list.push(m);
          addedOutbox += 1;
        }
      }
      if (addedOutbox > 0) {
        this.markMutated('grievances', { outbox_changes: addedOutbox });
        this.outbox.sort((a, b) => b.created_at.localeCompare(a.created_at));
        if (this.outbox.length > MAX_HOT_OUTBOX) {
          const evictedList = this.outbox.splice(MAX_HOT_OUTBOX);
          for (const evicted of evictedList) {
            this.removeOutboxFromIndexes(evicted);
          }
        }
        this.logsVersion += 1;
        applied += addedOutbox;
      }
    }

    for (const al of hydrated.alerts) {
      this.alerts.set(al.alert_id, al);
      applied += 1;
    }
    for (const fb of hydrated.feedbacks) {
      if (!this.feedbacks.has(fb.feedback_id)) {
        this.upsertFeedback(fb, false, { fromIpc: true });
        applied += 1;
      }
    }
    for (const conv of hydrated.assistantConversations) {
      const existing = this.assistantConversations.get(conv.conversation_id);
      if (!existing || conv.updated_at >= existing.updated_at) {
        this.upsertAssistantConversation(conv, false);
        applied += 1;
      }
    }
    for (const emb of hydrated.embeddings) {
      this.denseVectors.setVector(emb.key, emb.vector, true);
    }
    for (const photo of hydrated.evidencePhotos) {
      if (!this.evidencePhotos.has(photo.grievance_id)) {
        this.cacheEvidencePhoto(photo);
        applied += 1;
      }
    }
    if (hydrated.users.length > 0) {
      userService.hydrateUsers(hydrated.users);
    }
    for (const post of hydrated.forumPosts) {
      const existing = this.forumPosts.get(post.id);
      if (existing) {
        const version = post.case_version ?? 0;
        const current = existing.case_version ?? 0;
        if (version < current || (version === current && post.updated_at <= existing.updated_at)) continue;
      }
      this.forumPosts.set(post.id, post);
      applied += 1;
    }

    if (hydrated.latestUpdatedAt && hydrated.latestUpdatedAt > this.lastDeltaCursorIso) {
      this.lastDeltaCursorIso = hydrated.latestUpdatedAt;
    }
    return applied;
    });
  }

  public invalidateDeltaSyncCache(): void {
    this.lastDeltaSyncMs = 0;
  }

  /**
   * Single-flight coalesced delta sync against PostgreSQL/Supabase so any worker or Railway
   * replica rapidly converges on mutations committed by peer containers.
   */
  public async syncFromSharedDbIfStale(maxAgeMs = 1500, force = false): Promise<number> {
    if (!persistence.isSharedDbEnabled) return 0;
    const now = Date.now();
    if (!force && now - this.lastDeltaSyncMs < maxAgeMs) return 0;
    // A read that started before this request may not include its predecessor's
    // commit. Coalesce waiting callers on the next read in that case.
    if (force && this.inflightSyncPromise) await this.inflightSyncPromise;
    if (this.inflightSyncPromise) return this.inflightSyncPromise;

    this.inflightSyncPromise = (async () => {
      try {
        if (this.pgCursor) {
          const delta = await pgRepository.changesSince(this.pgCursor);
          const count = this.mergePersistedRows(delta.rows);
          this.pgCursor = delta.cursor;
          this.lastDeltaSyncMs = Date.now();
          return count;
        }
        const cursorMs = Date.parse(this.lastDeltaCursorIso) || 0;
        const overlapIso = new Date(Math.max(0, cursorMs - 2000)).toISOString();
        const rows = await persistence.fetchDeltaSince(overlapIso, 500);
        this.lastDeltaSyncMs = Date.now();
        return this.mergePersistedRows(rows);
      } catch (error) {
        if (this.pgCursor) throw error;
        return 0;
      } finally {
        this.inflightSyncPromise = null;
      }
    })();

    return this.inflightSyncPromise;
  }

  public getEffectiveNow(): Date {
    return new Date(Date.now() + this.demoClockOffsetHours * 60 * 60 * 1000);
  }

  public getEffectiveNowIso(): string {
    return this.getEffectiveNow().toISOString();
  }

  public nextGrievanceId(): string {
    let id:string;
    do{id=`GRV-${new Date().getUTCFullYear()}-${this.nodeShardPrefix}${++this.grievanceSeq}`;}while(this.grievances.has(id));
    return id;
  }

  public nextIncidentId(): string {
    this.incidentSeq += 1;
    return `INC-${this.nodeShardPrefix}${this.incidentSeq}`;
  }

  public nextApprovalId(): string {
    return `APR-${crypto.randomUUID()}`;
  }

  // Original uploads are durable and retrieved by ID on cache misses. Bound the
  // working set independently of the number of complaints in persistent mode.
  public cacheEvidencePhoto(record: EvidencePhotoRecord): void {
    this.evidencePhotos.set(record.grievance_id, record);
    if (persistence.mode !== 'memory' && this.evidencePhotos.size > 32) {
      const oldest = this.evidencePhotos.keys().next().value;
      if(oldest !== undefined)this.evidencePhotos.delete(oldest);
    }
  }

  public saveEvidencePhoto(record: EvidencePhotoRecord): void {
    persistence.persistEvidencePhoto(record);
    persistence.afterCommit(()=>{
      this.cacheEvidencePhoto(record);
      this.markMutated('evidence', { grievance_id: record.grievance_id });
    });
  }

  public upsertFeedback(
    feedback: CitizenFeedback,
    persistRecord = true,
    options?: { fromIpc?: boolean }
  ): void {
    if (this.feedbacks.has(feedback.feedback_id)) {
      this.feedbacks.delete(feedback.feedback_id);
    }
    this.feedbacks.set(feedback.feedback_id, feedback);
    if (persistence.mode !== 'memory' && this.feedbacks.size > MAX_HOT_FEEDBACKS) {
      const oldest = this.feedbacks.keys().next().value;
      if (oldest !== undefined) this.feedbacks.delete(oldest);
    }
    this.feedbacksVersion += 1;
    if (persistRecord && !options?.fromIpc) {
      persistence.persistFeedback(feedback);
    }
    if (!options?.fromIpc && !persistence.isSandbox) {
      persistence.afterCommit(() => {
        this.emitClusterSync('feedback', feedback);
      });
    }
    this.markMutated('feedback_updated', { grievance_id: feedback.grievance_id, feedback_id: feedback.feedback_id });
  }

  public getFeedbackForGrievance(grievanceId: string): CitizenFeedback[] {
    return Array.from(this.feedbacks.values())
      .filter((f) => f.grievance_id === grievanceId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  public upsertAssistantConversation(conv: AssistantConversation, persistRecord = true): void {
    if (this.assistantConversations.has(conv.conversation_id)) {
      this.assistantConversations.delete(conv.conversation_id);
    }
    this.assistantConversations.set(conv.conversation_id, conv);
    if (persistence.mode !== 'memory' && this.assistantConversations.size > MAX_HOT_CONVS) {
      const oldest = this.assistantConversations.keys().next().value;
      if (oldest !== undefined) this.assistantConversations.delete(oldest);
    }
    if (persistRecord) {
      persistence.persistAssistantConversation(conv);
    }
  }

  public getAssistantConversationsForUser(citizenId: string): AssistantConversation[] {
    return Array.from(this.assistantConversations.values())
      .filter((c) => c.citizen_id === citizenId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  public setAutonomyMode(mode: AutonomyMode, options?: { fromIpc?: boolean }): void {
    if (!options?.fromIpc) persistence.persistAutonomyMode(mode);
    persistence.afterCommit(() => {
      this.autonomyMode = mode;
      if (!options?.fromIpc && !persistence.isSandbox) this.emitClusterSync('autonomy_mode', mode);
      this.markMutated('autonomy_mode', { mode });
    });
  }

  public setWebhookBridge(config: WebhookBridgeConfig, options?: { fromIpc?: boolean }): void {
    if (!options?.fromIpc) persistence.persistWebhookBridge(config);
    persistence.afterCommit(() => {
      this.webhookBridge = config;
      if (!options?.fromIpc && !persistence.isSandbox) this.emitClusterSync('webhook_bridge', config);
      this.markMutated('webhook_bridge', { enabled: config.enabled });
    });
  }

  public removeOutboxFromIndexes(evicted: OutboxMessage): void {
    const gList = this.outboxByGrievance.get(evicted.grievance_id);
    if (gList) {
      const idx = gList.findIndex((m) => m.message_id === evicted.message_id);
      if (idx >= 0) gList.splice(idx, 1);
      if (gList.length === 0) this.outboxByGrievance.delete(evicted.grievance_id);
    }
  }

  public indexAuditLogHead(log: AuditLog): void {
    let gList = this.auditLogsByGrievance.get(log.grievance_id);
    if (!gList) {
      gList = [];
      this.auditLogsByGrievance.set(log.grievance_id, gList);
    }
    gList.unshift(log);

    let tList = this.auditLogsByTraceId.get(log.trace_id);
    if (!tList) {
      tList = [];
      this.auditLogsByTraceId.set(log.trace_id, tList);
    }
    tList.unshift(log);
  }

  public removeAuditLogFromIndexes(evicted: AuditLog): void {
    const gList = this.auditLogsByGrievance.get(evicted.grievance_id);
    if (gList) {
      const idx = gList.findIndex((l) => l.log_id === evicted.log_id);
      if (idx >= 0) gList.splice(idx, 1);
      if (gList.length === 0) this.auditLogsByGrievance.delete(evicted.grievance_id);
    }
    const tList = this.auditLogsByTraceId.get(evicted.trace_id);
    if (tList) {
      const idx = tList.findIndex((l) => l.log_id === evicted.log_id);
      if (idx >= 0) tList.splice(idx, 1);
      if (tList.length === 0) this.auditLogsByTraceId.delete(evicted.trace_id);
    }
  }

  private rebuildAuditLogIndexes(): void {
    this.auditLogsByGrievance.clear();
    this.auditLogsByTraceId.clear();
    for (const log of this.auditLogs) {
      let gList = this.auditLogsByGrievance.get(log.grievance_id);
      if (!gList) {
        gList = [];
        this.auditLogsByGrievance.set(log.grievance_id, gList);
      }
      gList.push(log);

      let tList = this.auditLogsByTraceId.get(log.trace_id);
      if (!tList) {
        tList = [];
        this.auditLogsByTraceId.set(log.trace_id, tList);
      }
      tList.push(log);
    }
  }

  public getAuditLogsForGrievance(grievanceId: string): AuditLog[] {
    return this.auditLogsByGrievance.get(grievanceId) ?? [];
  }

  public getAuditLogsForTrace(traceId: string): AuditLog[] {
    return this.auditLogsByTraceId.get(traceId) ?? [];
  }

  public appendAuditLog(entry: Omit<AuditLog, 'log_id' | 'timestamp'> & { timestamp?: string }): AuditLog {
    const sanitizedSummary = redactPiiText(entry.reasoning_summary);
    const log: AuditLog = {
      log_id: `LOG-${crypto.randomUUID()}`,
      timestamp: entry.timestamp ?? this.getEffectiveNowIso(),
      ...entry,
      reasoning_summary: sanitizedSummary,
      reasoning: sanitizedSummary,
    };
    persistence.persistAuditLog(log);
    persistence.afterCommit(()=>{
    this.auditLogs.unshift(log);
    this.indexAuditLogHead(log);
    if (this.auditLogs.length > MAX_HOT_AUDIT_LOGS) {
      const evicted = this.auditLogs.pop();
      if (evicted) this.removeAuditLogFromIndexes(evicted);
    }
    this.logsVersion += 1;
    if (!persistence.isSandbox) {
      this.emitClusterSync('audit_log', log);
    }
    });
    return log;
  }

  /**
   * Append-only guard: UPDATE or DELETE on audit_logs is strictly blocked.
   */
  public mutateAuditLogAttempt(operation: 'delete_audit_log' | 'update_audit_log', logId: string) {
    const log = this.appendAuditLog({
      grievance_id: logId,
      actor: 'AI_SYSTEM',
      agent_name: 'AuditGuard',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation,
      policy_decision: 'DENY',
      rule_id: 'RULE_AUDIT_IMMUTABLE',
      policy_version: this.snapshot?.version ?? 1,
      reasoning_summary: `Blocked unauthorized ${operation} attempt on immutable audit log ${logId}.`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: { target_log_id: logId, operation },
      result: 'BLOCKED',
    });
    return { allowed: false, rule_id: 'RULE_AUDIT_IMMUTABLE', log };
  }

  /**
   * Outbox dispatcher with O(1) idempotency + mandatory Real Contact Firewall (is_real_contact=true -> BLOCKED).
   */
  public dispatchOutbox(params: {
    idempotencyKey: string;
    grievanceId: string;
    grievance?: Grievance;
    channel: OutboxMessage['channel'];
    department?: DepartmentDirectory | null;
    recipient: string;
    payload: Record<string, unknown>;
    skipAutoLiveFanout?: boolean;
    channelReceipts?: OutboxMessage['channel_receipts'];
  }): OutboxMessage {
    const existing = this.outboxByKey.get(params.idempotencyKey);
    if (existing) return existing;

    const grievance = params.grievance ?? this.grievances.get(params.grievanceId);
    const isReal = params.department?.is_real_contact === true ||
      (!params.channelReceipts && this.departments.get(grievance?.department_id ?? '')?.is_real_contact === true);
    const simulation = persistence.deliverySuppressed || params.channel === 'MOCK_WEBHOOK' ||
      params.channel.startsWith('SIMULATED_') || params.channel === 'FIELD_CREW_CALLBACK';
    const deliveryStatus: OutboxMessage['delivery_status'] = isReal
      ? 'BLOCKED_REAL_CONTACT'
      : simulation ? 'DELIVERED_TO_MOCK_OUTBOX' : receiptStatus(params.channelReceipts ?? []);

    const message: OutboxMessage = {
      message_id: `MSG-${crypto.randomUUID()}`,
      idempotency_key: params.idempotencyKey,
      grievance_id: params.grievanceId,
      channel: params.channel,
      recipient: params.recipient,
      payload: params.payload,
      delivery_status: deliveryStatus,
      created_at: this.getEffectiveNowIso(),
      ...(params.channelReceipts ? { channel_receipts: params.channelReceipts } : {}),
    };

    const plan = !params.skipAutoLiveFanout && planDelivery(this, message, grievance);
    if (plan) {
      message.delivery_status = 'PENDING';
      message.auto_delivery = plan;
    }
    persistence.persistOutboxMessage(message);
    if (plan) queueDelivery(this, message);
    persistence.afterCommit(()=>{
    if(this.outboxByKey.has(params.idempotencyKey))return;
    this.outboxKeys.add(params.idempotencyKey);
    this.outboxByKey.set(params.idempotencyKey, message);
    if (this.outboxByKey.size > MAX_HOT_OUTBOX * 2) {
      const oldestKey = this.outboxByKey.keys().next().value;
      if (oldestKey !== undefined) {
        this.outboxByKey.delete(oldestKey);
        this.outboxKeys.delete(oldestKey);
      }
    }
    let grvOutbox = this.outboxByGrievance.get(params.grievanceId);
    if (!grvOutbox) {
      grvOutbox = [];
      this.outboxByGrievance.set(params.grievanceId, grvOutbox);
    }
    grvOutbox.push(message);

    this.outbox.unshift(message);
    if (this.outbox.length > MAX_HOT_OUTBOX) {
      const evicted = this.outbox.pop();
      if (evicted) {
        this.removeOutboxFromIndexes(evicted);
      }
    }
    this.logsVersion += 1;
    this.markMutated('outbox', { grievance_id: message.grievance_id });
    if (!persistence.isSandbox) {
      this.emitClusterSync('outbox', message);
    }
    });

    if (isReal) {
      this.appendAuditLog({
        grievance_id: params.grievanceId,
        actor: 'CONTROL_PLANE',
        agent_name: 'OutboxFirewall',
        model: 'deterministic-control-plane',
        confidence: 1.0,
        operation: 'dispatch_external_contact',
        policy_decision: 'DENY',
        rule_id: 'RULE_REAL_CONTACT_BLOCKED',
        policy_version: this.snapshot?.version ?? 1,
        reasoning_summary: `Blocked external dispatch to ${params.recipient} because is_real_contact=true.`,
        trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
        span_json: { message_id: message.message_id, channel: params.channel },
        result: 'BLOCKED_REAL_CONTACT',
      });
    }

    return message;
  }

  public publishOutboxResult(updated: OutboxMessage): void {
    const current = this.outboxByKey.get(updated.idempotency_key);
    if (current?.message_id === updated.message_id) Object.assign(current, updated);
    this.logsVersion++;
    this.markMutated('outbox', { grievance_id: updated.grievance_id });
    this.emitClusterSync('outbox', updated);
  }

  public applySnapshotInMemory(snapshot: PolicySnapshot): void {
    this.activePolicySnapshot = snapshot;
    this.activePolicyVersion = snapshot.version;
    this.departments.clear();
    for (const d of snapshot.departments.values()) {
      this.departments.set(d.department_id, { ...d });
    }
    this.categories.clear();
    for (const c of snapshot.categories.values()) {
      this.categories.set(c.category_id, { ...c });
    }
    this.categoriesListCache = null;
    this.rebuildHistoryIndexes();
  }

  public setActivePolicySnapshot(snapshot: PolicySnapshot, bundle: PolicyBundleInput): void {
    this.applySnapshotInMemory(snapshot);
    persistence.replaceCategories(Array.from(snapshot.categories.values()));
    persistence.persistPolicyBundle({
      version: snapshot.version,
      label: snapshot.label,
      departments_csv: bundle.departments_csv,
      categories_csv: bundle.categories_csv,
      fields_csv: bundle.fields_csv,
      local_rules_csv: bundle.local_rules_csv,
      activated_at: snapshot.activated_at,
    });
  }

  public findGrievanceBySubmissionId(submissionId: string | null | undefined): Grievance | null {
    if (!submissionId || !submissionId.trim()) return null;
    const key = submissionId.trim();
    const mappedId = this.submissionIdIndex.get(key);
    if (mappedId) {
      return this.grievances.get(mappedId) ?? null;
    }
    for (const g of this.grievances.values()) {
      if (g.submission_id === key) {
        this.submissionIdIndex.set(key, g.id);
        return g;
      }
    }
    return null;
  }

  public hotReloadCategories(csvContent: string): CategoryMaster[] {
    const maxVersion = Math.max(
      this.activePolicyVersion,
      1,
      ...Array.from(this.categories.values()).map((c) => c.policy_version)
    );
    const nextVersion = maxVersion + 1;
    // Validate duplicate IDs, unknown departments, unsafe auto-closure, unknown fields, and sla_days <= 0 BEFORE mutating live state
    const existingFieldsCsv = this.activePolicySnapshot
      ? [
          'field_id,prompt,type,constraint',
          ...Array.from(this.activePolicySnapshot.fields.values()).map(
            (f) => `${f.field_id},${f.prompt},${f.type},${f.constraint}`
          ),
        ].join('\n')
      : undefined;
    const validation = buildAndValidatePolicySnapshot({
      bundle: {
        label: `Hot Reload V${nextVersion}`,
        categories_csv: csvContent,
        fields_csv: existingFieldsCsv,
      },
      version: nextVersion,
      activatedAt: this.getEffectiveNowIso(),
      fallbackDepartments: this.departments,
    });
    if (!validation.ok) {
      throw new Error(validation.summary);
    }
    const parsed = Array.from(validation.snapshot.categories.values());
    this.categories.clear();
    for (const c of parsed) {
      this.categories.set(c.category_id, c);
    }
    this.activePolicyVersion = nextVersion;
    this.categoriesListCache = null;
    this.rebuildHistoryIndexes();
    persistence.replaceCategories(parsed);
    this.markMutated('categories_reloaded', { count: parsed.length, policy_version: nextVersion });
    this.appendAuditLog({
      grievance_id: 'SYSTEM',
      actor: 'ADMIN',
      agent_name: 'PolicyReload',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'hot_reload_categories',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_POLICY_HOT_RELOAD',
      policy_version: nextVersion,
      reasoning_summary: `Hot-reloaded ${parsed.length} validated Category Master rows at policy_version=${nextVersion}.`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: { count: parsed.length, policy_version: nextVersion },
      result: 'RELOADED',
    });
    return parsed;
  }

  public mutateCategoryFlags(
    categoryId: string,
    patch: Partial<Pick<CategoryMaster, 'sensitive' | 'identity_hiding' | 'auto_resolution_allowed' | 'sla_days'>>
  ): CategoryMaster | null {
    const existing = this.categories.get(categoryId);
    if (!existing) return null;
    const updated: CategoryMaster = {
      ...existing,
      ...patch,
      policy_version: existing.policy_version + 1,
    };
    this.categories.set(categoryId, updated);
    persistence.persistCategory(updated);
    broadcastClusterSync('category', updated);
    this.markMutated('category_mutated', { category_id: categoryId, policy_version: updated.policy_version });
    this.appendAuditLog({
      grievance_id: 'SYSTEM',
      actor: 'ADMIN',
      agent_name: 'PolicyMutator',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'mutate_category_policy',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_POLICY_LIVE_MUTATION',
      policy_version: updated.policy_version,
      reasoning_summary: `Updated ${categoryId} flags (sensitive=${updated.sensitive}, identity_hiding=${updated.identity_hiding}, auto_resolution_allowed=${updated.auto_resolution_allowed}, sla_days=${updated.sla_days}).`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: { category_id: categoryId, patch },
      result: 'UPDATED',
    });
    return updated;
  }

  public resetCategoriesToSeed(rootDir = process.cwd()): CategoryMaster[] {
    const { categories } = loadSeedDatasetsFromDisk(rootDir);
    const maxVersion = Math.max(
      1,
      ...Array.from(this.categories.values()).map((c) => c.policy_version)
    );
    const nextVersion = maxVersion + 1;
    const updatedList: CategoryMaster[] = [];
    this.categories.clear();
    for (const c of categories) {
      const next = { ...c, policy_version: nextVersion };
      this.categories.set(c.category_id, next);
      updatedList.push(next);
    }
    this.rebuildHistoryIndexes();
    persistence.replaceCategories(updatedList);
    this.markMutated('categories_reset', { count: updatedList.length, policy_version: nextVersion });
    this.appendAuditLog({
      grievance_id: 'SYSTEM',
      actor: 'ADMIN',
      agent_name: 'PolicyReload',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'reset_categories_seed',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_POLICY_SEED_RESET',
      policy_version: nextVersion,
      reasoning_summary: `Restored ${categories.length} default Category Master rules at policy_version=${nextVersion}.`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: { count: categories.length, policy_version: nextVersion },
      result: 'RESET',
    });
    return updatedList;
  }
}

export const globalStore = new NyayaFlowStore();

onClusterSync((kind, payload) => {
  const syncKind = kind as string;
  if (syncKind === 'snapshot') {
    globalStore.installSnapshot(payload as import('../../../Other_Files/shared/workflow').Snapshot);
  } else if (syncKind === 'grievance' && payload && typeof payload === 'object') {
    globalStore.upsertGrievance(payload as Grievance, { fromIpc: true });
  } else if (syncKind === 'autonomy_mode' && typeof payload === 'string') {
    globalStore.setAutonomyMode(payload as AutonomyMode, { fromIpc: true });
  } else if (syncKind === 'category' && payload && typeof payload === 'object') {
    const updated = payload as CategoryMaster;
    if (updated.category_id) {
      globalStore.categories.set(updated.category_id, updated);
      globalStore.markMutated('category_mutated', {
        category_id: updated.category_id,
        policy_version: updated.policy_version,
      });
    }
  } else if (syncKind === 'incident' && payload && typeof payload === 'object') {
    const inc = payload as Incident;
    if (inc.incident_id) {
      globalStore.runWithoutIpc(() => {
        const existing = globalStore.incidents.get(inc.incident_id);
        if (
          !existing ||
          (inc.case_version ?? 0) > (existing.case_version ?? 0) ||
          (!inc.case_version &&
            !existing.case_version &&
            (inc.status !== existing.status || inc.members.length >= existing.members.length))
        ) {
          globalStore.incidents.set(inc.incident_id, inc);
          globalStore.markMutated('incidents', { incident_id: inc.incident_id });
        }
      });
    }
  } else if (syncKind === 'approval' && payload && typeof payload === 'object') {
    const apr = payload as ApprovalRequest;
    if (apr.approval_id) {
      globalStore.runWithoutIpc(() => {
        const existing = globalStore.approvals.get(apr.approval_id);
        const isTerminal = (s: string) =>
          s === 'CONSUMED' || s === 'APPROVED' || s === 'REJECTED' || s === 'EXPIRED';
        if (!existing || (!isTerminal(existing.status) && apr.status !== existing.status)) {
          globalStore.approvals.set(apr.approval_id, apr);
          globalStore.markMutated('approval_synced', { approval_id: apr.approval_id });
        }
      });
    }
  } else if (syncKind === 'alert' && payload && typeof payload === 'object') {
    const al = payload as SlaAlert & { __deleted?: boolean; __clear?: boolean };
    globalStore.runWithoutIpc(() => {
      if (al.__clear) {
        globalStore.alerts.clear();
        globalStore.markMutated('alert_synced', { cleared: true });
      } else if (al.alert_id) {
        if (al.__deleted) {
          globalStore.alerts.delete(al.alert_id);
        } else {
          globalStore.alerts.set(al.alert_id, al);
        }
        globalStore.markMutated('alert_synced', { alert_id: al.alert_id });
      }
    });
  } else if (syncKind === 'outbox' && payload && typeof payload === 'object') {
    const msg = payload as OutboxMessage;
    if (msg.message_id && msg.idempotency_key) {
      const existingByKey = globalStore.outboxByKey.get(msg.idempotency_key);
      if (!existingByKey) {
        globalStore.outboxKeys.add(msg.idempotency_key);
        globalStore.outboxByKey.set(msg.idempotency_key, msg);
        if (globalStore.outboxByKey.size > MAX_HOT_OUTBOX * 2) {
          const oldestKey = globalStore.outboxByKey.keys().next().value;
          if (oldestKey !== undefined) {
            globalStore.outboxByKey.delete(oldestKey);
            globalStore.outboxKeys.delete(oldestKey);
          }
        }
        let grvOutbox = globalStore.outboxByGrievance.get(msg.grievance_id);
        if (!grvOutbox) {
          grvOutbox = [];
          globalStore.outboxByGrievance.set(msg.grievance_id, grvOutbox);
        }
        grvOutbox.push(msg);
        globalStore.outbox.unshift(msg);
        if (globalStore.outbox.length > MAX_HOT_OUTBOX) {
          const evicted = globalStore.outbox.pop();
          if (evicted) {
            globalStore.removeOutboxFromIndexes(evicted);
          }
        }
      } else {
        if (existingByKey.updated_at && (!msg.updated_at || msg.updated_at < existingByKey.updated_at)) return;
        Object.assign(existingByKey, msg, { auto_delivery: msg.auto_delivery });
      }
      globalStore.logsVersion += 1;
      globalStore.markMutated('outbox', { grievance_id: msg.grievance_id });
    }
  } else if (syncKind === 'audit_log' && payload && typeof payload === 'object') {
    const log = payload as AuditLog;
    if (log.log_id && !globalStore.auditLogs.some((l) => l.log_id === log.log_id)) {
      globalStore.auditLogs.unshift(log);
      globalStore.indexAuditLogHead(log);
      if (globalStore.auditLogs.length > MAX_HOT_AUDIT_LOGS) {
        const evicted = globalStore.auditLogs.pop();
        if (evicted) globalStore.removeAuditLogFromIndexes(evicted);
      }
      globalStore.logsVersion += 1;
    }
  } else if (syncKind === 'feedback' && payload && typeof payload === 'object') {
    const fb = payload as CitizenFeedback;
    if (fb.feedback_id) {
      globalStore.upsertFeedback(fb, false, { fromIpc: true });
    }
  } else if (syncKind === 'demo_clock') {
    const offset =
      typeof payload === 'number'
        ? payload
        : payload &&
          typeof payload === 'object' &&
          typeof (payload as { offset_hours?: unknown }).offset_hours === 'number'
        ? (payload as { offset_hours: number }).offset_hours
        : null;
    if (offset !== null && Number.isFinite(offset)) {
      globalStore.runWithoutIpc(() => {
        globalStore.demoClockOffsetHours = offset;
        globalStore.markMutated('demo_clock', { offset_hours: offset });
      });
    }
  } else if (syncKind === 'webhook_bridge' && payload && typeof payload === 'object') {
    globalStore.setWebhookBridge(payload as WebhookBridgeConfig, { fromIpc: true });
  }
});
