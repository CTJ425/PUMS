export interface TooltipCardPayload {
  /** zh-TW item title */
  t: string;
  /** Potential grade label ("稀有" | "罕見" | "傳說" | "特殊") */
  g?: string;
  /** Equipment subType label ("雙手劍", "鞋子", etc.) */
  st: string;
  /** Applicable job codes (e.g. ["Warrior"] or ["ALL"]) */
  j: string[];
  /** Current lowest price */
  p: number;
  /** Previous pushed price (if price_drop) */
  pp?: number;
  /** 30d avg benchmark price */
  a?: number;
  /** On-sale count */
  c: number;
  /** Matched threshold metric label (e.g. "物攻 +30") */
  m: string;
  /** Scroll / crafting summary */
  sc: string;
  /** Whether item is crafted */
  cr?: boolean;
  /** Non-zero base equipment stats */
  bs: string[];
  /** Decoded potential lines */
  pt: string[];
  /** Sanitized upstream item icon filename (e.g. "item_1402009.png") */
  ic?: string;
  /** Korean item name for dictionary icon fallback */
  ko?: string;
  /** Item code for dictionary icon fallback */
  cd?: string;
}

export interface Top5BoardItem {
  /** Rank 1..5 */
  r: number;
  /** zh-TW item title */
  t: string;
  /** Potential grade label */
  g?: string;
  /** Equipment subType label */
  st: string;
  /** Current lowest price */
  p: number;
  /** 30d avg benchmark price */
  a?: number;
  /** On-sale count */
  c: number;
  /** Matched threshold metric label */
  m: string;
  /** Compact scroll/craft summary */
  sc: string;
  /** Compact 1-line potential summary */
  pt: string;
  /** Status badge vs previous summary */
  tag?: "NEW" | "DROP" | "CROWN" | "HOLD";
  /** Percentage drop vs previous summary (when tag === "DROP") */
  dropPct?: number;
  /** Upstream icon filename */
  ic?: string;
  /** Korean item name fallback */
  ko?: string;
  /** Item code fallback */
  cd?: string;
}

export interface Top5BoardPayload {
  /** Job label zh-TW (e.g. "劍士") */
  jb: string;
  /** Slot label zh-TW ("武器" | "防具／飾品") */
  sl: string;
  /** Rule summary (e.g. "物攻 ≥ 28") */
  ru: string;
  /** Snapshot timestamp label (e.g. "21:00 TST") */
  ts: string;
  /** 1..5 ranked items */
  it: Top5BoardItem[];
}

export const MAX_ENCODED_LEN = 1800;

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(b64u: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(b64u)) return null;
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function runStreamBytes(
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

export function encodeTooltipPayload(payload: TooltipCardPayload): string {
  const json = JSON.stringify(payload);
  return toBase64Url(new TextEncoder().encode(json));
}

export function decodeTooltipPayload(encoded: string): TooltipCardPayload | null {
  if (!encoded || encoded.length > MAX_ENCODED_LEN) return null;
  const bytes = fromBase64Url(encoded);
  if (!bytes) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.t !== "string" || !obj.t.trim() || obj.t.length > 80) return null;
  if (typeof obj.st !== "string" || !obj.st.trim() || obj.st.length > 32) return null;
  if (typeof obj.p !== "number" || !Number.isFinite(obj.p) || obj.p < 0) return null;
  if (typeof obj.c !== "number" || !Number.isFinite(obj.c) || obj.c < 0) return null;
  if (typeof obj.m !== "string" || obj.m.length > 48) return null;
  if (typeof obj.sc !== "string" || obj.sc.length > 80) return null;
  if (!Array.isArray(obj.j) || obj.j.length > 8 || obj.j.some((v) => typeof v !== "string")) {
    return null;
  }
  if (!Array.isArray(obj.bs) || obj.bs.length > 16 || obj.bs.some((v) => typeof v !== "string")) {
    return null;
  }
  if (!Array.isArray(obj.pt) || obj.pt.length > 5 || obj.pt.some((v) => typeof v !== "string")) {
    return null;
  }

  return {
    t: obj.t.trim(),
    ...(typeof obj.g === "string" && obj.g ? { g: obj.g.slice(0, 12) } : {}),
    st: obj.st.trim(),
    j: obj.j as string[],
    p: Math.trunc(obj.p),
    ...(typeof obj.pp === "number" && Number.isFinite(obj.pp) && obj.pp >= 0
      ? { pp: Math.trunc(obj.pp) }
      : {}),
    ...(typeof obj.a === "number" && Number.isFinite(obj.a) && obj.a > 0
      ? { a: Math.trunc(obj.a) }
      : {}),
    c: Math.trunc(obj.c),
    m: obj.m,
    sc: obj.sc,
    ...(obj.cr === true ? { cr: true } : {}),
    bs: (obj.bs as string[]).slice(0, 12),
    pt: (obj.pt as string[]).slice(0, 4),
    ...(typeof obj.ic === "string" && /^[^/\\?#]+\.png$/i.test(obj.ic) ? { ic: obj.ic } : {}),
    ...(typeof obj.ko === "string" && obj.ko.trim() && obj.ko.length <= 80
      ? { ko: obj.ko.trim() }
      : {}),
    ...(typeof obj.cd === "string" && obj.cd.trim() && obj.cd.length <= 24
      ? { cd: obj.cd.trim() }
      : {}),
  };
}

export async function encodeTop5BoardPayload(payload: Top5BoardPayload): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = await runStreamBytes(
    new CompressionStream("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    raw,
  );
  return toBase64Url(compressed);
}

const VALID_BOARD_TAGS = new Set(["NEW", "DROP", "CROWN", "HOLD"]);

export async function decodeTop5BoardPayload(encoded: string): Promise<Top5BoardPayload | null> {
  if (!encoded || encoded.length > MAX_ENCODED_LEN) return null;
  const compressed = fromBase64Url(encoded);
  if (!compressed) return null;
  let rawBytes: Uint8Array;
  try {
    rawBytes = await runStreamBytes(
      new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<
        Uint8Array,
        Uint8Array
      >,
      compressed,
    );
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.jb !== "string" || !obj.jb.trim() || obj.jb.length > 24) return null;
  if (typeof obj.sl !== "string" || !obj.sl.trim() || obj.sl.length > 24) return null;
  if (typeof obj.ru !== "string" || obj.ru.length > 48) return null;
  if (typeof obj.ts !== "string" || obj.ts.length > 32) return null;
  if (!Array.isArray(obj.it) || obj.it.length === 0 || obj.it.length > 5) return null;

  const items: Top5BoardItem[] = [];
  for (const rawItem of obj.it) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) return null;
    const it = rawItem as Record<string, unknown>;
    if (typeof it.r !== "number" || !Number.isInteger(it.r) || it.r < 1 || it.r > 10) return null;
    if (typeof it.t !== "string" || !it.t.trim() || it.t.length > 80) return null;
    if (typeof it.st !== "string" || !it.st.trim() || it.st.length > 32) return null;
    if (typeof it.p !== "number" || !Number.isFinite(it.p) || it.p < 0) return null;
    if (typeof it.c !== "number" || !Number.isFinite(it.c) || it.c < 0) return null;
    if (typeof it.m !== "string" || it.m.length > 48) return null;
    if (typeof it.sc !== "string" || it.sc.length > 80) return null;
    if (typeof it.pt !== "string" || it.pt.length > 100) return null;

    items.push({
      r: it.r,
      t: it.t.trim(),
      ...(typeof it.g === "string" && it.g ? { g: it.g.slice(0, 12) } : {}),
      st: it.st.trim(),
      p: Math.trunc(it.p),
      ...(typeof it.a === "number" && Number.isFinite(it.a) && it.a > 0
        ? { a: Math.trunc(it.a) }
        : {}),
      c: Math.trunc(it.c),
      m: it.m,
      sc: it.sc,
      pt: it.pt,
      ...(typeof it.tag === "string" && VALID_BOARD_TAGS.has(it.tag)
        ? { tag: it.tag as Top5BoardItem["tag"] }
        : {}),
      ...(typeof it.dropPct === "number" && Number.isFinite(it.dropPct) && it.dropPct > 0
        ? { dropPct: Math.trunc(it.dropPct) }
        : {}),
      ...(typeof it.ic === "string" && /^[^/\\?#]+\.png$/i.test(it.ic) ? { ic: it.ic } : {}),
      ...(typeof it.ko === "string" && it.ko.trim() && it.ko.length <= 80
        ? { ko: it.ko.trim() }
        : {}),
      ...(typeof it.cd === "string" && it.cd.trim() && it.cd.length <= 24
        ? { cd: it.cd.trim() }
        : {}),
    });
  }

  return {
    jb: obj.jb.trim(),
    sl: obj.sl.trim(),
    ru: obj.ru,
    ts: obj.ts,
    it: items,
  };
}

async function hmacSha256Truncated(
  domainPrefix: string,
  message: string,
  secret: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`${domainPrefix}${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toBase64Url(new Uint8Array(sigBuf).slice(0, 16));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function signTooltipPayload(encoded: string, secret: string): Promise<string> {
  return hmacSha256Truncated("pums-tooltip-v1:", encoded, secret);
}

export async function verifyTooltipSignature(
  encoded: string,
  sig: string,
  secret: string,
): Promise<boolean> {
  if (!encoded || !sig || !secret) return false;
  const expected = await signTooltipPayload(encoded, secret);
  return constantTimeEqual(expected, sig);
}

export async function buildSignedTooltipUrl(
  baseAppUrl: string,
  payload: TooltipCardPayload,
  secret: string,
): Promise<string> {
  const base = baseAppUrl.trim().replace(/\/+$/, "");
  let candidate: TooltipCardPayload = payload;
  let encoded = encodeTooltipPayload(candidate);
  const exceedsLimit = (enc: string) =>
    enc.length > MAX_ENCODED_LEN || `${base}/api/card/tooltip?d=${enc}&s=${"0".repeat(22)}`.length > 2048;

  if (exceedsLimit(encoded)) {
    candidate = {
      ...candidate,
      bs: candidate.bs.slice(0, 4),
      pt: candidate.pt.slice(0, 3),
    };
    encoded = encodeTooltipPayload(candidate);
  }
  if (exceedsLimit(encoded)) {
    const { ko: _ko, ...withoutKo } = candidate;
    candidate = { ...withoutKo, bs: [] };
    encoded = encodeTooltipPayload(candidate);
  }
  const sig = await signTooltipPayload(encoded, secret);
  return `${base}/api/card/tooltip?d=${encoded}&s=${sig}`;
}

export async function signBoardPayload(encoded: string, secret: string): Promise<string> {
  return hmacSha256Truncated("pums-board-v1:", encoded, secret);
}

export async function verifyBoardSignature(
  encoded: string,
  sig: string,
  secret: string,
): Promise<boolean> {
  if (!encoded || !sig || !secret) return false;
  const expected = await signBoardPayload(encoded, secret);
  return constantTimeEqual(expected, sig);
}

export async function buildSignedBoardUrl(
  baseAppUrl: string,
  payload: Top5BoardPayload,
  secret: string,
): Promise<string | null> {
  const base = baseAppUrl.trim().replace(/\/+$/, "");
  const encoded = await encodeTop5BoardPayload(payload);
  if (encoded.length > MAX_ENCODED_LEN) return null;
  const sig = await signBoardPayload(encoded, secret);
  return `${base}/api/card/board?d=${encoded}&s=${sig}`;
}
