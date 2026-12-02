import type { TooltipCardPayload, Top5BoardPayload } from "./tooltipCard.ts";
import {
  ATLAS_GLYPH_HEIGHT,
  initTooltipFontAtlas,
  lookupTooltipGlyph,
} from "./tooltipFontAtlas.ts";

const CARD_WIDTH = 340;
const BOARD_WIDTH = 460;
const PAD_X = 14;
const INNER_WIDTH = CARD_WIDTH - PAD_X * 2;
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Lazily initialized CRC32 table for PNG chunk encoding
let crcTable: Uint32Array | null = null;
function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc);
  return chunk;
}

async function runStreamTransform(
  stream: ReadableWritablePair<Uint8Array, Uint8Array>,
  input: Uint8Array,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(input)).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = stream.readable.getReader();
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export async function encodeRgbaToPng(
  width: number,
  height: number,
  rgba: Uint8Array,
): Promise<Uint8Array> {
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));

  // Row 0 uses Filter 0 (None); subsequent rows use Filter 2 (Up) for 35-55% smaller PNGs
  raw[0] = 0;
  raw.set(rgba.subarray(0, stride), 1);
  for (let y = 1; y < height; y++) {
    const dstOff = y * (1 + stride);
    const curOff = y * stride;
    const prevOff = curOff - stride;
    raw[dstOff] = 2; // Filter Up
    for (let x = 0; x < stride; x++) {
      raw[dstOff + 1 + x] = (rgba[curOff + x] - rgba[prevOff + x]) & 0xff;
    }
  }

  const compressed = await runStreamTransform(
    new CompressionStream("deflate") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    raw,
  );

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", compressed);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.length;
  out.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  out.set(idatChunk, pos);
  pos += idatChunk.length;
  out.set(iendChunk, pos);
  return out;
}

function scaleRgba2xNearest(
  width: number,
  height: number,
  rgba: Uint8Array,
): { width: number; height: number; rgba: Uint8Array } {
  const outW = width * 2;
  const outH = height * 2;
  const outRgba = new Uint8Array(outW * outH * 4);
  const srcU32 = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
  const dstU32 = new Uint32Array(outRgba.buffer, outRgba.byteOffset, outW * outH);

  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const dstRow0 = (y * 2) * outW;
    const dstRow1 = dstRow0 + outW;
    for (let x = 0; x < width; x++) {
      const px = srcU32[srcRow + x];
      const dx = x * 2;
      dstU32[dstRow0 + dx] = px;
      dstU32[dstRow0 + dx + 1] = px;
      dstU32[dstRow1 + dx] = px;
      dstU32[dstRow1 + dx + 1] = px;
    }
  }
  return { width: outW, height: outH, rgba: outRgba };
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

export async function decodePngRgba(
  bytes: Uint8Array,
): Promise<{ width: number; height: number; rgba: Uint8Array } | null> {
  if (bytes.length < 33) return null;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let idatTotal = 0;

  while (offset + 12 <= bytes.length) {
    const len = view.getUint32(offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) return null;
    const data = bytes.subarray(dataStart, dataEnd);

    if (type === "IHDR") {
      if (len < 13) return null;
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
      if (width === 0 || height === 0 || width > 256 || height > 256) return null;
      if (interlace !== 0) return null;
      const validDepth =
        colorType === 3 || colorType === 0
          ? bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8
          : bitDepth === 8;
      if (!validDepth) return null;
    } else if (type === "PLTE") {
      plte = data;
    } else if (type === "tRNS") {
      trns = data;
    } else if (type === "IDAT") {
      idatParts.push(data);
      idatTotal += len;
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width === 0 || height === 0 || idatTotal === 0) return null;

  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 3 || colorType === 0 ? 1 : 0;
  if (channels === 0) return null;

  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const filterBpp = Math.max(1, Math.ceil(bitsPerPixel / 8));

  const compressed = new Uint8Array(idatTotal);
  let p = 0;
  for (const part of idatParts) {
    compressed.set(part, p);
    p += part.length;
  }

  let raw: Uint8Array;
  try {
    raw = await runStreamTransform(
      new DecompressionStream("deflate") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
      compressed,
    );
  } catch {
    return null;
  }

  if (raw.length < height * (1 + stride)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (1 + stride)];
    const rowIn = y * (1 + stride) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= filterBpp ? recon[rowOut + x - filterBpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= filterBpp && y > 0 ? recon[rowOut - stride + x - filterBpp] : 0;
      let outVal = val;
      if (filter === 1) outVal = (val + a) & 0xff;
      else if (filter === 2) outVal = (val + b) & 0xff;
      else if (filter === 3) outVal = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) outVal = (val + paethPredictor(a, b, c)) & 0xff;
      recon[rowOut + x] = outVal;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  const mask = (1 << bitDepth) - 1;
  const maxSample = mask > 0 ? mask : 255;

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (colorType === 6) {
        const s = rowOff + x * 4;
        rgba[dst] = recon[s];
        rgba[dst + 1] = recon[s + 1];
        rgba[dst + 2] = recon[s + 2];
        rgba[dst + 3] = recon[s + 3];
      } else if (colorType === 2) {
        const s = rowOff + x * 3;
        rgba[dst] = recon[s];
        rgba[dst + 1] = recon[s + 1];
        rgba[dst + 2] = recon[s + 2];
        rgba[dst + 3] = 255;
      } else if (colorType === 4) {
        const s = rowOff + x * 2;
        const g = recon[s];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = recon[s + 1];
      } else if (colorType === 3 && plte) {
        const bitPos = x * bitDepth;
        const byte = recon[rowOff + (bitPos >> 3)];
        const shift = 8 - bitDepth - (bitPos & 7);
        const idx = (byte >> shift) & mask;
        if (idx * 3 + 2 < plte.length) {
          rgba[dst] = plte[idx * 3];
          rgba[dst + 1] = plte[idx * 3 + 1];
          rgba[dst + 2] = plte[idx * 3 + 2];
          rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
        }
      } else if (colorType === 0) {
        const bitPos = x * bitDepth;
        const byte = recon[rowOff + (bitPos >> 3)];
        const shift = 8 - bitDepth - (bitPos & 7);
        const rawG = (byte >> shift) & mask;
        const g = bitDepth === 8 ? rawG : Math.round((rawG * 255) / maxSample);
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = 255;
      }
    }
  }

  return { width, height, rgba };
}

type Rgb = readonly [number, number, number];
const SHADOW_RGB: Rgb = [8, 11, 18];

function packAbgr(color: Rgb): number {
  return ((255 << 24) | (color[2] << 16) | (color[1] << 8) | color[0]) >>> 0;
}

function charAdvanceWidth(ch: string): number {
  const glyph = lookupTooltipGlyph(ch);
  if (glyph) return glyph.width;
  const cp = ch.codePointAt(0) ?? 0;
  return cp > 0x7f ? 12 : 6;
}

class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  private readonly u32: Uint32Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.rgba = new Uint8Array(width * height * 4);
    this.u32 = new Uint32Array(this.rgba.buffer);
  }

  setPixel(x: number, y: number, color: Rgb, alpha = 255): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || alpha <= 0) return;
    if (alpha >= 255) {
      this.u32[y * this.width + x] = packAbgr(color);
      return;
    }
    const idx = (y * this.width + x) * 4;
    const a = alpha / 255;
    const inv = 1 - a;
    this.rgba[idx] = Math.round(color[0] * a + this.rgba[idx] * inv);
    this.rgba[idx + 1] = Math.round(color[1] * a + this.rgba[idx + 1] * inv);
    this.rgba[idx + 2] = Math.round(color[2] * a + this.rgba[idx + 2] * inv);
    this.rgba[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgb, alpha = 255): void {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w);
    const y1 = Math.min(this.height, y + h);
    if (x0 >= x1 || y0 >= y1) return;

    if (alpha >= 255) {
      const packed = packAbgr(color);
      for (let py = y0; py < y1; py++) {
        const rowStart = py * this.width + x0;
        this.u32.fill(packed, rowStart, rowStart + (x1 - x0));
      }
      return;
    }
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.setPixel(px, py, color, alpha);
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, color: Rgb, alpha = 255): void {
    this.fillRect(x, y, w, 1, color, alpha);
    this.fillRect(x, y + h - 1, w, 1, color, alpha);
    this.fillRect(x, y, 1, h, color, alpha);
    this.fillRect(x + w - 1, y, 1, h, color, alpha);
  }

  drawDashedHLine(x: number, y: number, w: number, color: Rgb): void {
    for (let dx = 0; dx < w; dx += 4) {
      this.fillRect(x + dx, y, Math.min(2, w - dx), 1, color);
    }
  }

  measureText(text: string): number {
    let w = 0;
    for (const ch of text) {
      w += charAdvanceWidth(ch);
    }
    return w;
  }

  /**
   * Authentic MapleStory pixel typography: single crisp 1px pass with (x+1, y+1) dark drop-shadow.
   * Never smears 12x12 CJK counters with faux horizontal double-strike.
   */
  drawText(
    x: number,
    y: number,
    text: string,
    color: Rgb,
    shadow = true,
    maxWidth?: number,
  ): number {
    let curX = x;
    const limitX = maxWidth != null ? x + maxWidth : this.width;
    for (const ch of text) {
      const glyph = lookupTooltipGlyph(ch);
      const adv = glyph ? glyph.width : (ch.codePointAt(0) ?? 0) > 0x7f ? 12 : 6;
      if (curX + adv > limitX) break;
      if (glyph) {
        if (shadow) {
          for (let r = 0; r < ATLAS_GLYPH_HEIGHT; r++) {
            const bits = glyph.rows[r];
            if (bits === 0) continue;
            for (let c = 0; c < glyph.width; c++) {
              if ((bits >> (glyph.width - 1 - c)) & 1) {
                this.setPixel(curX + c + 1, y + r + 1, SHADOW_RGB, 210);
              }
            }
          }
        }
        for (let r = 0; r < ATLAS_GLYPH_HEIGHT; r++) {
          const bits = glyph.rows[r];
          if (bits === 0) continue;
          for (let c = 0; c < glyph.width; c++) {
            if ((bits >> (glyph.width - 1 - c)) & 1) {
              this.setPixel(curX + c, y + r, color);
            }
          }
        }
      } else if ((ch.codePointAt(0) ?? 0) > 0x7f) {
        // Subtle 10x10 dotted placeholder box so unmapped glyphs never vanish as narrow blanks
        this.strokeRect(curX + 1, y + 1, 10, 10, [100, 116, 139], 160);
      }
      curX += adv;
    }
    return curX - x;
  }

  drawCenteredText(y: number, text: string, color: Rgb, shadow = true): void {
    const w = this.measureText(text);
    const x = Math.max(PAD_X, Math.floor((this.width - w) / 2));
    this.drawText(x, y, text, color, shadow, this.width - PAD_X * 2);
  }

  /**
   * Blits an RGBA icon cleanly inside a square icon box:
   * - <= 33px (e.g. classic 32x32 MapleStory icon) -> crisp 2x scale
   * - 34..innerMax (e.g. 56x56) -> crisp 1x centered
   * - > innerMax -> nearest-neighbor downscale clamped strictly inside the box
   */
  blitRgbaFitted(
    src: { width: number; height: number; rgba: Uint8Array },
    dstX: number,
    dstY: number,
    boxSize: number,
  ): void {
    const innerMax = Math.max(8, boxSize - 6);
    const maxDim = Math.max(src.width, src.height);
    let drawW: number;
    let drawH: number;
    if (maxDim <= Math.floor(innerMax / 2)) {
      drawW = src.width * 2;
      drawH = src.height * 2;
    } else if (maxDim <= innerMax) {
      drawW = src.width;
      drawH = src.height;
    } else {
      const ratio = innerMax / maxDim;
      drawW = Math.max(1, Math.round(src.width * ratio));
      drawH = Math.max(1, Math.round(src.height * ratio));
    }

    const startX = dstX + Math.floor((boxSize - drawW) / 2);
    const startY = dstY + Math.floor((boxSize - drawH) / 2);
    const clipX0 = dstX + 2;
    const clipY0 = dstY + 2;
    const clipX1 = dstX + boxSize - 2;
    const clipY1 = dstY + boxSize - 2;

    for (let dy = 0; dy < drawH; dy++) {
      const py = startY + dy;
      if (py < clipY0 || py >= clipY1) continue;
      const sy = Math.min(src.height - 1, Math.floor((dy * src.height) / drawH));
      for (let dx = 0; dx < drawW; dx++) {
        const px = startX + dx;
        if (px < clipX0 || px >= clipX1) continue;
        const sx = Math.min(src.width - 1, Math.floor((dx * src.width) / drawW));
        const sIdx = (sy * src.width + sx) * 4;
        const a = src.rgba[sIdx + 3];
        if (a < 10) continue;
        this.setPixel(px, py, [src.rgba[sIdx], src.rgba[sIdx + 1], src.rgba[sIdx + 2]], a);
      }
    }
  }
}

function formatMesoCompact(val: number): string {
  if (val >= 1e8) return `${(val / 1e8).toFixed(2).replace(/\.?0+$/, "")} 億`;
  if (val >= 1e4) return `${(val / 1e4).toFixed(1).replace(/\.0$/, "")} 萬`;
  return val.toLocaleString("en-US");
}

function gradeColor(grade?: string): Rgb {
  switch (grade) {
    case "傳說":
      return [74, 222, 128];
    case "罕見":
      return [250, 204, 21];
    case "稀有":
      return [192, 132, 252];
    case "特殊":
      return [96, 165, 250];
    default:
      return [248, 250, 252];
  }
}

function gradeFrameColor(grade?: string): Rgb {
  switch (grade) {
    case "傳說":
      return [34, 197, 94];
    case "罕見":
      return [234, 179, 8];
    case "稀有":
      return [168, 85, 247];
    case "特殊":
      return [59, 130, 246];
    default:
      return [95, 114, 138];
  }
}

function wrapTextLines(text: string, maxW: number): string[] {
  const lines: string[] = [];
  let cur = "";
  let curW = 0;
  for (const ch of text) {
    const w = charAdvanceWidth(ch);
    if (curW + w > maxW && cur.length > 0) {
      lines.push(cur);
      cur = ch;
      curW = w;
    } else {
      cur += ch;
      curW += w;
    }
  }
  if (cur.length > 0) lines.push(cur);
  return lines;
}

const JOB_STRIP: ReadonlyArray<{ label: string; keys: readonly string[] }> = [
  { label: "新手", keys: ["Beginner", "ALL"] },
  { label: "劍士", keys: ["Warrior", "ALL"] },
  { label: "法師", keys: ["Magician", "ALL"] },
  { label: "弓箭手", keys: ["Archer", "ALL"] },
  { label: "盜賊", keys: ["Thief", "ALL"] },
  { label: "海盜", keys: ["Pirate", "ALL"] },
];

export async function renderTooltipPng(
  payload: TooltipCardPayload,
  iconPngBytes?: Uint8Array | null,
): Promise<Uint8Array> {
  await initTooltipFontAtlas();
  const decodedIcon = iconPngBytes ? await decodePngRgba(iconPngBytes) : null;

  const scLines = payload.sc ? wrapTextLines(`卷軸／加工：${payload.sc}`, INNER_WIDTH) : [];
  const bsRows = Math.ceil(payload.bs.length / 2);
  const hasPriceDrop = payload.pp != null && payload.pp > payload.p;

  const iconBoxSize = 72;
  let totalH = 12; // top pad
  totalH += 16; // title
  totalH += 15; // (道具等級)
  if (payload.cr) totalH += 15; // 已加工
  totalH += 6;
  totalH += iconBoxSize + 8; // icon box + gap (5 right-side lines fit cleanly if price drop)
  totalH += 18; // job strip
  totalH += 10; // divider
  totalH += 16; // 裝備分類
  totalH += bsRows * 16; // 2-col base stats
  totalH += scLines.length * 16; // scroll/craft
  if (payload.pt.length > 0) {
    totalH += 10; // divider
    totalH += 16; // 潛能明細 header
    totalH += payload.pt.length * 15;
  }
  totalH += 24; // bottom brand bar + padding

  const canvas = new PixelCanvas(CARD_WIDTH, totalH);
  const titleCol = gradeColor(payload.g);
  const frameCol = gradeFrameColor(payload.g);

  // Dark MapleStory tooltip gradient background
  for (let y = 0; y < totalH; y++) {
    const t = y / totalH;
    const r = Math.round(23 - t * 7);
    const g = Math.round(30 - t * 8);
    const b = Math.round(45 - t * 9);
    canvas.fillRect(0, y, CARD_WIDTH, 1, [r, g, b]);
  }
  // Subtle top header grade glow
  canvas.fillRect(3, 3, CARD_WIDTH - 6, 30, frameCol, 28);

  // Classic MapleStory double bevel + grade-tinted inner border + corner pixels
  canvas.strokeRect(0, 0, CARD_WIDTH, totalH, [200, 212, 228]);
  canvas.strokeRect(1, 1, CARD_WIDTH - 2, totalH - 2, [12, 16, 24]);
  canvas.strokeRect(2, 2, CARD_WIDTH - 4, totalH - 4, frameCol, 210);
  canvas.fillRect(3, 3, 3, 3, titleCol);
  canvas.fillRect(CARD_WIDTH - 6, 3, 3, 3, titleCol);
  canvas.fillRect(3, totalH - 6, 3, 3, titleCol);
  canvas.fillRect(CARD_WIDTH - 6, totalH - 6, 3, 3, titleCol);

  let y = 12;

  // 1. Centered Item Title + Grade + Crafted
  canvas.drawCenteredText(y, payload.t, titleCol);
  y += 16;

  const subLabel = payload.g ? `(${payload.g}道具)` : "(一般道具)";
  canvas.drawCenteredText(y, subLabel, [203, 213, 225]);
  y += 15;

  if (payload.cr) {
    canvas.drawCenteredText(y, "已加工", [251, 146, 60]);
    y += 15;
  }
  y += 4;

  // 2. Left 72x72 Icon Box + Right Trading Summary
  const iconX = PAD_X;
  const iconY = y;
  canvas.fillRect(iconX, iconY, iconBoxSize, iconBoxSize, [212, 218, 226]);
  canvas.strokeRect(iconX, iconY, iconBoxSize, iconBoxSize, frameCol);
  canvas.strokeRect(iconX + 1, iconY + 1, iconBoxSize - 2, iconBoxSize - 2, [238, 242, 247]);
  if (decodedIcon) {
    canvas.blitRgbaFitted(decodedIcon, iconX, iconY, iconBoxSize);
  } else {
    canvas.drawText(iconX + 24, iconY + 30, "ITEM", [100, 116, 139], false);
  }

  const rightX = iconX + iconBoxSize + 12;
  const rightW = CARD_WIDTH - rightX - PAD_X;
  let ry = iconY + 1;

  if (hasPriceDrop) {
    const dropPct = Math.round(((payload.pp! - payload.p) / payload.pp!) * 100);
    canvas.drawText(
      rightX,
      ry,
      `降價: ${formatMesoCompact(payload.p)} (-${dropPct}%)`,
      [74, 222, 128],
      true,
      rightW,
    );
    ry += 15;
    const origStr = `原價: ${formatMesoCompact(payload.pp!)}`;
    const origW = canvas.drawText(rightX, ry, origStr, [148, 163, 184], false, rightW);
    canvas.fillRect(rightX, ry + 6, origW, 1, [148, 163, 184], 200);
    ry += 14;
  } else {
    canvas.drawText(rightX, ry, `最低價: ${formatMesoCompact(payload.p)}`, [253, 224, 71], true, rightW);
    ry += 18;
  }

  if (payload.a != null && payload.a > 0) {
    const diffPct = Math.round(((payload.p - payload.a) / payload.a) * 100);
    const diffStr = diffPct <= 0 ? `均價: 低於 ${Math.abs(diffPct)}%` : `均價: 高於 ${diffPct}%`;
    const diffCol: Rgb = diffPct <= 0 ? [74, 222, 128] : [248, 113, 113];
    canvas.drawText(rightX, ry, diffStr, diffCol, true, rightW);
  } else {
    canvas.drawText(rightX, ry, "均價: 暫無紀錄", [148, 163, 184], true, rightW);
  }
  ry += hasPriceDrop ? 15 : 18;

  canvas.drawText(rightX, ry, `在售件數: ${payload.c} 件`, [226, 232, 240], true, rightW);
  ry += hasPriceDrop ? 15 : 18;

  canvas.drawText(rightX, ry, `達標: ${payload.m}`, [251, 191, 36], true, rightW);

  y = iconY + iconBoxSize + 8;

  // 3. Classic MapleStory Job Strip
  const jobSet = new Set(payload.j.map((j) => j.trim()));
  const allAllowed = jobSet.size === 0 || jobSet.has("ALL") || jobSet.has("Common");
  let jx = PAD_X;
  const jobGap = 11;
  for (const job of JOB_STRIP) {
    const ok = allAllowed || job.keys.some((k) => jobSet.has(k));
    const col: Rgb = ok ? [255, 255, 255] : [230, 74, 74];
    const adv = canvas.drawText(jx, y, job.label, col);
    jx += adv + jobGap;
  }
  y += 16;

  // Divider 1
  canvas.drawDashedHLine(PAD_X, y + 3, INNER_WIDTH, [90, 108, 130]);
  y += 10;

  // 4. Equipment Category + Base Stats + Scroll/Craft
  canvas.drawText(PAD_X, y, `裝備分類：${payload.st}`, [241, 245, 249]);
  y += 16;

  const colW = Math.floor(INNER_WIDTH / 2);
  for (let i = 0; i < payload.bs.length; i += 2) {
    canvas.drawText(PAD_X, y, payload.bs[i], [226, 232, 240], true, colW - 4);
    if (i + 1 < payload.bs.length) {
      canvas.drawText(PAD_X + colW, y, payload.bs[i + 1], [226, 232, 240], true, colW - 4);
    }
    y += 16;
  }

  for (const line of scLines) {
    canvas.drawText(PAD_X, y, line, [147, 197, 253], true, INNER_WIDTH);
    y += 16;
  }

  // 5. Potential Section
  if (payload.pt.length > 0) {
    canvas.drawDashedHLine(PAD_X, y + 3, INNER_WIDTH, [90, 108, 130]);
    y += 10;
    const potHeader = payload.g ? `潛能明細 [${payload.g}]` : "潛能明細";
    canvas.drawText(PAD_X, y, potHeader, titleCol);
    y += 16;
    for (const pLine of payload.pt) {
      canvas.drawText(PAD_X + 6, y, pLine, [253, 230, 138], true, INNER_WIDTH - 6);
      y += 15;
    }
  }

  // 6. Footer Brand Bar
  canvas.fillRect(3, totalH - 20, CARD_WIDTH - 6, 17, [10, 14, 22]);
  canvas.drawText(PAD_X, totalH - 17, "PUMS 楓之谷交易所・撿便宜快報", [148, 163, 184]);

  const scaled = scaleRgba2xNearest(CARD_WIDTH, totalH, canvas.rgba);
  return encodeRgbaToPng(scaled.width, scaled.height, scaled.rgba);
}

const RANK_COLORS: Record<number, Rgb> = {
  1: [250, 204, 21],
  2: [226, 232, 240],
  3: [245, 158, 11],
  4: [148, 163, 184],
  5: [148, 163, 184],
};

/**
 * Renders a compact 5-in-1 "MapleStory Ranking Board" PNG (460px logical -> 920px @2x output)
 * for Fixed-Time Top-5 Lowest-Price Summary dispatches.
 */
export async function renderTop5BoardPng(
  board: Top5BoardPayload,
  iconBytesList: ReadonlyArray<Uint8Array | null | undefined>,
): Promise<Uint8Array> {
  await initTooltipFontAtlas();
  const decodedIcons = await Promise.all(
    board.it.map((_, idx) => {
      const bytes = iconBytesList[idx];
      return bytes ? decodePngRgba(bytes) : Promise.resolve(null);
    }),
  );

  const headerH = 34;
  const rowH = 48;
  const footerH = 26;
  const totalH = headerH + board.it.length * rowH + footerH;
  const canvas = new PixelCanvas(BOARD_WIDTH, totalH);

  // Dark royal-navy base + classic gold-trimmed border
  canvas.fillRect(0, 0, BOARD_WIDTH, totalH, [16, 22, 34]);
  canvas.strokeRect(0, 0, BOARD_WIDTH, totalH, [212, 180, 96]);
  canvas.strokeRect(1, 1, BOARD_WIDTH - 2, totalH - 2, [10, 14, 22]);
  canvas.strokeRect(2, 2, BOARD_WIDTH - 4, totalH - 4, [72, 90, 118]);

  // Header band
  canvas.fillRect(3, 3, BOARD_WIDTH - 6, headerH - 3, [26, 38, 58]);
  canvas.fillRect(3, headerH - 1, BOARD_WIDTH - 6, 1, [212, 180, 96], 180);

  const firstRank = board.it[0]?.r ?? 1;
  const lastRank = board.it[board.it.length - 1]?.r ?? board.it.length;
  const titleText =
    firstRank > 1
      ? `【${board.jb}・${board.sl}】最低價看板 #${firstRank}-#${lastRank} (${board.ru})`
      : `【${board.jb}・${board.sl}】TOP ${lastRank} 最低價看板 (${board.ru})`;
  canvas.drawText(12, 11, titleText, [253, 224, 71], true, BOARD_WIDTH - 110);

  const tsLabel = `快照 ${board.ts}`;
  const tsW = canvas.measureText(tsLabel);
  canvas.drawText(BOARD_WIDTH - tsW - 12, 11, tsLabel, [148, 163, 184]);

  // Rows
  for (let i = 0; i < board.it.length; i++) {
    const item = board.it[i];
    const rowY = headerH + i * rowH;
    const rowBg: Rgb = i % 2 === 0 ? [20, 27, 41] : [15, 21, 33];
    canvas.fillRect(3, rowY, BOARD_WIDTH - 6, rowH, rowBg);
    if (i > 0) {
      canvas.drawDashedHLine(10, rowY, BOARD_WIDTH - 20, [52, 66, 88]);
    }

    // Rank pill (#1..#10)
    const rankCol = RANK_COLORS[item.r] ?? [148, 163, 184];
    canvas.fillRect(10, rowY + 13, 26, 22, [11, 15, 25]);
    canvas.strokeRect(10, rowY + 13, 26, 22, rankCol);
    const rankLabel = `#${item.r}`;
    const rankW = canvas.measureText(rankLabel);
    const rankX = 10 + Math.max(2, Math.floor((26 - rankW) / 2));
    canvas.drawText(rankX, rowY + 18, rankLabel, rankCol);

    // 40x40 Icon box
    const iconBox = 40;
    const iconX = 40;
    const iconY = rowY + 4;
    const itemFrameCol = gradeFrameColor(item.g);
    canvas.fillRect(iconX, iconY, iconBox, iconBox, [210, 216, 224]);
    canvas.strokeRect(iconX, iconY, iconBox, iconBox, itemFrameCol);
    const decoded = decodedIcons[i];
    if (decoded) {
      canvas.blitRgbaFitted(decoded, iconX, iconY, iconBox);
    } else {
      canvas.drawText(iconX + 8, iconY + 14, "ITEM", [100, 116, 139], false);
    }

    // Middle spec column (2 lines)
    const midX = 88;
    const midMaxW = 248;
    const titleCol = gradeColor(item.g);
    const gradeTag = item.g ? `[${item.g}] ` : "";
    const statusTag =
      item.tag === "CROWN"
        ? " ★蟬聯"
        : item.tag === "NEW"
          ? " ★新進"
          : item.tag === "DROP"
            ? ` ▼-${item.dropPct ?? 5}%`
            : "";
    const line1W = canvas.drawText(midX, rowY + 7, `${gradeTag}${item.t}`, titleCol, true, midMaxW - 56);
    if (statusTag) {
      const tagCol: Rgb = item.tag === "CROWN" ? [250, 204, 21] : [74, 222, 128];
      canvas.drawText(midX + line1W + 2, rowY + 7, statusTag, tagCol, true, midMaxW - line1W);
    }

    const line2Parts = [item.m, item.sc, item.pt].filter(Boolean).join("・");
    canvas.drawText(midX, rowY + 26, line2Parts, [203, 213, 225], true, midMaxW);

    // Right price + benchmark column (right-aligned)
    const priceStr = formatMesoCompact(item.p);
    const priceW = canvas.measureText(priceStr);
    canvas.drawText(
      BOARD_WIDTH - priceW - 12,
      rowY + 7,
      priceStr,
      item.tag === "DROP" ? [74, 222, 128] : [253, 224, 71],
    );

    let subRight = `在售 ${item.c} 件`;
    let subCol: Rgb = [148, 163, 184];
    if (item.a != null && item.a > 0) {
      const diffPct = Math.round(((item.p - item.a) / item.a) * 100);
      subRight = diffPct <= 0 ? `低均價 ${Math.abs(diffPct)}%` : `高均價 ${diffPct}%`;
      subCol = diffPct <= 0 ? [74, 222, 128] : [248, 113, 113];
    }
    const subW = canvas.measureText(subRight);
    canvas.drawText(BOARD_WIDTH - subW - 12, rowY + 26, subRight, subCol);
  }

  // Footer
  const footerY = headerH + board.it.length * rowH;
  canvas.fillRect(3, footerY, BOARD_WIDTH - 6, footerH - 3, [10, 14, 22]);
  canvas.drawText(12, footerY + 7, "PUMS 楓之谷交易所・點擊標題前往網頁即時篩選", [148, 163, 184]);

  const scaled = scaleRgba2xNearest(BOARD_WIDTH, totalH, canvas.rgba);
  return encodeRgbaToPng(scaled.width, scaled.height, scaled.rgba);
}
