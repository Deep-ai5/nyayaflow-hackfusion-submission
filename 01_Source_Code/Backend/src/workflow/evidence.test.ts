import assert from 'node:assert/strict';
import test from 'node:test';
import sharp, { type Exif } from 'sharp';
import type { Grievance } from '../../../Other_Files/shared/types';
import { validateUploadedImage } from '../controlPlane/imageValidator.ts';
import { blockers, workflow } from './cases.ts';
import { comparePhotos, describePhoto, photoArchive } from './evidence.ts';
import { caseView } from './privacy.ts';

const filed = '2026-05-14T05:00:00Z', now = '2026-05-15T08:00:00Z';
const morning = '2026:05:14 09:30:11', afternoon = '2026:05:14 13:15:30';
const canRead = () => true;
const gps = {
  GPSLatitudeRef: 'N', GPSLatitude: '19/1 10/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '77/1 18/1 0/1',
};
const tags = (time: string) => ({
  IFD0: { Artist: 'PrivateCameraOwner' },
  IFD2: { DateTimeOriginal: time, OffsetTimeOriginal: '+05:30' },
  IFD3: gps,
});

// A textured road with a dark patch in the middle. The two photos share their surroundings.
async function road(repaired: boolean, exif?: Exif) {
  const width = 288, height = 256;
  const data = Buffer.alloc(width * height);
  for (let i = 0; i < data.length; i++) {
    const x = i % width, y = Math.floor(i / width);
    const hole = !repaired && x > 52 && x < 236 && y > 68 && y < 187;
    const surface = 95 + (Math.floor(x / 25) * 31 + Math.floor(y / 27) * 43) % 74;
    data[i] = (x * 31 + y * 7) % 30 + (hole ? 26 : surface);
  }
  const image = sharp(data, { raw: { width, height, channels: 1 } });
  if (exif) image.withExif(exif);
  return (await image.jpeg({ quality: 91 }).toBuffer()).toString('base64');
}

async function crop(input: string, left: number, top: number, width: number, height: number) {
  const image = sharp(Buffer.from(input, 'base64')).extract({ left, top, width, height });
  return (await image.resize(300, 200, { fit: 'fill' }).jpeg({ quality: 77 }).toBuffer()).toString('base64');
}

function ticket(id: string) {
  const g = { id, category_id: 'C001', policy_decision: 'ALLOW', taluka: 'नांदेड', due_at: now } as Grievance;
  workflow(g).mode = 'before_after';
  return g;
}

test('plausible repair explains local change, keeps EXIF private and still requires officer sign-off', async () => {
  const before = await road(false, tags(morning)), after = await road(true, tags(afternoon));
  const original = validateUploadedImage(before);
  assert.ok(original.ok && original.exifStripped);
  const local = await describePhoto(before);
  assert.equal(local.time?.toISOString(), '2026-05-14T04:00:11.000Z');
  assert.equal(local.lat, 19 + 10 / 60);
  assert.equal(local.lon, 77.3);
  const g = ticket('current');
  const result = await comparePhotos(`data:image/jpeg;base64,${before}`, after, [], filed, now, original.cleanBase64, {
    taluka: g.taluka, resolve: () => 'Nanded',
  });
  assert.deepEqual(result.suspicious, []);
  assert.deepEqual(result.uncertain, []);
  assert.match(result.matched.join(), /resembles the complaint photo.*middle third.*signing off.*sequence.*within 250 m.*taluka/);
  assert.equal(result.verdict, 'PLAUSIBLE_NEEDS_OFFICER_SIGN_OFF');
  assert.equal(result.requires_human_review, true);
  assert.equal(result.reviewed, false);
  workflow(g).finding = result;
  assert.deepEqual(blockers(g), ['Record a completion note']);
  assert.doesNotMatch(JSON.stringify(result), /PrivateCameraOwner|2026[:\-]05|19\.166|77\.3|DateTimeOriginal/);
  assert.equal(result.previews?.length, 3);
  for (const preview of result.previews!) {
    const meta = await sharp(Buffer.from(preview.split(',')[1], 'base64')).metadata();
    assert.equal(meta.exif, undefined);
  }
});

test('a changed Before cannot mask a cropped complaint photo; the original can itself supply Before', async () => {
  const original = await road(false), other = await road(true);
  const copy = await crop(original, 36, 32, 216, 192);
  const result = await comparePhotos(other, copy, [], filed, now, original);
  assert.match(result.uncertain.join(), /Check before image against original/);
  assert.match(result.suspicious.join(), /original complaint photo.*cropping/);
  assert.equal(result.verdict, 'SUSPICIOUS_HUMAN_REVIEW_REQUIRED');
  const fallback = await comparePhotos(undefined, copy, [], filed, now, original);
  assert.equal(fallback.previews?.length, 2);
  assert.match(fallback.matched.join(), /Complaint photo used/);
  assert.match(fallback.suspicious.join(), /near-identical region/);
  await assert.rejects(comparePhotos(undefined, copy, [], filed, now), /before photograph/);
  await assert.rejects(comparePhotos('', copy, [], filed, now, original), /empty/);
});

test('camera rotation, JPEG recompression and a small crop still match older whole-image hashes', async () => {
  const jpeg = await sharp(Buffer.from(await road(true), 'base64'))
    .withMetadata({ orientation: 6 }).jpeg({ quality: 93 }).toBuffer();
  const rotated = await describePhoto(jpeg.toString('base64'));
  const preview = await sharp(Buffer.from(rotated.preview.split(',')[1], 'base64')).metadata();
  assert.deepEqual([preview.width, preview.height, preview.orientation], [256, 288, undefined]);
  const upright = (await sharp(jpeg).autoOrient().jpeg({ quality: 77 }).toBuffer()).toString('base64');
  const copy = await comparePhotos(jpeg.toString('base64'), upright, [rotated.hashes[0]], filed, now);
  assert.match(copy.suspicious.join(), /near-identical region.*archived/);

  const original = await road(false);
  const smaller = await crop(original, 18, 16, 252, 224);
  const legacy = [(await describePhoto(smaller)).hashes[0]];
  assert.match((await comparePhotos(smaller, original, legacy, filed, now)).suspicious.join(), /region.*archived/);
});

test('cross-case comparisons cover citizen SHA and prior field findings without revealing another case', async () => {
  const before = await road(false), after = await road(true);
  const g = ticket('current'), citizen = ticket('PRIVATE-A'), field = ticket('PRIVATE-B');
  citizen.evidence_photo_meta = {
    mime: 'image/jpeg', size_bytes: 1000, sha256: (await describePhoto(before)).sha, evidence_url: '/PRIVATE-A',
  };
  workflow(field).priorFindings = [await comparePhotos(after, after, [], filed, now)];
  const result = await comparePhotos(before, after, photoArchive(g, [citizen, field], canRead), filed, now);
  assert.match(result.suspicious.join(), /Before.*archived citizen.*After.*archived field/);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-[AB]/);
  workflow(g).finding = result;
  workflow(g).note = 'Work recorded';
  assert.deepEqual(blockers(g), ['Independent evidence review required']);
  const retry = await comparePhotos(before, after, photoArchive(g, [g], canRead), filed, now);
  assert.match(retry.suspicious.join(), /After.*archived evidence/);
  assert.doesNotMatch(retry.suspicious.join(), /Before|another case/);
});

test('citizen crop checks survive serialization and respect access and protected-case boundaries', async () => {
  const image = await road(false), different = await road(true);
  const { sha, hashes } = await describePhoto(image);
  const meta = { mime: 'image/jpeg', size_bytes: 1000, evidence_url: '/photo', sha256: sha, hashes };
  const g = ticket('current'), other = ticket('other');
  other.evidence_photo_meta = meta;
  const copy = await crop(image, 144, 128, 144, 128);
  const check = (index: ReturnType<typeof photoArchive>) => comparePhotos(different, copy, index, filed, now);
  const result = await check(photoArchive(g, JSON.parse(JSON.stringify([other])), canRead));
  assert.match(result.suspicious.join(), /After.*archived citizen/);
  const reverse = await comparePhotos(different, image, result.hashes, filed, now);
  assert.match(reverse.suspicious.join(), /archived evidence/);
  assert.deepEqual((await check(photoArchive(g, [other], () => false))).suspicious, []);
  other.identity_hiding = true;
  workflow(other).finding = result;
  assert.deepEqual((await check(photoArchive(g, [other], canRead))).suspicious, []);
  assert.deepEqual(caseView(other).workflow?.finding?.hashes, []);
  assert.equal(caseView(other).workflow?.finding?.previews, undefined);
  other.identity_hiding = false;
  g.is_danger_case = true;
  assert.deepEqual((await check(photoArchive(g, [other], canRead))).suspicious, []);
});

test('flat photos with colliding gradients need clearer evidence; exact copies still trigger review', async () => {
  const plain = async (background: string) => (await sharp({
    create: { width: 96, height: 64, channels: 3, background },
  }).png().toBuffer()).toString('base64');
  const a = await plain('red'), b = await plain('blue');
  const unclear = await comparePhotos(a, b, ['0000000000000000', 'bad legacy value'], filed, now);
  assert.deepEqual(unclear.suspicious, []);
  assert.match(unclear.uncertain.join(), /detail or resolution.*time unavailable.*GPS/);
  assert.equal(unclear.verdict, 'NEEDS_MORE_EVIDENCE');
  assert.equal(unclear.reviewed, false);
  const g = ticket('uncertain');
  workflow(g).note = 'Work recorded';
  workflow(g).finding = unclear;
  assert.deepEqual(blockers(g), ['Independent evidence review required']);
  const exact = await comparePhotos(b, b, unclear.hashes, filed, now);
  assert.match(exact.suspicious.join(), /Identical.*archived/);
});

test('an untagged Before does not hide an old or future After; ambiguous camera offsets stay uncertain', async () => {
  const before = await road(false);
  const compare = async (exif: Exif) => comparePhotos(before, await road(true, exif), [], filed, now);
  assert.match((await compare(tags(morning))).suspicious.join(), /predates the complaint/);
  assert.match((await compare(tags('2026:05:16 09:30:11'))).suspicious.join(), /future/);
  const local = await compare({ IFD2: { DateTimeOriginal: morning } });
  assert.deepEqual(local.suspicious, []);
  assert.match(local.uncertain.join(), /timezone/);
});

test('second-precision capture dates cannot prove an order within the filing second', async () => {
  const before = await road(false, tags(afternoon)), after = await road(true, tags(afternoon));
  const result = await comparePhotos(before, after, [], '2026-05-14T07:45:30.500Z', now);
  assert.deepEqual(result.suspicious, []);
  assert.match(result.uncertain.join(), /complaint timeline.*order/);
  assert.equal(result.verdict, 'NEEDS_MORE_EVIDENCE');
});

test('invalid capture dates and GPS, edit-only dates and missing location coverage are inconclusive', async () => {
  const before = await road(false, tags(morning));
  const after = await road(true, {
    IFD0: { DateTime: '2022:05:10 09:30:11' },
    IFD2: { DateTimeOriginal: '2026:02:29 03:00:00' },
    IFD3: { ...gps, GPSLatitude: '19/1 65/1 0/1' },
  });
  const meta = await describePhoto(after);
  assert.equal(meta.time?.getUTCFullYear(), 2022);
  assert.equal(meta.captureTime, undefined);
  assert.equal(meta.lat, undefined);
  const invalid = await comparePhotos(before, after, [], filed, now);
  assert.deepEqual(invalid.suspicious, []);
  assert.match(invalid.uncertain.join(), /edit or digitization date only.*GPS/);
  const unknown = await comparePhotos(before, await road(true, tags(afternoon)), [], filed, now, undefined, {
    taluka: 'Nanded', resolve: () => null,
  });
  assert.match(unknown.uncertain.join(), /taluka/);
  assert.deepEqual(unknown.suspicious, []);
});

test('signed GPS, complaint context and capture order are checked without disclosing coordinates or place names', async () => {
  const original = await road(false, { ...tags('2026:05:14 15:00:00'), IFD3: { ...gps, GPSLatitudeRef: 'S', GPSLongitudeRef: 'W' } });
  const location = await describePhoto(original);
  assert.equal(location.lat, -(19 + 10 / 60));
  assert.equal(location.lon, -77.3);
  const before = await road(false, tags(morning)), after = await road(true, tags(afternoon));
  const result = await comparePhotos(before, after, [], filed, now, original, { taluka: 'Kinwat', resolve: () => 'Nanded' });
  assert.match(result.suspicious.join(), /predates the complaint photo.*Complaint and after locations over 250 m.*different taluka/);
  assert.doesNotMatch(JSON.stringify(result), /Kinwat|Nanded|19\.166|77\.3|2026[:\-]05/);
});

test('big-endian JPEG APP1 DateTimeOriginal is read without assuming the server timezone', async () => {
  const jpeg = Buffer.from(await road(false), 'base64');
  // MM TIFF, IFD0 ExifIFDPointer -> offset 26, ExifIFD DateTimeOriginal -> offset 44.
  const app1 = Buffer.concat([
    Buffer.from('Exif\0\0'),
    Buffer.from('4d4d002a00000008000187690004000000010000001a00000000000190030002000000140000002c00000000', 'hex'),
    Buffer.from(`${morning}\0`),
  ]);
  const input = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 225, 0, app1.length + 2]), app1, jpeg.subarray(2)]);
  const meta = await describePhoto(input.toString('base64'));
  assert.equal(meta.captureTime?.toISOString(), '2026-05-14T09:30:11.000Z');
  assert.equal(meta.zoned, false);
});
