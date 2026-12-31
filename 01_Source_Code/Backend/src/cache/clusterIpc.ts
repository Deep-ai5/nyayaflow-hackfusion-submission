import cluster from 'node:cluster';

export type ClusterSyncKind =
  | 'snapshot'
  | 'grievance'
  | 'incident'
  | 'approval'
  | 'alert'
  | 'outbox'
  | 'audit_log'
  | 'category'
  | 'autonomy_mode'
  | 'user_account'
  | 'feedback'
  | 'demo_clock'
  | 'webhook_bridge';

export interface ClusterSyncEnvelope {
  __nyayaSync: true;
  senderId: number;
  kind: ClusterSyncKind;
  payload: unknown;
}

export interface ClusterSqliteBatchEnvelope {
  __nyayaSqliteBatch: true;
  senderId: number;
  rows: unknown[];
}

export interface ClusterSqliteTxRow {
  record_id: string;
  record_type: string;
  payload_json: string;
  updated_at: string;
}

export interface ClusterSqliteJobSpec {
  job_id: string;
  job_type: string;
  payload_json: string;
  max_attempts: number;
  next_run_at: string;
  created_at: string;
}

export interface ClusterSqliteTxPayload {
  rows: ClusterSqliteTxRow[];
  inserts?: string[];
  expectedVersions?: Array<[string, number]>;
  expectedCase?: { id: string; version: number };
  replaceCategories?: unknown[];
  jobs?: ClusterSqliteJobSpec[];
}

export interface ClusterSqliteTxResult {
  ok: boolean;
  error?: string;
  txCount?: number;
}

export interface ClusterSqliteTxReqEnvelope {
  __nyayaSqliteTxReq: true;
  reqId: string;
  senderId: number;
  tx: ClusterSqliteTxPayload;
}

export interface ClusterSqliteTxResEnvelope {
  __nyayaSqliteTxRes: true;
  reqId: string;
  ok: boolean;
  error?: string;
  txCount?: number;
}

type SyncListener = (kind: ClusterSyncKind, payload: unknown) => void;
const listeners = new Set<SyncListener>();
let ipcHooked = false;
let txReqSeq = 0;

const pendingTxRequests = new Map<
  string,
  {
    resolve: (res: ClusterSqliteTxResult) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

function ensureWorkerListener(): void {
  if (ipcHooked || !cluster.isWorker) return;
  ipcHooked = true;
  process.on('message', (msg: unknown) => {
    if (!msg || typeof msg !== 'object') return;
    const txRes = msg as Partial<ClusterSqliteTxResEnvelope>;
    if (txRes.__nyayaSqliteTxRes === true && typeof txRes.reqId === 'string') {
      const pending = pendingTxRequests.get(txRes.reqId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingTxRequests.delete(txRes.reqId);
        pending.resolve({
          ok: Boolean(txRes.ok),
          error: txRes.error,
          txCount: txRes.txCount,
        });
      }
      return;
    }

    const env = msg as Partial<ClusterSyncEnvelope>;
    if (env.__nyayaSync !== true || !env.kind) return;
    for (const fn of listeners) {
      try {
        fn(env.kind, env.payload);
      } catch {
        // Ignore isolated sync listener failure
      }
    }
  });
}

/**
 * Relays store & auth mutations from any cluster worker to all sibling workers
 * in <0.2ms over Node IPC, and routes SQLite ACID transactions sequentially
 * through the single Primary writer connection so multi-worker nodes never hit SQLITE_BUSY.
 */
export function attachPrimaryIpcRelay(
  clusterModule: typeof cluster,
  options?: {
    onPersistenceBatch?: (rows: unknown[]) => void;
    onSqliteTx?: (
      tx: ClusterSqliteTxPayload
    ) => Promise<ClusterSqliteTxResult> | ClusterSqliteTxResult;
  }
): void {
  if (!clusterModule.isPrimary) return;
  let txChain = Promise.resolve();

  clusterModule.on('message', (sender, msg: unknown) => {
    if (!msg || typeof msg !== 'object') return;

    const txReq = msg as Partial<ClusterSqliteTxReqEnvelope>;
    if (txReq.__nyayaSqliteTxReq === true && typeof txReq.reqId === 'string' && txReq.tx) {
      const reqId = txReq.reqId;
      const tx = txReq.tx;
      const handler = options?.onSqliteTx;
      txChain = txChain
        .then(async () => {
          if (!handler) {
            return { ok: false, error: 'Primary SQLite transaction coordinator not attached' };
          }
          try {
            return await handler(tx);
          } catch (err) {
            return {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        })
        .then((res) => {
          if (!sender || sender.isDead()) return;
          try {
            const reply: ClusterSqliteTxResEnvelope = {
              __nyayaSqliteTxRes: true,
              reqId,
              ok: res.ok,
              ...(res.error ? { error: res.error } : {}),
              ...(res.txCount !== undefined ? { txCount: res.txCount } : {}),
            };
            sender.send(reply);
          } catch {
            // Ignore disconnected worker during drain/respawn
          }
        });
      return;
    }

    const batchEnv = msg as Partial<ClusterSqliteBatchEnvelope>;
    if (batchEnv.__nyayaSqliteBatch === true && Array.isArray(batchEnv.rows)) {
      options?.onPersistenceBatch?.(batchEnv.rows);
      return;
    }

    const env = msg as Partial<ClusterSyncEnvelope>;
    if (env.__nyayaSync !== true || !env.kind) return;
    for (const worker of Object.values(clusterModule.workers ?? {})) {
      if (!worker || worker.id === sender.id || worker.isDead()) continue;
      try {
        worker.send(msg);
      } catch {
        // Ignore disconnected worker during drain/respawn
      }
    }
  });
}

export function sendSqliteTxRequest(
  tx: ClusterSqliteTxPayload,
  timeoutMs = 15_000
): Promise<ClusterSqliteTxResult> {
  if (!cluster.isWorker || typeof process.send !== 'function') {
    return Promise.reject(new Error('SQLite IPC coordinator unavailable outside cluster worker'));
  }
  ensureWorkerListener();
  txReqSeq += 1;
  const reqId = `${cluster.worker?.id ?? 0}:${txReqSeq}:${Date.now().toString(36)}`;

  return new Promise<ClusterSqliteTxResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingTxRequests.delete(reqId);
      reject(new Error(`Primary SQLite IPC transaction timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();

    pendingTxRequests.set(reqId, { resolve, reject, timer });

    try {
      const msg: ClusterSqliteTxReqEnvelope = {
        __nyayaSqliteTxReq: true,
        reqId,
        senderId: cluster.worker?.id ?? 0,
        tx,
      };
      process.send!(msg);
    } catch (err) {
      clearTimeout(timer);
      pendingTxRequests.delete(reqId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function sendPersistenceBatch(rows: unknown[]): boolean {
  if (!cluster.isWorker || typeof process.send !== 'function' || rows.length === 0) {
    return false;
  }
  try {
    const msg: ClusterSqliteBatchEnvelope = {
      __nyayaSqliteBatch: true,
      senderId: cluster.worker?.id ?? 0,
      rows,
    };
    process.send(msg);
    return true;
  } catch {
    return false;
  }
}

export function broadcastClusterSync(kind: ClusterSyncKind, payload: unknown): void {
  if (!cluster.isWorker || typeof process.send !== 'function') return;
  try {
    const msg: ClusterSyncEnvelope = {
      __nyayaSync: true,
      senderId: cluster.worker?.id ?? 0,
      kind,
      payload,
    };
    process.send(msg);
  } catch {
    // Ignore IPC send failure when draining
  }
}

export function onClusterSync(listener: SyncListener): () => void {
  ensureWorkerListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
