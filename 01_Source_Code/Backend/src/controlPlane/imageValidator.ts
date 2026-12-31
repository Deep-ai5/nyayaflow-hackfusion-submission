import crypto from 'node:crypto';
import type { ExifClaim } from '../../../Other_Files/shared/types.ts';
import { computeImageFingerprints, extractExifClaimBeforeStrip } from './evidenceVerifier.ts';

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const MAX_DECODED_IMAGE_BYTES = 1_572_864; // 1.5 MB hard server cap after client compression
export const MIN_DECODED_IMAGE_BYTES = 64;

export interface ValidatedImageResult {
  ok: true;
  detectedMime: AllowedImageMime;
  sizeBytes: number;
  sha256: string;
  phash: string;
  cropHashes: string[];
  decodedPixels: boolean;
  exifClaimPrivate: ExifClaim;
  exifStripped: boolean;
  cleanBase64: string;
}

export interface InvalidImageResult {
  ok: false;
  error: string;
  ruleId: string;
}

export type ImageValidationOutcome = ValidatedImageResult | InvalidImageResult;

function detectMagicMime(buf: Buffer): AllowedImageMime | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buf.toString('latin1', 0, 4) === 'RIFF' &&
    buf.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function containsPolyglotScriptSignature(buf: Buffer): boolean {
  // Inspect first 512 bytes and trailing 512 bytes for HTML/SVG/JS polyglot injection
  const head = buf.subarray(0, Math.min(512, buf.length)).toString('latin1').toLowerCase();
  const tail =
    buf.length > 512 ? buf.subarray(Math.max(0, buf.length - 512)).toString('latin1').toLowerCase() : '';
  const combined = `${head}\n${tail}`;
  return (
    combined.includes('<script') ||
    combined.includes('<svg') ||
    combined.includes('<!doctype html') ||
    combined.includes('<html') ||
    combined.includes('javascript:') ||
    combined.includes('<?php')
  );
}

/** Remove photo metadata before storage or provider use. Keep the input intact for local comparison. */
export function stripExifMetadata(
  buf: Buffer,
  mime: AllowedImageMime
): { cleanBuffer: Buffer; stripped: boolean } {
  if (mime === 'image/jpeg') {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
      return { cleanBuffer: buf, stripped: false };
    }
    const out: Buffer[] = [buf.subarray(0, 2)];
    let offset = 2;
    let stripped = false;
    while (offset < buf.length - 1) {
      if (buf[offset] !== 0xff) {
        out.push(buf.subarray(offset));
        break;
      }
      const marker = buf[offset + 1];
      if (marker === 0xff) {
        offset++; // Marker padding
        continue;
      }
      if (marker === 0xd9) {
        out.push(buf.subarray(offset, offset + 2));
        stripped ||= offset + 2 < buf.length;
        break;
      }
      // Standalone markers (RST0-RST7, TEM)
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        out.push(buf.subarray(offset, offset + 2));
        offset += 2;
        continue;
      }
      // APP1 (EXIF/XMP), APP2 (ICC/Flashpix), APP13 (IPTC), COM.
      const metadata = marker === 0xe1 || marker === 0xe2 || marker === 0xed || marker === 0xfe;
      const segLen = offset + 3 < buf.length ? buf.readUInt16BE(offset + 2) : 0;
      if (segLen < 2 || offset + 2 + segLen > buf.length) {
        if (metadata) return { cleanBuffer: Buffer.alloc(0), stripped: true };
        out.push(buf.subarray(offset));
        break;
      }
      if (metadata) {
        stripped = true;
      } else {
        out.push(buf.subarray(offset, offset + 2 + segLen));
      }
      offset += 2 + segLen;
      if (marker === 0xda) {
        // Preserve compressed scan data, including escaped FFs and restart markers.
        // Progressive JPEGs can carry further metadata between scans.
        let next = buf.indexOf(0xff, offset);
        while (next >= 0 && (buf[next + 1] === 0 || (buf[next + 1] >= 0xd0 && buf[next + 1] <= 0xd7))) {
          next = buf.indexOf(0xff, next + 2);
        }
        const end = next < 0 ? buf.length : next;
        out.push(buf.subarray(offset, end));
        offset = end;
      }
    }
    return stripped ? { cleanBuffer: Buffer.concat(out), stripped: true } : { cleanBuffer: buf, stripped: false };
  }

  if (mime === 'image/png') {
    if (buf.length < 8) return { cleanBuffer: buf, stripped: false };
    const out: Buffer[] = [buf.subarray(0, 8)];
    let offset = 8;
    let stripped = false;
    while (offset + 8 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('latin1', offset + 4, offset + 8);
      const metadata = ['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME', 'iCCP'].includes(type);
      const chunkTotal = 12 + length;
      if (offset + chunkTotal > buf.length) {
        if (metadata) return { cleanBuffer: Buffer.alloc(0), stripped: true };
        out.push(buf.subarray(offset));
        break;
      }
      if (metadata) {
        stripped = true;
      } else {
        out.push(buf.subarray(offset, offset + chunkTotal));
      }
      offset += chunkTotal;
      if (type === 'IEND') {
        stripped ||= offset < buf.length;
        break;
      }
    }
    return stripped ? { cleanBuffer: Buffer.concat(out), stripped: true } : { cleanBuffer: buf, stripped: false };
  }

  if (mime === 'image/webp' && buf.length >= 12) {
    // RIFF chunk sizes exclude both the 8-byte header and odd-length padding.
    const end = buf.readUInt32LE(4) + 8;
    const out = [buf.subarray(0, 12)];
    let stripped = end !== buf.length;
    if (end < 12 || end > buf.length) return { cleanBuffer: Buffer.alloc(0), stripped: true };
    for (let pos = 12; pos < end;) {
      if (pos + 8 > end) return { cleanBuffer: Buffer.alloc(0), stripped: true };
      const size = buf.readUInt32LE(pos + 4);
      const next = pos + 8 + size + (size % 2);
      if (next > end) return { cleanBuffer: Buffer.alloc(0), stripped: true };
      const type = buf.toString('latin1', pos, pos + 4);
      if (type === 'EXIF' || type === 'XMP ' || type === 'ICCP') {
        stripped = true;
      } else if (type === 'VP8X' && size >= 1 && (buf[pos + 8] & 0x2c)) {
        const header = Buffer.from(buf.subarray(pos, next));
        header[8] &= ~0x2c; // Clear only the ICC, EXIF and XMP feature flags.
        stripped = true;
        out.push(header);
      } else {
        out.push(buf.subarray(pos, next));
      }
      pos = next;
    }
    if (stripped) {
      const cleanBuffer = Buffer.concat(out);
      cleanBuffer.writeUInt32LE(cleanBuffer.length - 8, 4);
      return { cleanBuffer, stripped };
    }
  }

  return { cleanBuffer: buf, stripped: false };
}

/**
 * Legacy synchronous byte fingerprint for validator callers. Evidence comparisons
 * and the citizen upload index use describePhoto's decoded, oriented pixel hashes.
 */
export function computeImagePerceptualHash(buf: Buffer, mime = 'image/png'): string {
  return computeImageFingerprints(buf, mime).dhash;
}

/**
 * Zero-SDK AWS SigV4 Presigned PUT URL generator for Cloudflare R2 / Amazon S3
 * direct-from-browser compressed WebP evidence uploads.
 */
export function createPresignedUploadUrl(params: {
  objectKey: string;
  contentType: AllowedImageMime;
  expiresSec?: number;
  env?: NodeJS.ProcessEnv;
}): {
  configured: boolean;
  upload_url: string | null;
  object_key: string;
  public_url: string | null;
  expires_in_seconds: number;
} {
  const env = params.env ?? process.env;
  const endpoint = (env.R2_ENDPOINT || env.S3_ENDPOINT || '').trim().replace(/\/$/, '');
  const bucket = (env.R2_BUCKET || env.S3_BUCKET || '').trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY || '').trim();
  const region = (env.R2_REGION || env.AWS_REGION || 'auto').trim();
  const ttl = Math.max(15, Math.min(300, params.expiresSec ?? 60));

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return {
      configured: false,
      upload_url: null,
      object_key: params.objectKey,
      public_url: null,
      expires_in_seconds: ttl,
    };
  }

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const parsed = new URL(endpoint);
  const cleanKey = params.objectKey.replace(/^\/+/, '');
  const canonicalUri = `/${bucket}/${cleanKey}`
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/')
    .replace(/^%2F/, '/');

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttl),
    'X-Amz-SignedHeaders': 'content-type;host',
  });
  queryParams.sort();
  const canonicalQuery = queryParams.toString();
  const canonicalHeaders = `content-type:${params.contentType}\nhost:${parsed.host}\n`;
  const canonicalRequest = [
    'PUT',
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    'content-type;host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const hashReq = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, hashReq].join('\n');

  const hmac = (key: Buffer | string, data: string) =>
    crypto.createHmac('sha256', key).update(data).digest();

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmac(kSigning, stringToSign).toString('hex');

  const uploadUrl = `${parsed.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  const publicBase = (env.R2_PUBLIC_URL || '').trim().replace(/\/$/, '');
  const publicUrl = publicBase ? `${publicBase}/${cleanKey}` : null;

  return {
    configured: true,
    upload_url: uploadUrl,
    object_key: cleanKey,
    public_url: publicUrl,
    expires_in_seconds: ttl,
  };
}

/**
 * Server-side deterministic security validator for uploaded civic evidence images.
 * Enforces MIME allowlist, base64 sanity, byte-size bounds, magic-byte verification,
 * embedded script/polyglot rejection, metadata stripping, and a legacy 64-bit byte fingerprint.
 */
export function validateUploadedImage(
  rawBase64: string,
  declaredMime?: string
): ImageValidationOutcome {
  if (typeof rawBase64 !== 'string' || !rawBase64.trim()) {
    return {
      ok: false,
      error: 'Image payload is empty.',
      ruleId: 'RULE_IMAGE_EMPTY',
    };
  }

  let clean = rawBase64.trim();
  let prefixMime = declaredMime?.trim().toLowerCase();
  const dataUrlMatch = /^data:([a-z0-9.+/-]+);base64,(.+)$/i.exec(clean);
  if (dataUrlMatch) {
    prefixMime = dataUrlMatch[1].toLowerCase();
    clean = dataUrlMatch[2];
  }

  if (prefixMime && !(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(prefixMime)) {
    return {
      ok: false,
      error: `Unsupported image type "${prefixMime}". Only JPEG, PNG, and WebP photos are allowed (SVG/HTML/GIF blocked).`,
      ruleId: 'RULE_IMAGE_MIME_BLOCKED',
    };
  }

  const maxBase64Chars = Math.ceil((MAX_DECODED_IMAGE_BYTES * 4) / 3) + 16;
  if (clean.length > maxBase64Chars) {
    return {
      ok: false,
      error: `Image exceeds the 1.5 MB compressed server upload limit. Please compress or choose a smaller photo.`,
      ruleId: 'RULE_IMAGE_TOO_LARGE',
    };
  }

  const strippedB64 = clean.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(strippedB64)) {
    return {
      ok: false,
      error: 'Malformed base64 image payload.',
      ruleId: 'RULE_IMAGE_INVALID_BASE64',
    };
  }

  const buf = Buffer.from(strippedB64, 'base64');
  if (buf.length < MIN_DECODED_IMAGE_BYTES) {
    return {
      ok: false,
      error: 'Uploaded image is too small or corrupted.',
      ruleId: 'RULE_IMAGE_TOO_SMALL',
    };
  }
  if (buf.length > MAX_DECODED_IMAGE_BYTES) {
    return {
      ok: false,
      error: `Image size (${Math.round(buf.length / 1024)} KB) exceeds the 1.5 MB server security limit.`,
      ruleId: 'RULE_IMAGE_TOO_LARGE',
    };
  }

  const detectedMime = detectMagicMime(buf);
  if (!detectedMime) {
    return {
      ok: false,
      error:
        'Security check failed: file header does not match a valid JPEG, PNG, or WebP image (spoofed or unsupported file rejected).',
      ruleId: 'RULE_IMAGE_MAGIC_BYTES_MISMATCH',
    };
  }

  if (containsPolyglotScriptSignature(buf)) {
    return {
      ok: false,
      error:
        'Security check failed: embedded script/SVG markup detected inside image payload.',
      ruleId: 'RULE_IMAGE_POLYGLOT_BLOCKED',
    };
  }

  // Capture EXIF time & GPS claims privately BEFORE stripping metadata from shared copy
  const exifClaimPrivate = extractExifClaimBeforeStrip(buf, detectedMime);
  const { cleanBuffer, stripped: exifStripped } = stripExifMetadata(buf, detectedMime);
  if (!cleanBuffer.length) {
    return { ok: false, error: 'Malformed image metadata.', ruleId: 'RULE_IMAGE_INVALID_METADATA' };
  }
  // The stored complaint photo must pass the same size gate when reused as the baseline.
  if (cleanBuffer.length < MIN_DECODED_IMAGE_BYTES) {
    return { ok: false, error: 'Image too small after metadata removal. Choose a clearer photo.', ruleId: 'RULE_IMAGE_TOO_SMALL' };
  }
  const sha256 = crypto.createHash('sha256').update(cleanBuffer).digest('hex');
  const fp = computeImageFingerprints(cleanBuffer, detectedMime);

  return {
    ok: true,
    detectedMime,
    sizeBytes: cleanBuffer.length,
    sha256,
    phash: fp.dhash,
    cropHashes: fp.cropHashes,
    decodedPixels: fp.decodedPixels,
    exifClaimPrivate,
    exifStripped,
    cleanBase64: exifStripped ? cleanBuffer.toString('base64') : strippedB64,
  };
}

export function getImageEngineInfo(): {
  active_engine: '@napi-rs/image' | 'sharp' | 'zero-dep-binary-exif-phash';
  native_accel_available: boolean;
} {
  try {
    // Dynamic runtime check via global require if present under CJS/ESM without bundling hard dependency
    const req = (Function('return typeof require !== "undefined" ? require : null')() as
      | ((id: string) => unknown)
      | null);
    if (req) {
      try {
        req('@napi-rs/image');
        return { active_engine: '@napi-rs/image', native_accel_available: true };
      } catch {
        // Check sharp
      }
      try {
        req('sharp');
        return { active_engine: 'sharp', native_accel_available: true };
      } catch {
        // Fall through to zero-dep binary engine
      }
    }
  } catch {
    // Ignore probe errors
  }
  return {
    active_engine: 'zero-dep-binary-exif-phash',
    native_accel_available: false,
  };
}
