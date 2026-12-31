import sharp from 'sharp';
import exifr from 'exifr';
import type { Grievance } from '../../../Other_Files/shared/types';
import type { CompletionProof, Finding } from '../../../Other_Files/shared/workflow';
import { validateUploadedImage } from '../controlPlane/imageValidator.ts';
import { protectedCase } from './privacy.ts';
import { canonicalTaluka, talukaAliases } from './taluka.ts';

const exifOptions = {
  // exifr's date reviver assumes the server's local timezone and rolls over invalid dates.
  reviveValues: false,
  pick: [
    'DateTimeOriginal', 'OffsetTimeOriginal', 'CreateDate', 'OffsetTimeDigitized', 'ModifyDate', 'OffsetTime',
    'GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef',
  ],
};

function readClock(value: unknown, offset: unknown) {
  if (typeof value !== 'string') return;
  const parts = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)$/.exec(value);
  if (!parts || parts[1] === '0000') return;
  const iso = `${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}`;
  const wall = new Date(iso + 'Z');
  if (!Number.isFinite(+wall) || wall.toISOString().slice(0, 19) !== iso) return;
  if (offset == null || offset === '') return { time: wall, zoned: false };
  if (typeof offset !== 'string' || !/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(offset)) return;
  return { time: new Date(iso + offset), zoned: true };
}

function validDms(dms: unknown) {
  return Array.isArray(dms) && dms.length === 3 &&
    dms.every((n, i) => Number.isFinite(n) && n >= 0 && (i === 0 || n < 60));
}

// Sharp returns APP1's EXIF payload for JPEG and WebP, and bare TIFF for PNG.
// Keep coordinates and times transient: only comparison results go into a Finding.
async function captureMetadata(exif?: Buffer) {
  const tiff = exif?.toString('latin1', 0, 6) === 'Exif\0\0' ? exif.subarray(6) : exif;
  const meta = tiff && await exifr.parse(tiff, exifOptions).catch(() => null);
  const captured = readClock(meta?.DateTimeOriginal, meta?.OffsetTimeOriginal);
  const clock = captured ?? readClock(meta?.CreateDate, meta?.OffsetTimeDigitized) ??
    readClock(meta?.ModifyDate, meta?.OffsetTime);
  const gps = validDms(meta?.GPSLatitude) && validDms(meta?.GPSLongitude) &&
    ['N', 'S'].includes(meta.GPSLatitudeRef) && ['E', 'W'].includes(meta.GPSLongitudeRef) &&
    Number.isFinite(meta.latitude) && Number.isFinite(meta.longitude) &&
    Math.abs(meta.latitude) <= 90 && Math.abs(meta.longitude) <= 180 && (meta.latitude !== 0 || meta.longitude !== 0);
  return {
    time: clock?.time,
    zoned: clock?.zoned,
    captureTime: captured?.time,
    lat: gps ? meta.latitude as number : undefined,
    lon: gps ? meta.longitude as number : undefined,
  };
}

function near(a: bigint, b: bigint) {
  let difference = a ^ b;
  // Clear at most five differing bits, the existing 64-bit difference-hash tolerance.
  for (let i = 0; i < 5 && difference; i++) difference &= difference - 1n;
  return difference === 0n;
}

function gradient(hash: string) {
  // Flat or repetitive gradients (sky, walls, stripes) are poor evidence of reuse.
  if (!/^[a-f\d]{16}$/i.test(hash) || /^(..)\1{7}$/i.test(hash)) return;
  const bits = BigInt('0x' + hash);
  if (!near(bits, 0n) && !near(bits, 0xffffffffffffffffn)) return bits;
}

// Keep the original full-image hash first for the intake cache. The second full
// hash and the regions ignore one grey level of noise from resizing/re-encoding.
const fullHashCount = 2;

export async function describePhoto(input: string) {
  const checked = validateUploadedImage(input);
  if (!checked.ok) throw Error(checked.error);
  const raw = Buffer.from(input.split(',').at(-1)!, 'base64');
  const image = sharp(raw, { limitInputPixels: 20_000_000, failOn: 'warning' })
    .rotate()
    .flatten({ background: 'white' });
  const { exif, width, height } = await image.metadata();
  const meta = await captureMetadata(exif);
  const data = await image.clone()
    .resize(144, 128, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  const hashes: string[] = [];
  for (const [left, top, step, tolerance = 1] of [
    [0, 0, 16, 0],
    [0, 0, 16],
    // Three-quarter centre and corners, a narrow trim, then half-size crops.
    [18, 16, 12],
    [0, 0, 12],
    [36, 0, 12],
    [0, 32, 12],
    [36, 32, 12],
    [9, 8, 14],
    [36, 32, 8],
    [0, 0, 8],
    [72, 0, 8],
    [0, 64, 8],
    [72, 64, 8],
  ]) {
    let bits = 0n;
    for (let y = 0; y < 8; y++) {
      let previous = 0;
      for (let x = 0; x < 9; x++) {
        let sum = 0;
        for (let j = 0; j < step; j++)
          for (let i = 0; i < step; i++) sum += data[(top + y * step + j) * 144 + left + x * step + i];
        if (x) bits = (bits << 1n) | BigInt(sum - previous > tolerance * step * step);
        previous = sum;
      }
    }
    hashes.push(bits.toString(16).padStart(16, '0'));
  }
  let edges = 0;
  for (let i = 1; i < data.length; i++) {
    if (i % 144) edges += Math.abs(data[i] - data[i - 1]);
    if (i >= 144) edges += Math.abs(data[i] - data[i - 144]);
  }
  const preview = await image
    .resize(360, 300, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 72 })
    .toBuffer();
  return {
    hashes,
    preview: `data:image/jpeg;base64,${preview.toString('base64')}`,
    data,
    sha: checked.sha256,
    lowDetail: edges / (2 * data.length) < 3 || hashes.slice(0, fullHashCount).every((h) => gradient(h) == null),
    lowResolution: Math.min(width, height) < 120 || Math.max(width, height) < 160,
    ...meta,
  };
}

// Completion proof is a small, metadata-free receipt. It cannot satisfy a
// before/after policy or take the place of a supervisor's assessment.
export async function sanitizeCompletionProof(
  input: string,
  mime: string | undefined,
  uploadedBy: string,
  uploadedAt: string,
): Promise<CompletionProof> {
  const checked = validateUploadedImage(input, mime);
  if (!checked.ok) throw Error(checked.error);
  const cleanRaw = Buffer.from(checked.cleanBase64, 'base64');
  const preview = await sharp(cleanRaw, { limitInputPixels: 20_000_000, failOn: 'warning' })
    .rotate()
    .flatten({ background: 'white' })
    .resize(480, 400, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 76 })
    .toBuffer()
    .catch(() => {
      throw Error('Use a readable JPEG, PNG, or WebP proof photo within the 1.5 MB limit.');
    });
  return {
    preview: `data:image/jpeg;base64,${preview.toString('base64')}`,
    uploadedAt,
    uploadedBy,
    sha256: checked.sha256,
    mimeType: 'image/jpeg',
    sizeBytes: preview.length,
  };
}

type Photo = Awaited<ReturnType<typeof describePhoto>>;
type PhotoFinding = Finding & Required<Pick<Finding, 'verdict' | 'requires_human_review'>>;

function fingerprints(p: Photo) {
  return p.lowDetail ? [p.sha] : [p.sha, ...p.hashes];
}

class PhotoIndex {
  private readonly exact = new Set<string>();
  private readonly full = new Set<bigint>();
  private readonly regions = new Set<bigint>();

  add(hashes: readonly string[] = []) {
    // Each new photo starts with its cleaned SHA-256. Older findings contain
    // only unlabelled dHashes, so retain their original any-region lookup.
    let remainingFull = hashes.length;
    for (const h of hashes) {
      if (typeof h !== 'string') continue;
      if (/^[a-f\d]{64}$/i.test(h)) {
        this.exact.add(h.toLowerCase());
        remainingFull = fullHashCount;
        continue;
      }
      const target = remainingFull-- > 0 ? this.full : this.regions;
      const bits = gradient(h);
      if (bits != null) target.add(bits);
    }
    return this;
  }

  matches(photo: Photo) {
    if (this.exact.has(photo.sha)) return true;
    if (photo.lowDetail) return false;
    // Either photo may be the crop. A shared corner alone can just be an unchanged background.
    for (const [i, hash] of photo.hashes.entries()) {
      const bits = gradient(hash);
      if (bits == null) continue;
      for (const h of this.full) if (near(bits, h)) return true;
      if (i < fullHashCount) {
        for (const h of this.regions) if (near(bits, h)) return true;
      }
    }
    return false;
  }
}

// Use durable case summaries. The store caches only a small window of full citizen uploads.
export function photoArchive(
  current: Grievance,
  cases: Iterable<Grievance>,
  canRead: (g: Grievance) => boolean,
) {
  const archive = { history: new PhotoIndex(), field: new PhotoIndex(), citizen: new PhotoIndex() };
  function addFindings(target: PhotoIndex, g: Grievance) {
    if (g.workflow?.finding) target.add(g.workflow.finding.hashes);
    for (const f of g.workflow?.priorFindings ?? []) target.add(f.hashes);
  }
  addFindings(archive.history, current);
  if (protectedCase(current)) return archive;
  for (const g of cases) {
    if (g.id === current.id || protectedCase(g) || !canRead(g)) continue;
    addFindings(archive.field, g);
    const photo = g.evidence_photo_meta;
    if (photo) {
      // Older citizen uploads have only a SHA-256.
      archive.citizen.add([photo.sha256, ...(photo.hashes ?? [])]);
    }
  }
  return archive;
}

function compareTimes(a: Photo, b: Photo, source: Photo | undefined, submitted: string, now: string, report: Finding) {
  const { matched, suspicious, uncertain } = report;
  if (!a.captureTime || !b.captureTime) {
    const fallback = (a.time && !a.captureTime) || (b.time && !b.captureTime);
    const missing = a.captureTime ? 'After' : b.captureTime ? 'Before' : 'both photos';
    const detail = fallback ? ' (edit or digitization date only)' : '';
    uncertain.push(`Capture time unavailable for ${missing}${detail}; request dated evidence`);
  }
  if (!b.captureTime) return;
  // Even if Before lacks a timestamp, After can still contradict the case timeline.
  // Without an offset, allow for the full range of local clocks before flagging a discrepancy.
  const margin = (p: Photo) => p.zoned ? 0 : 14 * 3_600_000;
  const after = +b.captureTime, filed = Date.parse(submitted), checked = Date.parse(now);
  // DateTimeOriginal records whole seconds. Do not infer order from server milliseconds.
  const earliest = after - margin(b), latest = after + margin(b) + 999;
  if (latest < filed) suspicious.push('After photo predates the complaint');
  else if (earliest > checked) suspicious.push('After photo reports a future capture time');
  else if (!(earliest >= filed && latest <= checked))
    uncertain.push('Check the capture time and timezone against the complaint timeline');
  else matched.push('After photo time falls within the complaint timeline');
  function sequence(first: Photo, label: string) {
    if (!first.captureTime) return;
    if (latest < +first.captureTime - margin(first)) suspicious.push(`After photo predates the ${label} photo`);
    else if (earliest <= +first.captureTime + margin(first) + 999)
      uncertain.push(`Capture times do not establish the order of the ${label} and after photos`);
    else matched.push(`Reported capture sequence consistent for the ${label} and after photos`);
  }
  sequence(a, 'before');
  if (source && source !== a) sequence(source, 'complaint');
}

function hasLocation(p?: Photo): p is Photo & { lat: number; lon: number } {
  return p?.lat != null && p.lon != null;
}

// Inject the existing coarse resolver so local evidence checks need no provider clients.
type LocationCheck = { taluka: string; resolve: (lat: number, lon: number) => string | null };

function compareLocations(a: Photo, b: Photo, source: Photo | undefined, site: LocationCheck | undefined, report: Finding) {
  const { matched, suspicious, uncertain } = report;
  function compare(first: Photo, second: Photo, label: string) {
    if (!hasLocation(first) || !hasLocation(second)) return;
    const rad = Math.PI / 180;
    const h = Math.sin((first.lat - second.lat) * rad / 2) ** 2 +
      Math.cos(first.lat * rad) * Math.cos(second.lat * rad) * Math.sin((first.lon - second.lon) * rad / 2) ** 2;
    if (2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))) > 250)
      suspicious.push(`${label} locations over 250 m apart`);
    else matched.push(`${label} locations within 250 m`);
  }
  if (!hasLocation(a) || !hasLocation(b)) uncertain.push('Before and after GPS comparison unavailable; confirm the site');
  compare(a, b, 'Before and after');
  if (source && source !== a) {
    compare(source, a, 'Complaint and before');
    compare(source, b, 'Complaint and after');
  }
  if (!site) return;
  const tagged = hasLocation(b) ? b : hasLocation(a) ? a : source;
  if (!hasLocation(tagged)) return;
  const label = tagged === b ? 'After' : tagged === a ? 'Before' : 'Complaint';
  const expected = canonicalTaluka(site.taluka);
  const reported = canonicalTaluka(site.resolve(tagged.lat, tagged.lon) ?? '');
  if (![expected, reported].every((place) => talukaAliases.some(([name]) => name === place)))
    uncertain.push('Cannot establish the complaint taluka from the photo location; verify the site');
  else if (reported !== expected) suspicious.push(`${label} photo GPS suggests a different taluka from the complaint`);
  else matched.push(`${label} photo GPS consistent with the complaint taluka`);
}

export async function comparePhotos(
  before: string | undefined,
  after: string,
  archive: string[] | ReturnType<typeof photoArchive>,
  submitted: string,
  now: string,
  original?: string,
  site?: LocationCheck,
): Promise<PhotoFinding> {
  const source = original === undefined ? undefined : await describePhoto(original);
  const a = before === undefined ? source : await describePhoto(before);
  if (!a) throw Error('Add a before photograph or supply the complaint photo');
  const b = await describePhoto(after);
  const beforeHashes = fingerprints(a);
  const baseline = new PhotoIndex().add(beforeHashes);
  const report: Finding = { matched: [], suspicious: [], uncertain: [], hashes: [...beforeHashes, ...fingerprints(b)] };
  const { matched, suspicious, uncertain } = report;
  report.previews = [a.preview, b.preview];
  if (source === a) matched.push('Complaint photo used as the before image');
  else if (source) {
    const originalPhoto = new PhotoIndex().add(fingerprints(source));
    report.previews.unshift(source.preview);
    if (originalPhoto.matches(a)) matched.push('Before image resembles the complaint photo');
    else uncertain.push('Check before image against original complaint photo');
    if (originalPhoto.matches(b))
      suspicious.push('After image resembles the original complaint photo; check for reuse or cropping');
  }
  const changes = [0, 0, 0];
  for (let i = 0; i < a.data.length; i++) {
    if (Math.abs(a.data[i] - b.data[i]) > 32) changes[Math.floor(3 * i / a.data.length)]++;
  }
  const total = changes.reduce((n, value) => n + value, 0);
  const changed = total / a.data.length;
  const peak = Math.max(...changes);
  const area = ['upper', 'middle', 'lower'][changes.indexOf(peak)];
  const where = changed >= 0.01 && peak > total / 2 ? `, most in the ${area} third` : '';
  matched.push(
    `${Math.round(changed * 100)}% of sample pixels changed in brightness${where}; lighting and angle can affect this. ` +
    'Verify the repair before signing off.',
  );
  if (changed > 0.7) uncertain.push('Substantial scene change; check camera position');
  if (a.sha === b.sha) suspicious.push('Identical before and after images');
  else if (baseline.matches(b)) suspicious.push('Before and after share a near-identical region; check for reuse or cropping');
  else if (changed < 0.01) uncertain.push('Little visible change; request a closer view of the work');

  const history = Array.isArray(archive) ? new PhotoIndex().add(archive) : archive.history;
  if (history.matches(b))
    suspicious.push('After image resembles archived evidence; check for reuse or cropping');
  if (!Array.isArray(archive)) {
    for (const [label, photo] of [['Before', a], ['After', b]] as const) {
      if (archive.citizen.matches(photo))
        suspicious.push(`${label} image resembles archived citizen evidence on another case; check for reuse or cropping`);
      else if (archive.field.matches(photo))
        suspicious.push(`${label} image resembles archived field evidence on another case; check for reuse or cropping`);
    }
  }
  if ([a, b, source].some((p) => p?.lowDetail || p?.lowResolution))
    uncertain.push('Limited image detail or resolution; request a clearer photo');
  compareTimes(a, b, source, submitted, now, report);
  compareLocations(a, b, source, site, report);
  return {
    ...report,
    reviewed: false,
    requires_human_review: true,
    verdict: suspicious.length ? 'SUSPICIOUS_HUMAN_REVIEW_REQUIRED'
      : uncertain.length ? 'NEEDS_MORE_EVIDENCE' : 'PLAUSIBLE_NEEDS_OFFICER_SIGN_OFF',
  };
}
