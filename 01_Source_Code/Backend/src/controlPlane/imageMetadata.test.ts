import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { MIN_DECODED_IMAGE_BYTES, stripExifMetadata, validateUploadedImage } from './imageValidator.ts';

for (const format of ['jpeg', 'png', 'webp'] as const) {
  test(`${format}: strip EXIF, XMP and ICC while keeping the original input and decoded pixels intact`, async () => {
    const image = sharp({
      create: { width: 200, height: 160, channels: 4, background: { r: 100, g: 128, b: 40, alpha: 0.3 } },
    }).withExif({
      IFD0: { Artist: 'Private marker' },
      IFD2: { DateTimeOriginal: '2026:05:14 09:30:11' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '19/1 10/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '77/1 18/1 0/1' },
    }).withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/">Private marker</x:xmpmeta>').withIccProfile('srgb');
    const raw = await (format === 'jpeg' ? image.jpeg({ progressive: true }) : image[format]()).toBuffer();
    const original = Buffer.from(raw);
    assert.ok(raw.includes('Private marker'));
    const { cleanBuffer, stripped } = stripExifMetadata(raw, `image/${format}`);
    assert.ok(stripped);
    assert.deepEqual(raw, original);
    const validated = validateUploadedImage(raw.toString('base64'));
    assert.ok(validated.ok && validated.exifStripped);
    assert.equal(validated.cleanBase64, cleanBuffer.toString('base64'));
    assert.equal(cleanBuffer.includes('Private marker'), false);
    const clean = await sharp(cleanBuffer).metadata();
    assert.equal(clean.exif, undefined);
    assert.equal(clean.xmp, undefined);
    assert.equal(clean.icc, undefined);
    assert.deepEqual(await sharp(cleanBuffer).raw().toBuffer(), await sharp(raw).raw().toBuffer());
    const repeated = validateUploadedImage(validated.cleanBase64);
    assert.ok(repeated.ok && !repeated.exifStripped);
    assert.equal(repeated.sha256, validated.sha256);
    if (format === 'webp') {
      assert.equal(cleanBuffer.readUInt32LE(4), cleanBuffer.length - 8);
      assert.equal(cleanBuffer[20], 0x10); // VP8X: only the alpha flag remains.
    }
  });
}

test('progressive JPEG comments between scans and trailing metadata are removed', async () => {
  const jpeg = await sharp({ create: { width: 200, height: 160, channels: 3, background: 'red' } })
    .jpeg({ progressive: true }).toBuffer();
  const sos = Buffer.from([0xff, 0xda]);
  const nextScan = jpeg.indexOf(sos, jpeg.indexOf(sos) + 2);
  assert.ok(nextScan > 0);
  const text = Buffer.from('Private comment');
  const input = Buffer.concat([
    jpeg.subarray(0, nextScan), Buffer.from([0xff, 0xfe, 0, text.length + 2]), text, jpeg.subarray(nextScan), text,
  ]);
  const clean = validateUploadedImage(input.toString('base64'));
  assert.ok(clean.ok && clean.exifStripped);
  assert.equal(clean.cleanBase64, jpeg.toString('base64'));
});

test('metadata alone cannot put a tiny WebP over the minimum size for stored complaint photos', async () => {
  const webp = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
    .withExif({ IFD0: { Artist: 'Private marker' } }).webp({ lossless: true }).toBuffer();
  assert.ok(webp.length > MIN_DECODED_IMAGE_BYTES);
  assert.ok(stripExifMetadata(webp, 'image/webp').cleanBuffer.length < MIN_DECODED_IMAGE_BYTES);
  const result = validateUploadedImage(webp.toString('base64'));
  assert.ok(!result.ok);
  assert.equal(result.ruleId, 'RULE_IMAGE_TOO_SMALL');
});

test('truncated metadata containers cannot be returned as clean uploads', () => {
  const malformed = [
    Buffer.from('ffd8ffe1ffff457869660000', 'hex'),
    Buffer.from('89504e470d0a1a0a0000ffff65584966', 'hex'),
    Buffer.from('52494646ffff00005745425045584946', 'hex'),
  ];
  for (const header of malformed) {
    const result = validateUploadedImage(Buffer.concat([header, Buffer.alloc(80)]).toString('base64'));
    assert.ok(!result.ok);
    assert.equal(result.ruleId, 'RULE_IMAGE_INVALID_METADATA');
  }
});
