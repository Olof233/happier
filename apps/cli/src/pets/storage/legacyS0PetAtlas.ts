import { deflateSync } from 'node:zlib';

import { decodePngRgba, readPngInfo, readWebpInfo } from '../validation/validatePetAtlas';

export const LEGACY_S0_ATLAS_WIDTH = 1536;
export const LEGACY_S0_ATLAS_CANONICAL_HEIGHT = 1872;
export const LEGACY_S0_ATLAS_HEIGHT = 2288;

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < table.length; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Buffer): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (const byte of bytes) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function encodePngRgba(data: Uint8Array, width: number, height: number): Buffer {
  const bytesPerRow = width * 4;
  const raw = Buffer.alloc((bytesPerRow + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (bytesPerRow + 1);
    raw[rowOffset] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * bytesPerRow, bytesPerRow).copy(raw, rowOffset + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    pngSignature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

type BunImageConstructor = new (bytes: Uint8Array) => { png: () => { toBuffer: () => Promise<Uint8Array> } };

function getBunImage(): BunImageConstructor | null {
  const BunImage = (globalThis as { Bun?: { Image?: BunImageConstructor } }).Bun?.Image;
  return typeof BunImage === 'function' ? BunImage : null;
}

export type LegacyS0AtlasNormalization =
  | Readonly<{
    ok: true;
    format: 'png' | 'webp';
    canonicalBytes: Buffer;
    spritesheetPath: 'spritesheet.png' | 'spritesheet.webp';
  }>
  | Readonly<{ ok: false; issue: 'spritesheet_invalid_media_type' | 'spritesheet_invalid_dimensions' }>;

/**
 * Validate and crop a SourcePet v2 1536x2288 atlas to the canonical 1536x1872
 * package. Node uses sharp for WebP-preserving re-encoding; compiled Bun sidecars
 * fall back to Bun.Image + pure PNG encoding without touching the source files.
 */
export async function normalizeLegacyS0Atlas(spritesheetBytes: Buffer): Promise<LegacyS0AtlasNormalization> {
  try {
    const sharp = (await import('sharp')).default;
    let format: string | undefined;
    let width: number | undefined;
    let height: number | undefined;
    try {
      const metadata = await sharp(spritesheetBytes, { failOn: 'error' }).metadata();
      format = metadata.format;
      width = metadata.width;
      height = metadata.height;
    } catch {
      // Fall through to the Bun image decoder below.
    }
    if (format && width !== undefined && height !== undefined) {
      if (format !== 'png' && format !== 'webp') return { ok: false, issue: 'spritesheet_invalid_media_type' };
      if (width !== LEGACY_S0_ATLAS_WIDTH || (height !== LEGACY_S0_ATLAS_CANONICAL_HEIGHT && height !== LEGACY_S0_ATLAS_HEIGHT)) {
        return { ok: false, issue: 'spritesheet_invalid_dimensions' };
      }
      let canonicalBytes = spritesheetBytes;
      if (height === LEGACY_S0_ATLAS_HEIGHT) {
        try {
          const cropped = sharp(spritesheetBytes, { failOn: 'error' })
            .extract({ left: 0, top: 0, width: LEGACY_S0_ATLAS_WIDTH, height: LEGACY_S0_ATLAS_CANONICAL_HEIGHT });
          canonicalBytes = format === 'png'
            ? await cropped.png({ compressionLevel: 9 }).toBuffer()
            : await cropped.webp({ lossless: true }).toBuffer();
        } catch {
          return { ok: false, issue: 'spritesheet_invalid_media_type' };
        }
      }
      return {
        ok: true,
        format,
        canonicalBytes,
        spritesheetPath: format === 'png' ? 'spritesheet.png' : 'spritesheet.webp',
      };
    }
  } catch {
    // Compiled Bun sidecars cannot load native sharp addons; use Bun.Image below.
  }

  const header = readPngInfo(spritesheetBytes) ?? readWebpInfo(spritesheetBytes);
  if (!header) return { ok: false, issue: 'spritesheet_invalid_media_type' };
  const format = header.mediaType === 'image/png' ? 'png' : 'webp';
  if (header.width !== LEGACY_S0_ATLAS_WIDTH || (header.height !== LEGACY_S0_ATLAS_CANONICAL_HEIGHT && header.height !== LEGACY_S0_ATLAS_HEIGHT)) {
    return { ok: false, issue: 'spritesheet_invalid_dimensions' };
  }
  if (header.height === LEGACY_S0_ATLAS_CANONICAL_HEIGHT) {
    return {
      ok: true,
      format,
      canonicalBytes: spritesheetBytes,
      spritesheetPath: format === 'png' ? 'spritesheet.png' : 'spritesheet.webp',
    };
  }
  const BunImage = getBunImage();
  if (!BunImage) return { ok: false, issue: 'spritesheet_invalid_media_type' };
  try {
    const pngBytes = Buffer.from(await new BunImage(spritesheetBytes).png().toBuffer());
    const decoded = decodePngRgba(pngBytes);
    if (!decoded || decoded.width !== LEGACY_S0_ATLAS_WIDTH || decoded.height !== LEGACY_S0_ATLAS_HEIGHT) {
      return { ok: false, issue: 'spritesheet_invalid_media_type' };
    }
    const cropped = new Uint8Array(decoded.width * LEGACY_S0_ATLAS_CANONICAL_HEIGHT * 4);
    cropped.set(decoded.data.subarray(0, cropped.length));
    return {
      ok: true,
      format: 'png',
      canonicalBytes: encodePngRgba(cropped, LEGACY_S0_ATLAS_WIDTH, LEGACY_S0_ATLAS_CANONICAL_HEIGHT),
      spritesheetPath: 'spritesheet.png',
    };
  } catch {
    return { ok: false, issue: 'spritesheet_invalid_media_type' };
  }
}
