import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VARIANTS,
  VARIANT_IDS,
  isVariantId,
  nextVariant,
  summarizeAb,
  type AbEvent,
} from './variants';

test('there are exactly five distinct A/B variants', () => {
  assert.equal(VARIANTS.length, 5);
  assert.equal(VARIANT_IDS.length, 5);
  assert.equal(new Set(VARIANTS.map((v) => v.name)).size, 5);
  assert.equal(new Set(VARIANTS.map((v) => v.style)).size, 5);
});

test('every variant has three-language hero and CTA copy', () => {
  for (const v of VARIANTS) {
    for (const lang of ['mr', 'hi', 'en'] as const) {
      assert.ok(v.hero[lang].trim().length > 0, `${v.id} hero ${lang}`);
      assert.ok(v.cta[lang].trim().length > 0, `${v.id} cta ${lang}`);
    }
    assert.equal(v.palette.length, 5);
  }
});

test('variant ids resolve and cycle', () => {
  assert.equal(isVariantId('a'), true);
  assert.equal(isVariantId('E'), true);
  assert.equal(isVariantId('x'), false);
  assert.equal(isVariantId(null), false);
  assert.equal(nextVariant('a'), 'b');
  assert.equal(nextVariant('e'), 'a');
});

test('A/B summary counts events per variant', () => {
  const log: AbEvent[] = [
    { v: 'a', e: 'exposure', at: 1 },
    { v: 'a', e: 'voice_start', at: 2 },
    { v: 'a', e: 'draft', at: 3 },
    { v: 'a', e: 'submit', at: 4 },
    { v: 'c', e: 'exposure', at: 5 },
    { v: 'c', e: 'track', at: 6 },
  ];
  const sums = summarizeAb(log);
  assert.equal(sums.a.exposure, 1);
  assert.equal(sums.a.voice, 1);
  assert.equal(sums.a.draft, 1);
  assert.equal(sums.a.submit, 1);
  assert.equal(sums.c.exposure, 1);
  assert.equal(sums.c.submit, 0);
  assert.equal(sums.b.exposure, 0);
});
