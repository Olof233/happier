import { inflateSync } from 'node:zlib';

import {
  inspectPetAtlasRgbaPixelsV1,
  PET_ATLAS_V1,
  type PetAssetMediaTypeV1,
  type PetPackageValidationIssueV1,
} from '@happier-dev/protocol';

export type PetAtlasValidationResult =
  | Readonly<{ ok: true; mediaType: PetAssetMediaTypeV1; width: number; height: number }>
  | Readonly<{ ok: false; issues: PetPackageValidationIssueV1[] }>;

export type PetImageInfo = Readonly<{
  mediaType: PetAssetMediaTypeV1;
  width: number;
  height: number;
  contentInspected?: boolean;
  hasOpaqueBackground?: boolean;
  hasTransparentBackground?: boolean;
  hasVisibleUsedCells?: boolean;
  hasTransparentUnusedCells?: boolean;
}>;

export type PetImageInfoDecoder = (input: Readonly<{
  bytes: Buffer;
  filename: string;
  strict?: boolean;
  signal?: AbortSignal;
}>) => Promise<PetImageInfo | null> | PetImageInfo | null;

function issue(code: PetPackageValidationIssueV1['code'], message: string): PetPackageValidationIssueV1 {
  return { code, message };
}

function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function abortedIssue(): PetPackageValidationIssueV1 {
  return issue('internal_error', 'Pet atlas validation was aborted.');
}

function isPng(bytes: Buffer): boolean {
  return bytes.length >= 24
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a;
}

export function readPngInfo(bytes: Buffer): PetImageInfo | null {
  if (!isPng(bytes)) return null;
  return {
    mediaType: 'image/png',
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

function readWebpChunkInfo(bytes: Buffer, chunkOffset: number): PetImageInfo | null {
  const chunkType = bytes.toString('ascii', chunkOffset, chunkOffset + 4);
  const dataOffset = chunkOffset + 8;
  if (chunkType === 'VP8X' && bytes.length >= dataOffset + 10) {
    const width = 1 + bytes.readUIntLE(dataOffset + 4, 3);
    const height = 1 + bytes.readUIntLE(dataOffset + 7, 3);
    return { mediaType: 'image/webp', width, height };
  }
  if (chunkType === 'VP8 ' && bytes.length >= dataOffset + 10) {
    const startCodeOffset = dataOffset + 3;
    if (bytes[startCodeOffset] !== 0x9d || bytes[startCodeOffset + 1] !== 0x01 || bytes[startCodeOffset + 2] !== 0x2a) {
      return null;
    }
    const width = bytes.readUInt16LE(dataOffset + 6) & 0x3fff;
    const height = bytes.readUInt16LE(dataOffset + 8) & 0x3fff;
    return { mediaType: 'image/webp', width, height };
  }
  if (chunkType === 'VP8L' && bytes.length >= dataOffset + 5 && bytes[dataOffset] === 0x2f) {
    const b0 = bytes[dataOffset + 1]!;
    const b1 = bytes[dataOffset + 2]!;
    const b2 = bytes[dataOffset + 3]!;
    const b3 = bytes[dataOffset + 4]!;
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { mediaType: 'image/webp', width, height };
  }
  return null;
}

export function readWebpInfo(bytes: Buffer): PetImageInfo | null {
  if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const info = readWebpChunkInfo(bytes, offset);
    if (info) return info;
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return null;
}

async function inspectImageContentWithSharp(input: Readonly<{
  bytes: Buffer;
  mediaType: PetAssetMediaTypeV1;
  signal?: AbortSignal;
}>): Promise<PetImageInfo | null> {
  if (isAborted(input.signal)) return null;
  try {
    const sharp = (await import('sharp')).default;
    if (isAborted(input.signal)) return null;
    const image = sharp(input.bytes, { failOn: 'error' });
    const metadata = await image.metadata();
    if (isAborted(input.signal)) return null;
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    const raw = await image
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (isAborted(input.signal)) return null;
    const inspection = inspectPetAtlasRgbaPixelsV1({
      data: raw.data,
      width: raw.info.width,
      height: raw.info.height,
      channels: raw.info.channels,
    });
    return {
      mediaType: input.mediaType,
      width,
      height,
      contentInspected: true,
      ...inspection,
    };
  } catch {
    return null;
  }
}

export function decodePngRgba(bytes: Buffer): { width: number; height: number; data: Uint8Array } | null {
  if (!isPng(bytes)) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let transparency: Buffer | null = null;
  const idatChunks: Buffer[] = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;
    const data = bytes.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length !== 13) return null;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      transparency = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0) return null;
  const channels = colorType === 6 ? 4
    : colorType === 2 ? 3
      : colorType === 4 ? 2
        : colorType === 0 ? 1
          : colorType === 3 ? 1
            : 0;
  if (channels === 0) return null;
  const expectedSize = width * height * channels;
  if (expectedSize > 64 * 1024 * 1024) return null;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (inflated.length < (stride + 1) * height) return null;
  const pixels = Buffer.alloc(stride * height);
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)]!;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[rowIn + x]!;
      const left = x >= channels ? pixels[rowOut + x - channels]! : 0;
      const up = y > 0 ? pixels[rowOut - stride + x]! : 0;
      const upLeft = y > 0 && x >= channels ? pixels[rowOut - stride + x - channels]! : 0;
      let value: number;
      switch (filter) {
        case 0: value = raw; break;
        case 1: value = raw + left; break;
        case 2: value = raw + up; break;
        case 3: value = raw + Math.floor((left + up) / 2); break;
        case 4: value = raw + paeth(left, up, upLeft); break;
        default: return null;
      }
      pixels[rowOut + x] = value & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const src = i * channels;
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = pixels[src]!;
      rgba[dst + 1] = pixels[src + 1]!;
      rgba[dst + 2] = pixels[src + 2]!;
      rgba[dst + 3] = pixels[src + 3]!;
    } else if (colorType === 2) {
      rgba[dst] = pixels[src]!;
      rgba[dst + 1] = pixels[src + 1]!;
      rgba[dst + 2] = pixels[src + 2]!;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const gray = pixels[src]!;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = pixels[src + 1]!;
    } else if (colorType === 0) {
      const gray = pixels[src]!;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = 255;
    } else if (colorType === 3 && palette) {
      const index = pixels[src]!;
      if (index * 3 + 2 >= palette.length) return null;
      rgba[dst] = palette[index * 3]!;
      rgba[dst + 1] = palette[index * 3 + 1]!;
      rgba[dst + 2] = palette[index * 3 + 2]!;
      rgba[dst + 3] = transparency && index < transparency.length ? transparency[index]! : 255;
    } else {
      return null;
    }
  }
  return { width, height, data: rgba };
}

async function inspectImageContentWithBunImage(input: Readonly<{
  bytes: Buffer;
  mediaType: PetAssetMediaTypeV1;
  signal?: AbortSignal;
}>): Promise<PetImageInfo | null> {
  if (isAborted(input.signal)) return null;
  // Compiled local sidecars cannot load native sharp addons. Bun's built-in image decoder
  // normalizes PNG/WebP to PNG, which the pure decoder above turns into RGBA pixels.
  const BunImage = (globalThis as {
    Bun?: { Image?: new (bytes: Uint8Array) => { png: () => { toBuffer: () => Promise<Uint8Array> } } };
  }).Bun?.Image;
  if (typeof BunImage !== 'function') return null;
  try {
    const image = new BunImage(input.bytes);
    const pngBytes = Buffer.from(await image.png().toBuffer());
    if (isAborted(input.signal)) return null;
    const decoded = decodePngRgba(pngBytes);
    if (!decoded) return null;
    const inspection = inspectPetAtlasRgbaPixelsV1({
      data: decoded.data,
      width: decoded.width,
      height: decoded.height,
      channels: 4,
    });
    return {
      mediaType: input.mediaType,
      width: decoded.width,
      height: decoded.height,
      contentInspected: true,
      ...inspection,
    };
  } catch {
    return null;
  }
}

export async function defaultPetImageInfoDecoder(input: Readonly<{
  bytes: Buffer;
  filename: string;
  strict?: boolean;
  signal?: AbortSignal;
}>): Promise<PetImageInfo | null> {
  if (isAborted(input.signal)) return null;
  const headerInfo = readPngInfo(input.bytes) ?? readWebpInfo(input.bytes);
  if (!headerInfo || input.strict !== true) return headerInfo;
  if (isAborted(input.signal)) return null;
  return await inspectImageContentWithSharp({
    bytes: input.bytes,
    mediaType: headerInfo.mediaType,
    signal: input.signal,
  }) ?? await inspectImageContentWithBunImage({
    bytes: input.bytes,
    mediaType: headerInfo.mediaType,
    signal: input.signal,
  }) ?? headerInfo;
}

export async function validatePetAtlasBytes(input: Readonly<{
  bytes: Buffer;
  filename: string;
  strict?: boolean;
  decoder?: PetImageInfoDecoder;
  signal?: AbortSignal;
}>): Promise<PetAtlasValidationResult> {
  if (isAborted(input.signal)) {
    return { ok: false, issues: [abortedIssue()] };
  }
  const decoder = input.decoder ?? defaultPetImageInfoDecoder;
  const info = await decoder({
    bytes: input.bytes,
    filename: input.filename,
    strict: input.strict,
    signal: input.signal,
  });
  if (isAborted(input.signal)) {
    return { ok: false, issues: [abortedIssue()] };
  }
  if (!info) {
    return { ok: false, issues: [issue('spritesheet_invalid_media_type', 'Spritesheet must be PNG or WebP.')] };
  }

  if (info.width !== PET_ATLAS_V1.width || info.height !== PET_ATLAS_V1.height) {
    return { ok: false, issues: [issue('spritesheet_invalid_dimensions', 'Spritesheet dimensions do not match the pet atlas contract.')] };
  }
  if (
    input.strict === true
    && (
      info.contentInspected !== true
      || info.hasOpaqueBackground === true
      || info.hasTransparentBackground === false
      || info.hasVisibleUsedCells === false
      || info.hasTransparentUnusedCells === false
    )
  ) {
    return { ok: false, issues: [issue('spritesheet_opaque_background', 'Spritesheet background must remain transparent.')] };
  }

  return {
    ok: true,
    mediaType: info.mediaType,
    width: info.width,
    height: info.height,
  };
}
