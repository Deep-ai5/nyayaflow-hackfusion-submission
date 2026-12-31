import test from 'node:test';
import assert from 'node:assert/strict';
import { validateUploadedImage } from './imageValidator.ts';

function makeValidJpegBase64(bodyBytes = 128): string {
  const buf = Buffer.alloc(bodyBytes + 4);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf.fill(0x41, 4);
  return buf.toString('base64');
}

function makeValidPngBase64(bodyBytes = 128): string {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const body = Buffer.alloc(bodyBytes, 0x11);
  return Buffer.concat([sig, body]).toString('base64');
}

test('validateUploadedImage accepts valid JPEG and PNG images and computes SHA-256', () => {
  const jpegCheck = validateUploadedImage(makeValidJpegBase64(), 'image/jpeg');
  assert.equal(jpegCheck.ok, true);
  if (jpegCheck.ok) {
    assert.equal(jpegCheck.detectedMime, 'image/jpeg');
    assert.equal(jpegCheck.sha256.length, 64);
  }

  const pngCheck = validateUploadedImage(makeValidPngBase64(), 'image/png');
  assert.equal(pngCheck.ok, true);
  if (pngCheck.ok) {
    assert.equal(pngCheck.detectedMime, 'image/png');
  }
});

test('validateUploadedImage blocks SVG, spoofed MIME headers, polyglot scripts, and >1.5MB payloads', () => {
  // 1. SVG declared MIME blocked
  const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
  const svgCheck = validateUploadedImage(svgB64, 'image/svg+xml');
  assert.equal(svgCheck.ok, false);
  if (!svgCheck.ok) assert.equal(svgCheck.ruleId, 'RULE_IMAGE_MIME_BLOCKED');

  // 2. Spoofed SVG/HTML claiming to be image/jpeg fails magic-byte check
  const spoofCheck = validateUploadedImage(svgB64, 'image/jpeg');
  assert.equal(spoofCheck.ok, false);
  if (!spoofCheck.ok) assert.equal(spoofCheck.ruleId, 'RULE_IMAGE_MAGIC_BYTES_MISMATCH');

  // 3. Polyglot JPEG carrying trailing <script> tag blocked
  const polyglotBuf = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(120, 0x20),
    Buffer.from('<script>evil()</script>'),
  ]);
  const polyCheck = validateUploadedImage(polyglotBuf.toString('base64'), 'image/jpeg');
  assert.equal(polyCheck.ok, false);
  if (!polyCheck.ok) assert.equal(polyCheck.ruleId, 'RULE_IMAGE_POLYGLOT_BLOCKED');

  // 4. Oversized >1.5 MB image blocked
  const hugeJpeg = makeValidJpegBase64(1_700_000);
  const sizeCheck = validateUploadedImage(hugeJpeg, 'image/jpeg');
  assert.equal(sizeCheck.ok, false);
  if (!sizeCheck.ok) assert.equal(sizeCheck.ruleId, 'RULE_IMAGE_TOO_LARGE');
});
