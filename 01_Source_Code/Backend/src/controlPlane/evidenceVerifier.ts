import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type {
  EvidenceCheckItem,
  EvidenceMode,
  EvidencePhotoRecord,
  EvidenceVerificationSummary,
  ExifClaim,
  Grievance,
} from '../../../Other_Files/shared/types.ts';

// Approximate center coordinates for Nanded's 16 talukas for advisory GPS claim distance checks
export const NANDED_TALUKA_COORDS: Record<string, [number, number]> = {
  nanded: [19.1383, 77.3210],
  ardhapur: [19.2775, 77.3752],
  mudkhed: [19.1672, 77.5150],
  bhokar: [19.2165, 77.6695],
  biloli: [18.7712, 77.7248],
  degloor: [18.5477, 77.5750],
  kandhar: [18.8842, 77.2044],
  loha: [18.9539, 77.0947],
  naigaon: [18.8763, 77.5236],
  hadgaon: [19.4930, 77.6745],
  kinwat: [19.6224, 78.2036],
  mahur: [19.8323, 77.9163],
  dharmabad: [18.8981, 77.8569],
  umri: [19.0488, 77.6946],
  himayatnagar: [19.4063, 77.8780],
  mukhed: [18.7054, 77.3672],
};

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function readU16(buf: Buffer, off: number, le: boolean): number {
  return le ? buf.readUInt16LE(off) : buf.readUInt16BE(off);
}
function readU32(buf: Buffer, off: number, le: boolean): number {
  return le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
}

function readRational(buf: Buffer, off: number, le: boolean): number {
  if (off + 8 > buf.length) return 0;
  const num = readU32(buf, off, le);
  const den = readU32(buf, off + 4, le);
  return den === 0 ? 0 : num / den;
}

function parseExifDateString(raw: string): string | null {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/**
 * Extracts EXIF capture timestamp and GPS coordinates from a raw JPEG/PNG buffer
 * BEFORE metadata stripping. Treated strictly as an unverified claim (metadata can be edited).
 */
export function extractExifClaimBeforeStrip(buf: Buffer, mime: string): ExifClaim {
  const empty: ExifClaim = {
    captured_at: null,
    gps_lat: null,
    gps_lng: null,
    gps_claim_status: 'MISSING',
    time_claim_status: 'MISSING',
  };

  let tiff: Buffer | null = null;
  if (mime === 'image/jpeg' && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 4 < buf.length) {
      if (buf[off] !== 0xff) break;
      const marker = buf[off + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const segLen = buf.readUInt16BE(off + 2);
      if (segLen < 2 || off + 2 + segLen > buf.length) break;
      if (marker === 0xe1 && segLen > 8) {
        const header = buf.subarray(off + 4, off + 10).toString('ascii');
        if (header.startsWith('Exif\0\0')) {
          tiff = buf.subarray(off + 10, off + 2 + segLen);
          break;
        }
      }
      off += 2 + segLen;
    }
  } else if (mime === 'image/png' && buf.length >= 8) {
    let off = 8;
    while (off + 8 <= buf.length) {
      const length = buf.readUInt32BE(off);
      const type = buf.subarray(off + 4, off + 8).toString('ascii');
      if (off + 12 + length > buf.length) break;
      if (type === 'eXIf') {
        tiff = buf.subarray(off + 8, off + 8 + length);
        break;
      }
      if (type === 'tEXt' || type === 'iTXt') {
        const txt = buf.subarray(off + 8, off + 8 + length).toString('latin1');
        const dateM = /(\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2})/.exec(txt);
        if (dateM && !empty.captured_at) {
          empty.captured_at = parseExifDateString(dateM[1]);
          if (empty.captured_at) empty.time_claim_status = 'PRESENT_UNVERIFIED_CLAIM';
        }
        const gpsM = /GPS[:=]\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i.exec(txt);
        if (gpsM) {
          empty.gps_lat = Number(gpsM[1]);
          empty.gps_lng = Number(gpsM[2]);
          empty.gps_claim_status = 'PRESENT_UNVERIFIED_CLAIM';
        }
      }
      off += 12 + length;
      if (type === 'IEND') break;
    }
  }

  if (!tiff || tiff.length < 8) return empty;
  const byteOrder = tiff.subarray(0, 2).toString('ascii');
  const le = byteOrder === 'II';
  if (!le && byteOrder !== 'MM') return empty;

  const firstIfd = readU32(tiff, 4, le);
  const parseIfd = (ifdOff: number): { exifOff?: number; gpsOff?: number } => {
    if (ifdOff + 2 > tiff!.length) return {};
    const count = readU16(tiff!, ifdOff, le);
    const out: { exifOff?: number; gpsOff?: number } = {};
    for (let i = 0; i < count; i++) {
      const entry = ifdOff + 2 + i * 12;
      if (entry + 12 > tiff!.length) break;
      const tag = readU16(tiff!, entry, le);
      const valCount = readU32(tiff!, entry + 4, le);
      const valOff = readU32(tiff!, entry + 8, le);
      if (tag === 0x0132 || tag === 0x9003) {
        if (valCount >= 19 && valOff + 19 <= tiff!.length) {
          const str = tiff!.subarray(valOff, valOff + 19).toString('ascii');
          const parsed = parseExifDateString(str);
          if (parsed) {
            empty.captured_at = parsed;
            empty.time_claim_status = 'PRESENT_UNVERIFIED_CLAIM';
          }
        }
      } else if (tag === 0x8769) {
        out.exifOff = valOff;
      } else if (tag === 0x8825) {
        out.gpsOff = valOff;
      }
    }
    return out;
  };

  const main = parseIfd(firstIfd);
  if (main.exifOff) parseIfd(main.exifOff);

  if (main.gpsOff && main.gpsOff + 2 <= tiff.length) {
    const count = readU16(tiff, main.gpsOff, le);
    let latRef = 'N';
    let lngRef = 'E';
    let lat: number | null = null;
    let lng: number | null = null;
    for (let i = 0; i < count; i++) {
      const entry = main.gpsOff + 2 + i * 12;
      if (entry + 12 > tiff.length) break;
      const tag = readU16(tiff, entry, le);
      const valOff = readU32(tiff, entry + 8, le);
      if (tag === 1) {
        latRef = String.fromCharCode(tiff[entry + 8] || 78);
      } else if (tag === 3) {
        lngRef = String.fromCharCode(tiff[entry + 8] || 69);
      } else if (tag === 2 && valOff + 24 <= tiff.length) {
        lat =
          readRational(tiff, valOff, le) +
          readRational(tiff, valOff + 8, le) / 60 +
          readRational(tiff, valOff + 16, le) / 3600;
      } else if (tag === 4 && valOff + 24 <= tiff.length) {
        lng =
          readRational(tiff, valOff, le) +
          readRational(tiff, valOff + 8, le) / 60 +
          readRational(tiff, valOff + 16, le) / 3600;
      }
    }
    if (lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng)) {
      empty.gps_lat = Number((latRef === 'S' ? -lat : lat).toFixed(6));
      empty.gps_lng = Number((lngRef === 'W' ? -lng : lng).toFixed(6));
      empty.gps_claim_status = 'PRESENT_UNVERIFIED_CLAIM';
    }
  }

  return empty;
}

interface DecodedGrayImage {
  width: number;
  height: number;
  gray: Uint8Array;
  decodedPixels: boolean;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure-TS zero-dependency PNG pixel decoder (supports 8-bit grayscale, RGB, RGBA).
 * Allows exact decoded-pixel dHash & crop matching without requiring native `sharp`.
 */
export function decodePngToGrayscale(buf: Buffer): DecodedGrayImage | null {
  if (
    buf.length < 24 ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
  const idatChunks: Buffer[] = [];
  let off = 8;

  while (off + 8 <= buf.length) {
    const length = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    if (off + 12 + length > buf.length) break;
    const data = buf.subarray(off + 8, off + 8 + length);
    if (type === 'IHDR' && data.length >= 13) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + length;
  }

  if (width <= 0 || height <= 0 || width > 4096 || height > 4096 || bitDepth !== 8 || idatChunks.length === 0) {
    return null;
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (bpp === 0) return null;

  let raw: Buffer;
  try {
    raw = zlib.inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }

  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowIn + x];
      const left = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const up = y > 0 ? recon[rowOut - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[rowOut - stride + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + left) & 0xff;
      else if (filter === 2) val = (byte + up) & 0xff;
      else if (filter === 3) val = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(left, up, upLeft)) & 0xff;
      recon[rowOut + x] = val;
    }
  }

  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * stride;
    for (let x = 0; x < width; x++) {
      const p = rowOut + x * bpp;
      if (bpp === 1 || bpp === 2) {
        gray[y * width + x] = recon[p];
      } else {
        gray[y * width + x] = Math.round(0.299 * recon[p] + 0.587 * recon[p + 1] + 0.114 * recon[p + 2]);
      }
    }
  }
  return { width, height, gray, decodedPixels: true };
}

/**
 * Computes a 64-bit difference hash (dHash) over a rectangular region of decoded grayscale pixels.
 */
function computeRegionDhash(
  img: DecodedGrayImage,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): string {
  const cols = 9;
  const rows = 8;
  const grid: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor(rx + (c * rw) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(rx + ((c + 1) * rw) / cols));
      const y0 = Math.floor(ry + (r * rh) / rows);
      const y1 = Math.max(y0 + 1, Math.floor(ry + ((r + 1) * rh) / rows));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < Math.min(img.height, y1); y++) {
        for (let x = x0; x < Math.min(img.width, x1); x++) {
          sum += img.gray[y * img.width + x];
          count += 1;
        }
      }
      grid.push(count > 0 ? sum / count : 0);
    }
  }
  let hi = 0;
  let lo = 0;
  let bit = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const diff = grid[r * cols + c] > grid[r * cols + c + 1];
      if (diff) {
        if (bit < 32) hi |= 1 << bit;
        else lo |= 1 << (bit - 32);
      }
      bit += 1;
    }
  }
  return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0');
}

/**
 * Fallback deterministic luminance-block dHash for non-PNG payloads where a raw JPEG/WebP
 * decoder isn't bundled in Node. Still computes a stable 64-bit gradient hash over entropy blocks.
 */
function computeCompressedScanDhash(buf: Buffer): string {
  // Skip header/EXIF markers by focusing on scan payload region
  const start = Math.min(buf.length - 1, Math.max(0, Math.floor(buf.length * 0.15)));
  const end = Math.max(start + 1, Math.floor(buf.length * 0.92));
  const len = end - start;
  const grid: number[] = [];
  for (let i = 0; i < 72; i++) {
    const a = start + Math.floor((i * len) / 72);
    const b = start + Math.max(a - start + 1, Math.floor(((i + 1) * len) / 72));
    let sum = 0;
    let cnt = 0;
    const step = Math.max(1, Math.floor((b - a) / 8));
    for (let k = a; k < Math.min(buf.length, b); k += step) {
      sum += buf[k];
      cnt += 1;
    }
    grid.push(cnt > 0 ? sum / cnt : 0);
  }
  let hi = 0;
  let lo = 0;
  let bit = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (grid[r * 9 + c] > grid[r * 9 + c + 1]) {
        if (bit < 32) hi |= 1 << bit;
        else lo |= 1 << (bit - 32);
      }
      bit += 1;
    }
  }
  return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0');
}

export function computeImageFingerprints(
  buf: Buffer,
  mime: string,
  overrideGray?: DecodedGrayImage
): { dhash: string; cropHashes: string[]; decodedPixels: boolean } {
  const decoded = overrideGray ?? (mime === 'image/png' ? decodePngToGrayscale(buf) : null);
  if (decoded && decoded.width >= 9 && decoded.height >= 8) {
    const { width: w, height: h } = decoded;
    const dhash = computeRegionDhash(decoded, 0, 0, w, h);
    const cropHashes = [
      // Center 60% crop
      computeRegionDhash(decoded, Math.floor(w * 0.2), Math.floor(h * 0.2), Math.floor(w * 0.6), Math.floor(h * 0.6)),
      // Top-left 65% crop
      computeRegionDhash(decoded, 0, 0, Math.floor(w * 0.65), Math.floor(h * 0.65)),
      // Top-right 65% crop
      computeRegionDhash(decoded, Math.floor(w * 0.35), 0, Math.floor(w * 0.65), Math.floor(h * 0.65)),
      // Bottom-left 65% crop
      computeRegionDhash(decoded, 0, Math.floor(h * 0.35), Math.floor(w * 0.65), Math.floor(h * 0.65)),
      // Bottom-right 65% crop
      computeRegionDhash(decoded, Math.floor(w * 0.35), Math.floor(h * 0.35), Math.floor(w * 0.65), Math.floor(h * 0.65)),
    ];
    return { dhash, cropHashes, decodedPixels: true };
  }
  const dhash = computeCompressedScanDhash(buf);
  return { dhash, cropHashes: [dhash], decodedPixels: false };
}

export function hammingDistanceHex64(a: string, b: string): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let dist = 0;
  for (let i = 0; i < 16; i += 4) {
    let x = (parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16)) & 0xffff;
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

export function verifyRepairEvidence(params: {
  grievance: Grievance;
  evidenceMode: EvidenceMode;
  before?: {
    sha256: string;
    dhash: string;
    cropHashes: string[];
    exif: ExifClaim;
    decodedPixels: boolean;
    sizeBytes: number;
  };
  after?: {
    sha256: string;
    dhash: string;
    cropHashes: string[];
    exif: ExifClaim;
    decodedPixels: boolean;
    sizeBytes: number;
  };
  officerWorkNote?: string;
  priorPhotos: EvidencePhotoRecord[];
  nowIso: string;
}): EvidenceVerificationSummary {
  const { grievance, evidenceMode, before, after, officerWorkNote, priorPhotos, nowIso } = params;
  const matched: EvidenceCheckItem[] = [];
  const suspicious: EvidenceCheckItem[] = [];
  const uncertain: EvidenceCheckItem[] = [];
  let requestMoreEvidence = false;
  let matchedPriorId: string | null = null;
  let cropMatchRegion: string | null = null;
  let minHamming: number | null = null;
  let maxDistanceKm: number | null = null;
  let timeNote: string | null = null;

  // 1. Check evidence_mode requirement
  if (evidenceMode === 'officer_note') {
    if (officerWorkNote && officerWorkNote.trim().length >= 10) {
      matched.push({
        check: 'Officer work note',
        bucket: 'MATCHED',
        summary: 'Work note provided under active officer_note policy.',
      });
    } else {
      uncertain.push({
        check: 'Officer work note',
        bucket: 'UNCERTAIN',
        summary: 'Officer work note is missing or too brief — request more evidence.',
      });
      requestMoreEvidence = true;
    }
  }

  // 2. Compare after photo against before photo (identical repair photo = suspicious!)
  if (before && after) {
    if (before.sha256 === after.sha256) {
      suspicious.push({
        check: 'Before/After exact copy',
        bucket: 'SUSPICIOUS',
        summary: 'After photo is byte-identical (SHA-256) to the before photo.',
        detail: `sha256=${after.sha256.slice(0, 12)}...`,
      });
    } else {
      const dist = hammingDistanceHex64(before.dhash, after.dhash);
      minHamming = dist;
      if (dist <= 6) {
        suspicious.push({
          check: 'Before/After visual similarity',
          bucket: 'SUSPICIOUS',
          summary: `After photo is a near-copy of the before photo (dHash distance ${dist}/64).`,
        });
      } else {
        matched.push({
          check: 'Before/After visual change',
          bucket: 'MATCHED',
          summary: `Visual difference detected between before and after photos (dHash distance ${dist}/64).`,
        });
      }
    }
  } else if (evidenceMode === 'before_after') {
    uncertain.push({
      check: 'Paired photos',
      bucket: 'UNCERTAIN',
      summary: 'Active policy requires both before and after photos — request more evidence.',
    });
    requestMoreEvidence = true;
  }

  // 3. Check against prior stored photos for exact reuse, near-copy, or cropped copy
  const checkAgainstPrior = (label: string, photo: NonNullable<typeof after>) => {
    for (const prior of priorPhotos) {
      if (prior.grievance_id === grievance.id) continue;
      if (prior.sha256 === photo.sha256) {
        matchedPriorId = prior.grievance_id;
        suspicious.push({
          check: `${label} exact reuse`,
          bucket: 'SUSPICIOUS',
          summary: `${label} matches an exact prior photo from ${prior.grievance_id} (SHA-256).`,
        });
        return;
      }
      if (prior.dhash) {
        const d = hammingDistanceHex64(prior.dhash, photo.dhash);
        if (minHamming === null || d < minHamming) minHamming = d;
        if (d <= 8) {
          matchedPriorId = prior.grievance_id;
          suspicious.push({
            check: `${label} near-copy reuse`,
            bucket: 'SUSPICIOUS',
            summary: `${label} is visually similar to prior photo from ${prior.grievance_id} (dHash distance ${d}/64).`,
          });
          return;
        }
      }
      // Sub-region crop matching: compare submitted photo dHash against stored crop sub-regions
      const priorCrops = prior.crop_hashes ?? [];
      const regionNames = ['center', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
      for (let i = 0; i < priorCrops.length; i++) {
        const cd = hammingDistanceHex64(priorCrops[i], photo.dhash);
        if (cd <= 6) {
          matchedPriorId = prior.grievance_id;
          cropMatchRegion = regionNames[i] ?? `region-${i}`;
          suspicious.push({
            check: `${label} cropped reuse`,
            bucket: 'SUSPICIOUS',
            summary: `${label} matches the ${cropMatchRegion} crop of a prior photo from ${prior.grievance_id} (distance ${cd}/64).`,
          });
          return;
        }
      }
    }
    matched.push({
      check: `${label} archive check`,
      bucket: 'MATCHED',
      summary: `No exact, near-copy, or cropped match found across ${priorPhotos.length} prior photo(s).`,
    });
  };

  if (after) checkAgainstPrior('After photo', after);
  else if (before) checkAgainstPrior('Before photo', before);

  // 4. Inspect EXIF capture timestamp claim (missing = request more evidence, NEVER "fraud")
  const primaryExif = after?.exif ?? before?.exif;
  if (primaryExif) {
    if (primaryExif.captured_at) {
      const capMs = Date.parse(primaryExif.captured_at);
      const subMs = Date.parse(grievance.submitted_at);
      if (!Number.isNaN(capMs) && !Number.isNaN(subMs) && capMs < subMs - 60_000) {
        timeNote = `Claimed photo time (${primaryExif.captured_at.slice(0, 16)}) is earlier than complaint submission (${grievance.submitted_at.slice(0, 16)}).`;
        suspicious.push({
          check: 'Photo timestamp claim',
          bucket: 'SUSPICIOUS',
          summary: `${timeNote} (EXIF can be edited; treated as claim for human review.)`,
        });
      } else {
        timeNote = `Claimed photo time (${primaryExif.captured_at.slice(0, 16)}) is after complaint submission.`;
        matched.push({
          check: 'Photo timestamp claim',
          bucket: 'MATCHED',
          summary: `${timeNote} (Unverified EXIF claim.)`,
        });
      }
    } else {
      timeNote = 'No EXIF capture timestamp present.';
      uncertain.push({
        check: 'Photo timestamp claim',
        bucket: 'UNCERTAIN',
        summary: 'Missing timestamp — request more evidence (does not prove fraud).',
      });
      requestMoreEvidence = true;
    }

    // 5. Inspect EXIF GPS distance from reported taluka (missing = request more evidence)
    if (primaryExif.gps_lat !== null && primaryExif.gps_lng !== null) {
      const coords = NANDED_TALUKA_COORDS[grievance.taluka.trim().toLowerCase()];
      if (coords) {
        const km = haversineKm(primaryExif.gps_lat, primaryExif.gps_lng, coords[0], coords[1]);
        maxDistanceKm = Number(km.toFixed(1));
        if (km > 20) {
          suspicious.push({
            check: 'Photo GPS claim vs taluka',
            bucket: 'SUSPICIOUS',
            summary: `Claimed GPS is ~${maxDistanceKm} km from ${grievance.taluka} center (EXIF can be edited; needs human check).`,
          });
        } else {
          matched.push({
            check: 'Photo GPS claim vs taluka',
            bucket: 'MATCHED',
            summary: `Claimed GPS is within ${maxDistanceKm} km of ${grievance.taluka}.`,
          });
        }
      }
    } else {
      uncertain.push({
        check: 'Photo GPS claim',
        bucket: 'UNCERTAIN',
        summary: 'Missing GPS metadata — request more evidence (does not prove fraud).',
      });
      requestMoreEvidence = true;
    }
  }

  // Blurry / very tiny image -> request clearer evidence, never "fraud"
  if (after && after.sizeBytes < 600 && !after.decodedPixels) {
    uncertain.push({
      check: 'Image clarity',
      bucket: 'UNCERTAIN',
      summary: 'Submitted image is very low resolution — request a clearer photo.',
    });
    requestMoreEvidence = true;
  }

  return {
    grievance_id: grievance.id,
    evidence_mode: evidenceMode,
    checked_at: nowIso,
    matched,
    suspicious,
    uncertain,
    requires_human_review: suspicious.length > 0 || uncertain.length > 0,
    request_more_evidence: requestMoreEvidence,
    ai_advisory_only: true,
    before_sha256: before?.sha256 ?? null,
    after_sha256: after?.sha256 ?? null,
    before_dhash: before?.dhash ?? null,
    after_dhash: after?.dhash ?? null,
    min_hamming_distance: minHamming,
    matched_prior_grievance_id: matchedPriorId,
    crop_match_region: cropMatchRegion,
    location_distance_km: maxDistanceKm,
    time_check_note: timeNote,
  };
}
