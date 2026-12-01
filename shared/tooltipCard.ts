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

const MAX_ENCODED_LEN = 1800;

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

async function hmacSha256Truncated(message: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`pums-tooltip-v1:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toBase64Url(new Uint8Array(sigBuf).slice(0, 16));
}

export async function signTooltipPayload(encoded: string, secret: string): Promise<string> {
  return hmacSha256Truncated(encoded, secret);
}

export async function verifyTooltipSignature(
  encoded: string,
  sig: string,
  secret: string,
): Promise<boolean> {
  if (!encoded || !sig || !secret) return false;
  const expected = await hmacSha256Truncated(encoded, secret);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  return diff === 0;
}

export async function buildSignedTooltipUrl(
  baseAppUrl: string,
  payload: TooltipCardPayload,
  secret: string,
): Promise<string> {
  const base = baseAppUrl.trim().replace(/\/+$/, "");
  const encoded = encodeTooltipPayload(payload);
  const sig = await signTooltipPayload(encoded, secret);
  return `${base}/api/card/tooltip?d=${encoded}&s=${sig}`;
}
