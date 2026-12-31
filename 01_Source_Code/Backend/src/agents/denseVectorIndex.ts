import type { RetrievalEngineType } from '../../../Other_Files/shared/types.ts';
import type { SparseVector, TfidfIndex } from './vectorSearch.ts';

export type DenseEmbedBatchFn = (texts: string[]) => Promise<(number[] | null)[]>;
export type DenseVectorInput = number[] | Float32Array;

function resolveDefaultDenseCacheMax(): number {
  const parsed = Number(process.env.NYAYAFLOW_DENSE_CACHE_MAX);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 6000;
}

export function normalizeDenseVector(values: DenseVectorInput): number[] {
  let sumSq = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return Array.from(values);
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i += 1) {
    out[i] = values[i] / norm;
  }
  return out;
}

function normalizeDenseVectorToFloat32(values: DenseVectorInput): Float32Array {
  const out = new Float32Array(values.length);
  let sumSq = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) {
    out.set(values);
    return out;
  }
  for (let i = 0; i < values.length; i += 1) {
    out[i] = values[i] / norm;
  }
  return out;
}

export function denseCosineSimilarity(a: DenseVectorInput, b: DenseVectorInput): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Math.min(1, Math.max(0, dot / denom));
}

export interface ScoredCandidate<T> {
  item: T;
  similarity: number;
  engine: RetrievalEngineType;
}

/**
 * Hybrid Dense Semantic Vector Index (gemini-embedding-2 + in-memory cache)
 * with transparent automatic fallback to TF-IDF cosine when offline or unkeyed.
 * Stores vectors internally as compact Float32Array (~6KB for 1536 dims, zero GC pointer scanning).
 */
export class DenseVectorManager {
  private vectorCache = new Map<string, Float32Array>();
  private lastEngine: RetrievalEngineType = 'tfidf-fallback';
  private embedBatchFn: DenseEmbedBatchFn;
  private onVectorCached?: (key: string, vec: number[]) => void;
  private readonly maxCacheEntries: number;

  constructor(
    embedBatchFn: DenseEmbedBatchFn,
    onVectorCached?: (key: string, vec: number[]) => void,
    maxCacheEntries = resolveDefaultDenseCacheMax()
  ) {
    this.embedBatchFn = embedBatchFn;
    this.onVectorCached = onVectorCached;
    this.maxCacheEntries = maxCacheEntries;
  }

  public getCachedCount(): number {
    return this.vectorCache.size;
  }

  public getActiveEngine(): RetrievalEngineType {
    return this.lastEngine;
  }

  public getVector(key: string): number[] | undefined {
    const cached = this.vectorCache.get(key);
    return cached ? Array.from(cached) : undefined;
  }

  public getCachedVector(key: string): Float32Array | undefined {
    return this.vectorCache.get(key);
  }

  private setCacheBounded(key: string, normalized: Float32Array): void {
    if (!this.vectorCache.has(key) && this.vectorCache.size >= this.maxCacheEntries) {
      // Evict oldest non-historical query vector first (keep `hist:*` seed vectors hot)
      for (const existingKey of this.vectorCache.keys()) {
        if (!existingKey.startsWith('hist:')) {
          this.vectorCache.delete(existingKey);
          break;
        }
      }
      if (this.vectorCache.size >= this.maxCacheEntries) {
        const oldest = this.vectorCache.keys().next().value;
        if (oldest !== undefined) this.vectorCache.delete(oldest);
      }
    }
    this.vectorCache.set(key, normalized);
  }

  public setVector(key: string, vec: DenseVectorInput, skipPersist = false): void {
    if (vec.length > 0) {
      const normalized = normalizeDenseVectorToFloat32(vec);
      this.setCacheBounded(key, normalized);
      this.lastEngine = 'gemini-embedding-2';
      if (!skipPersist && this.onVectorCached) {
        this.onVectorCached(key, Array.from(normalized));
      }
    }
  }

  public async embedKeyedTexts(
    entries: { key: string; text: string }[]
  ): Promise<boolean> {
    const missing = entries.filter((e) => e.text.trim().length > 0 && !this.vectorCache.has(e.key));
    if (missing.length === 0) {
      return entries.every((e) => this.vectorCache.has(e.key));
    }

    const batchVectors = await this.embedBatchFn(missing.map((m) => m.text));
    let anySuccess = false;
    for (let i = 0; i < missing.length; i += 1) {
      const vec = batchVectors[i];
      if (Array.isArray(vec) && vec.length > 0) {
        const normalized = normalizeDenseVectorToFloat32(vec);
        this.setCacheBounded(missing[i].key, normalized);
        if (this.onVectorCached) {
          this.onVectorCached(missing[i].key, Array.from(normalized));
        }
        anySuccess = true;
      }
    }
    return anySuccess;
  }

  /**
   * Two-stage hybrid retrieval with full-pool dense scoring:
   * 1. Pre-select top uncached candidate shortlist with fast TF-IDF cosine (keeps quota & latency low).
   * 2. Once query vector is cached/embedded, score BOTH cached dense candidates across the full pool
   *    AND the newly embedded shortlist so cross-lingual matches aren't lost to English TF-IDF truncation.
   * 3. Transparently fall back to TF-IDF cosine if embeddings are unavailable.
   */
  public async rankCandidates<T>(params: {
    localOnly?: boolean;
    queryKey: string;
    queryText: string;
    querySparse: SparseVector;
    candidates: T[];
    getKey: (item: T) => string;
    getText: (item: T) => string;
    getSparse: (item: T) => SparseVector | undefined;
    tfidf: TfidfIndex;
    topK: number;
    densePoolSize?: number;
    precomputedSparseScored?: { item: T; sim: number; key: string }[];
  }): Promise<{
    engine: RetrievalEngineType;
    ranked: ScoredCandidate<T>[];
    denseDimension: number | null;
  }> {
    const {
      queryKey,
      queryText,
      querySparse,
      candidates,
      getKey,
      getText,
      getSparse,
      tfidf,
      topK,
      densePoolSize = 18,
      precomputedSparseScored,
    } = params;

    if (candidates.length === 0) {
      return { engine: this.lastEngine, ranked: [], denseDimension: null };
    }

    // Stage 1: Fast TF-IDF scoring over candidate pool (reusing precomputed scan if already computed by caller)
    const sparseScored =
      precomputedSparseScored ??
      candidates
        .map((item) => {
          const vec = getSparse(item);
          const sim = vec ? tfidf.cosineSimilarity(querySparse, vec) : 0;
          return { item, sim, key: getKey(item) };
        })
        .sort((a, b) => b.sim - a.sim);

    const shortlist = sparseScored.slice(0, Math.max(topK, densePoolSize));

    // Stage 2: Attempt dense semantic vector embeddings via gemini-embedding-2
    if (!params.localOnly) try {
      const toEmbed: { key: string; text: string }[] = [
        { key: queryKey, text: queryText },
        ...shortlist.map(({ item, key }) => ({ key, text: getText(item) })),
      ];
      await this.embedKeyedTexts(toEmbed);

      const queryDense = this.vectorCache.get(queryKey);
      if (queryDense && queryDense.length > 0) {
        // Score full pool for any cached dense vectors (zero extra API cost, fixes Stage-1 cross-lingual truncation)
        const cachedDenseCount = sparseScored.reduce(
          (acc, entry) => (this.vectorCache.has(entry.key) ? acc + 1 : acc),
          0
        );
        const evaluationPool = cachedDenseCount >= Math.max(topK, 3) ? sparseScored : shortlist;

        const denseScored: ScoredCandidate<T>[] = evaluationPool
          .map(({ item, sim: sparseSim, key }) => {
            const docDense = this.vectorCache.get(key);
            const sim = docDense ? denseCosineSimilarity(queryDense, docDense) : sparseSim * 0.85;
            return {
              item,
              similarity: Number(sim.toFixed(4)),
              engine: 'gemini-embedding-2' as const,
            };
          })
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, topK);

        this.lastEngine = 'gemini-embedding-2';
        return {
          engine: 'gemini-embedding-2',
          ranked: denseScored,
          denseDimension: queryDense.length,
        };
      }
    } catch {
      // Fall through cleanly to TF-IDF cosine fallback
    }

    this.lastEngine = 'tfidf-fallback';
    return {
      engine: 'tfidf-fallback',
      ranked: shortlist.slice(0, topK).map(({ item, sim }) => ({
        item,
        similarity: Number(sim.toFixed(4)),
        engine: 'tfidf-fallback' as const,
      })),
      denseDimension: null,
    };
  }
}
