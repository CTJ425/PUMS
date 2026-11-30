import type { TooltipCardPayload } from "./tooltipCard.ts";
import { ATLAS_GLYPH_HEIGHT, lookupTooltipGlyph } from "./tooltipFontAtlas.ts";

const CARD_WIDTH = 340;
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
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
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
      if (bitDepth !== 8 || interlace !== 0) return null;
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

  const bpp =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 3 ? 1 : 0;
  if (bpp === 0) return null;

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

  const stride = width * bpp;
  if (raw.length < height * (1 + stride)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (1 + stride)];
    const rowIn = y * (1 + stride) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
      let outVal = val;
      if (filter === 1) outVal = (val + a) & 0xff;
      else if (filter === 2) outVal = (val + b) & 0xff;
      else if (filter === 3) outVal = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) outVal = (val + paethPredictor(a, b, c)) & 0xff;
      recon[rowOut + x] = outVal;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = recon[i * 4];
      rgba[dst + 1] = recon[i * 4 + 1];
      rgba[dst + 2] = recon[i * 4 + 2];
      rgba[dst + 3] = recon[i * 4 + 3];
    } else if (colorType === 2) {
      rgba[dst] = recon[i * 3];
      rgba[dst + 1] = recon[i * 3 + 1];
      rgba[dst + 2] = recon[i * 3 + 2];
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const g = recon[i * 2];
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = recon[i * 2 + 1];
    } else if (colorType === 3 && plte) {
      const idx = recon[i];
      if (idx * 3 + 2 < plte.length) {
        rgba[dst] = plte[idx * 3];
        rgba[dst + 1] = plte[idx * 3 + 1];
        rgba[dst + 2] = plte[idx * 3 + 2];
        rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }

  return { width, height, rgba };
}

type Rgb = readonly [number, number, number];

class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.rgba = new Uint8Array(width * height * 4);
  }

  setPixel(x: number, y: number, color: Rgb, alpha = 255): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || alpha <= 0) return;
    const idx = (y * this.width + x) * 4;
    if (alpha >= 255) {
      this.rgba[idx] = color[0];
      this.rgba[idx + 1] = color[1];
      this.rgba[idx + 2] = color[2];
      this.rgba[idx + 3] = 255;
      return;
    }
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
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.setPixel(px, py, color, alpha);
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, color: Rgb): void {
    this.fillRect(x, y, w, 1, color);
    this.fillRect(x, y + h - 1, w, 1, color);
    this.fillRect(x, y, 1, h, color);
    this.fillRect(x + w - 1, y, 1, h, color);
  }

  drawDashedHLine(x: number, y: number, w: number, color: Rgb): void {
    for (let dx = 0; dx < w; dx += 4) {
      this.fillRect(x + dx, y, Math.min(2, w - dx), 1, color);
    }
  }

  measureText(text: string, bold = false): number {
    let w = 0;
    for (const ch of text) {
      const glyph = lookupTooltipGlyph(ch);
      w += glyph ? glyph.width : 6;
    }
    return bold && w > 0 ? w + 1 : w;
  }

  drawText(x: number, y: number, text: string, color: Rgb, bold = false, maxWidth?: number): number {
    let curX = x;
    const limitX = maxWidth != null ? x + maxWidth : this.width;
    for (const ch of text) {
      const glyph = lookupTooltipGlyph(ch);
      const adv = glyph ? glyph.width : 6;
      if (curX + adv > limitX) break;
      if (glyph) {
        const passes = bold ? 2 : 1;
        for (let p = 0; p < passes; p++) {
          for (let r = 0; r < ATLAS_GLYPH_HEIGHT; r++) {
            const bits = glyph.rows[r];
            if (bits === 0) continue;
            for (let c = 0; c < glyph.width; c++) {
              if ((bits >> (glyph.width - 1 - c)) & 1) {
                this.setPixel(curX + c + p, y + r, color);
              }
            }
          }
        }
      }
      curX += adv;
    }
    return curX - x;
  }

  drawCenteredText(y: number, text: string, color: Rgb, bold = false): void {
    const w = this.measureText(text, bold);
    const x = Math.max(PAD_X, Math.floor((this.width - w) / 2));
    this.drawText(x, y, text, color, bold, this.width - PAD_X * 2);
  }

  blitRgbaScaled(
    src: { width: number; height: number; rgba: Uint8Array },
    dstX: number,
    dstY: number,
    boxSize: number,
  ): void {
    const maxScale = Math.max(1, Math.floor((boxSize - 8) / Math.max(src.width, src.height)));
    const scale = Math.min(2, maxScale);
    const drawW = src.width * scale;
    const drawH = src.height * scale;
    const startX = dstX + Math.floor((boxSize - drawW) / 2);
    const startY = dstY + Math.floor((boxSize - drawH) / 2);
    for (let sy = 0; sy < src.height; sy++) {
      for (let sx = 0; sx < src.width; sx++) {
        const sIdx = (sy * src.width + sx) * 4;
        const a = src.rgba[sIdx + 3];
        if (a < 10) continue;
        const col: Rgb = [src.rgba[sIdx], src.rgba[sIdx + 1], src.rgba[sIdx + 2]];
        this.fillRect(startX + sx * scale, startY + sy * scale, scale, scale, col, a);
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

function wrapTextLines(text: string, maxW: number): string[] {
  const lines: string[] = [];
  let cur = "";
  let curW = 0;
  for (const ch of text) {
    const g = lookupTooltipGlyph(ch);
    const w = g ? g.width : 6;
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
  const decodedIcon = iconPngBytes ? await decodePngRgba(iconPngBytes) : null;

  // Measure dynamic height before allocating pixel buffer
  const scLines = payload.sc ? wrapTextLines(`卷軸／加工：${payload.sc}`, INNER_WIDTH) : [];
  const bsRows = Math.ceil(payload.bs.length / 2);

  let totalH = 12; // top pad
  totalH += 16; // title
  totalH += 15; // (道具等級)
  if (payload.cr) totalH += 15; // 已加工
  totalH += 6;
  totalH += 72; // icon box (68) + margin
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

  // Dark translucent MapleStory tooltip background with subtle vertical gradient
  for (let y = 0; y < totalH; y++) {
    const t = y / totalH;
    const r = Math.round(23 - t * 6);
    const g = Math.round(30 - t * 7);
    const b = Math.round(44 - t * 8);
    canvas.fillRect(0, y, CARD_WIDTH, 1, [r, g, b]);
  }
  // Classic double bevel border
  canvas.strokeRect(0, 0, CARD_WIDTH, totalH, [195, 208, 224]);
  canvas.strokeRect(1, 1, CARD_WIDTH - 2, totalH - 2, [14, 18, 26]);
  canvas.strokeRect(2, 2, CARD_WIDTH - 4, totalH - 4, [65, 80, 102]);

  let y = 12;

  // 1. Centered Item Title + Grade + Crafted
  const titleCol = gradeColor(payload.g);
  canvas.drawCenteredText(y, payload.t, titleCol, true);
  y += 16;

  const subLabel = payload.g ? `(${payload.g}道具)` : "(一般道具)";
  canvas.drawCenteredText(y, subLabel, [203, 213, 225]);
  y += 15;

  if (payload.cr) {
    canvas.drawCenteredText(y, "已加工", [251, 146, 60], true);
    y += 15;
  }
  y += 4;

  // 2. Left 68x68 Icon Box + Right Trading Summary
  const iconBoxSize = 68;
  const iconX = PAD_X;
  const iconY = y;
  canvas.fillRect(iconX, iconY, iconBoxSize, iconBoxSize, [212, 218, 226]);
  canvas.strokeRect(iconX, iconY, iconBoxSize, iconBoxSize, [130, 142, 158]);
  canvas.strokeRect(iconX + 1, iconY + 1, iconBoxSize - 2, iconBoxSize - 2, [238, 242, 247]);
  if (decodedIcon) {
    canvas.blitRgbaScaled(decodedIcon, iconX, iconY, iconBoxSize);
  } else {
    canvas.drawText(iconX + 14, iconY + 28, "ITEM", [100, 116, 139], true);
  }

  const rightX = iconX + iconBoxSize + 12;
  const rightW = CARD_WIDTH - rightX - PAD_X;
  let ry = iconY + 2;

  if (payload.pp != null && payload.pp > payload.p) {
    canvas.drawText(
      ry,
      ry,
      "",
      [0, 0, 0],
    );
    canvas.drawText(rightX, ry, `降價: ${formatMesoCompact(payload.p)}`, [74, 222, 128], true, rightW);
  } else {
    canvas.drawText(rightX, ry, `最低價: ${formatMesoCompact(payload.p)}`, [253, 224, 71], true, rightW);
  }
  ry += 17;

  if (payload.a != null && payload.a > 0) {
    const diffPct = Math.round(((payload.p - payload.a) / payload.a) * 100);
    const diffStr =
      diffPct <= 0 ? `均價: 低於 ${Math.abs(diffPct)}%` : `均價: 高於 ${diffPct}%`;
    const diffCol: Rgb = diffPct <= 0 ? [74, 222, 128] : [248, 113, 113];
    canvas.drawText(rightX, ry, diffStr, diffCol, false, rightW);
  } else {
    canvas.drawText(rightX, ry, "均價: 暫無紀錄", [148, 163, 184], false, rightW);
  }
  ry += 17;

  canvas.drawText(rightX, ry, `在售件數: ${payload.c} 件`, [226, 232, 240], false, rightW);
  ry += 17;

  canvas.drawText(rightX, ry, `達標: ${payload.m}`, [251, 191, 36], true, rightW);

  y = iconY + iconBoxSize + 8;

  // 3. Classic MapleStory Job Strip
  const jobSet = new Set(payload.j.map((j) => j.trim()));
  const allAllowed = jobSet.size === 0 || jobSet.has("ALL") || jobSet.has("Common");
  let jx = PAD_X;
  const jobGap = 11;
  for (const job of JOB_STRIP) {
    const ok = allAllowed || job.keys.some((k) => jobSet.has(k));
    const col: Rgb = ok ? [255, 255, 255] : [220, 68, 68];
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
    canvas.drawText(PAD_X, y, payload.bs[i], [226, 232, 240], false, colW - 4);
    if (i + 1 < payload.bs.length) {
      canvas.drawText(PAD_X + colW, y, payload.bs[i + 1], [226, 232, 240], false, colW - 4);
    }
    y += 16;
  }

  for (const line of scLines) {
    canvas.drawText(PAD_X, y, line, [147, 197, 253], false, INNER_WIDTH);
    y += 16;
  }

  // 5. Potential Section
  if (payload.pt.length > 0) {
    canvas.drawDashedHLine(PAD_X, y + 3, INNER_WIDTH, [90, 108, 130]);
    y += 10;
    const potHeader = payload.g ? `潛能明細 [${payload.g}]` : "潛能明細";
    canvas.drawText(PAD_X, y, potHeader, titleCol, true);
    y += 16;
    for (const pLine of payload.pt) {
      canvas.drawText(PAD_X + 6, y, pLine, [253, 230, 138], false, INNER_WIDTH - 6);
      y += 15;
    }
  }

  // 6. Footer Brand Bar
  canvas.fillRect(3, totalH - 20, CARD_WIDTH - 6, 17, [10, 14, 22]);
  canvas.drawText(PAD_X, totalH - 17, "PUMS 楓之谷交易所・撿便宜快報", [148, 163, 184]);

  return encodeRgbaToPng(CARD_WIDTH, totalH, canvas.rgba);
}
