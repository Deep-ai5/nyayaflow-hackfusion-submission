export const CLIENT_ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const CLIENT_MAX_RAW_BYTES = 8 * 1024 * 1024; // 8 MB max raw photo input
export const CLIENT_TARGET_MAX_BYTES = 350 * 1024; // 350 KB target compressed payload
export const CLIENT_MAX_DIMENSION_PX = 1024; // Max width or height after resize
export const CLIENT_MAX_SOURCE_DIMENSION_PX = 8192; // Guard against decompression bombs

export interface CompressedSafeImage {
  base64: string;
  mimeType: 'image/jpeg';
  dataUrl: string;
  originalName: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
  savingsPct: number;
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function verifyMagicBytesBrowser(file: File): Promise<'image/jpeg' | 'image/png' | 'image/webp' | null> {
  const slice = file.slice(0, 16);
  const ab = await slice.arrayBuffer();
  const bytes = new Uint8Array(ab);
  if (bytes.length < 12) return null;

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (riff === 'RIFF' && webp === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function loadImageElement(objectUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file. It may be corrupted.'));
    img.src = objectUrl;
  });
}

/**
 * Validates, strips EXIF/metadata via Canvas re-encoding, resizes to <=1024px,
 * and compresses civic photos (e.g., potholes, broken streetlights, water leaks)
 * down to <=350 KB JPEG before upload.
 */
export async function validateAndCompressImage(file: File): Promise<CompressedSafeImage> {
  // 1. Extension & MIME type allowlist (strictly blocks SVG, GIF, HTML, PDF, scripts)
  const lowerName = file.name.toLowerCase();
  if (/\.(svg|svgz|html?|js|mjs|php|exe|sh|bat|pdf|gif)$/i.test(lowerName)) {
    throw new Error('Blocked file type. Only JPG, PNG, or WebP photos are allowed.');
  }
  if (
    file.type &&
    !(CLIENT_ALLOWED_IMAGE_TYPES as readonly string[]).includes(file.type.toLowerCase())
  ) {
    throw new Error(
      `Unsupported image format (${file.type}). Only JPEG, PNG, and WebP photos are accepted.`
    );
  }

  // 2. Raw file size guard
  if (file.size === 0) {
    throw new Error('Selected file is empty.');
  }
  if (file.size > CLIENT_MAX_RAW_BYTES) {
    throw new Error(
      `Photo is too large (${formatBytesCompact(file.size)}). Maximum allowed input size is 8 MB.`
    );
  }

  // 3. Binary magic-byte inspection (stops renamed non-image files before decode)
  const detectedMagic = await verifyMagicBytesBrowser(file);
  if (!detectedMagic) {
    throw new Error(
      'Security check failed: file bytes do not match a real JPEG, PNG, or WebP image.'
    );
  }

  // 4. Safe decode & pixel-bomb dimension check
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    if (
      img.naturalWidth <= 0 ||
      img.naturalHeight <= 0 ||
      img.naturalWidth > CLIENT_MAX_SOURCE_DIMENSION_PX ||
      img.naturalHeight > CLIENT_MAX_SOURCE_DIMENSION_PX
    ) {
      throw new Error(
        `Image dimensions (${img.naturalWidth}x${img.naturalHeight}) exceed safe processing limits (max 8192px).`
      );
    }

    // 5. Proportional resize to <= 1024px & Canvas redraw (strips all EXIF GPS/device metadata & trailing bytes)
    let targetW = img.naturalWidth;
    let targetH = img.naturalHeight;
    if (targetW > CLIENT_MAX_DIMENSION_PX || targetH > CLIENT_MAX_DIMENSION_PX) {
      const scale = CLIENT_MAX_DIMENSION_PX / Math.max(targetW, targetH);
      targetW = Math.max(1, Math.round(targetW * scale));
      targetH = Math.max(1, Math.round(targetH * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser canvas unavailable for secure image compression.');
    }
    // White background so transparent PNGs flatten cleanly to JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // 6. Adaptive JPEG compression targeting <= 350 KB
    const qualities = [0.78, 0.65, 0.52, 0.4];
    let bestDataUrl = '';
    let bestBytes = Number.POSITIVE_INFINITY;

    for (const q of qualities) {
      const dataUrl = canvas.toDataURL('image/jpeg', q);
      const b64 = dataUrl.split(',')[1] || '';
      const approxBytes = Math.floor((b64.length * 3) / 4);
      bestDataUrl = dataUrl;
      bestBytes = approxBytes;
      if (approxBytes <= CLIENT_TARGET_MAX_BYTES) break;
    }

    const cleanBase64 = bestDataUrl.split(',')[1] || '';
    const savingsPct =
      file.size > 0
        ? Math.max(0, Math.round(((file.size - bestBytes) / file.size) * 100))
        : 0;

    return {
      base64: cleanBase64,
      mimeType: 'image/jpeg',
      dataUrl: bestDataUrl,
      originalName: file.name.replace(/[^\w.\-() ]+/g, '_').slice(0, 80),
      originalBytes: file.size,
      compressedBytes: bestBytes,
      width: targetW,
      height: targetH,
      savingsPct,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
