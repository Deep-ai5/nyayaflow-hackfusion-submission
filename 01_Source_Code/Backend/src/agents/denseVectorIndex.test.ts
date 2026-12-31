import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DenseVectorManager,
  denseCosineSimilarity,
  normalizeDenseVector,
} from './denseVectorIndex.ts';
import { TfidfIndex } from './vectorSearch.ts';

test('normalizeDenseVector and denseCosineSimilarity compute exact cosine scores', () => {
  const unit = normalizeDenseVector([3, 4]);
  assert.ok(Math.abs(unit[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(unit[1] - 0.8) < 1e-6);

  assert.ok(Math.abs(denseCosineSimilarity([1, 0], [1, 0]) - 1) < 1e-6);
  assert.ok(Math.abs(denseCosineSimilarity([1, 0], [0, 1]) - 0) < 1e-6);
  assert.equal(denseCosineSimilarity([], []), 0);
});

test('DenseVectorManager ranks candidates with gemini-embedding-2 when embeddings succeed and caches vectors', async () => {
  let embedCalls = 0;
  const fakeEmbedBatch = async (texts: string[]) => {
    embedCalls += 1;
    return texts.map((t) => {
      if (t.includes('water') || t.includes('turbid')) return [0.95, 0.1, 0.05];
      if (t.includes('streetlight')) return [0.05, 0.95, 0.1];
      return [0.1, 0.1, 0.95];
    });
  };

  const manager = new DenseVectorManager(fakeEmbedBatch);
  const tfidf = new TfidfIndex();
  const docs = [
    { id: 'H1', text: 'streetlight lamp out near road' },
    { id: 'H2', text: 'muddy turbid drinking water supply' },
    { id: 'H3', text: 'garbage truck missed pickup' },
  ];
  tfidf.fit(docs.map((d) => d.text));
  const sparseMap = new Map(docs.map((d) => [d.id, tfidf.vectorize(d.text)]));

  const res = await manager.rankCandidates({
    queryKey: 'q1',
    queryText: 'contaminated water pipeline issue',
    querySparse: tfidf.vectorize('contaminated water pipeline issue'),
    candidates: docs,
    getKey: (d) => d.id,
    getText: (d) => d.text,
    getSparse: (d) => sparseMap.get(d.id),
    tfidf,
    topK: 2,
  });

  assert.equal(res.engine, 'gemini-embedding-2');
  assert.equal(res.denseDimension, 3);
  assert.equal(res.ranked[0]?.item.id, 'H2');
  assert.ok(res.ranked[0]!.similarity > 0.95);
  assert.equal(embedCalls, 1);

  // Repeat query should hit cache with 0 additional embedding calls
  const res2 = await manager.rankCandidates({
    queryKey: 'q1',
    queryText: 'contaminated water pipeline issue',
    querySparse: tfidf.vectorize('contaminated water pipeline issue'),
    candidates: docs,
    getKey: (d) => d.id,
    getText: (d) => d.text,
    getSparse: (d) => sparseMap.get(d.id),
    tfidf,
    topK: 2,
  });
  assert.equal(res2.engine, 'gemini-embedding-2');
  assert.equal(embedCalls, 1);
});

test('DenseVectorManager transparently falls back to TF-IDF when embedding provider returns null', async () => {
  const manager = new DenseVectorManager(async (texts) => texts.map(() => null));
  const tfidf = new TfidfIndex();
  const docs = [
    { id: 'H1', text: 'broken streetlight near vazirabad chowk' },
    { id: 'H2', text: 'water supply leakage pipe burst' },
  ];
  tfidf.fit(docs.map((d) => d.text));
  const sparseMap = new Map(docs.map((d) => [d.id, tfidf.vectorize(d.text)]));

  const res = await manager.rankCandidates({
    queryKey: 'q2',
    queryText: 'vazirabad streetlight broken',
    querySparse: tfidf.vectorize('vazirabad streetlight broken'),
    candidates: docs,
    getKey: (d) => d.id,
    getText: (d) => d.text,
    getSparse: (d) => sparseMap.get(d.id),
    tfidf,
    topK: 2,
  });

  assert.equal(res.engine, 'tfidf-fallback');
  assert.equal(res.denseDimension, null);
  assert.equal(res.ranked[0]?.item.id, 'H1');
});
