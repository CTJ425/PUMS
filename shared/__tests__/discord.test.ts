import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALERT_COOLDOWN_MS,
  decryptSecret,
  encryptSecret,
  evaluatePriceAlertDecision,
  generateSixDigitCode,
  parseDiscordWebhookUrl,
  sha256Hex,
  timingSafeEqualStr,
} from "../discord.ts";

describe("Discord webhook validation & crypto (v0.5.0)", () => {
  const validUrl =
    "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

  it("accepts canonical Discord webhook URLs and masks preview safely", () => {
    const res = parseDiscordWebhookUrl(validUrl);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.url).toBe(validUrl);
      expect(res.webhookId).toBe("123456789012345678");
      expect(res.preview).toBe(".../webhooks/123456…/6789-_");
    }

    const legacyHost = parseDiscordWebhookUrl(validUrl.replace("discord.com", "discordapp.com"));
    expect(legacyHost.ok).toBe(true);
  });

  it("rejects SSRF, non-HTTPS, query params, and malformed webhook URLs", () => {
    expect(parseDiscordWebhookUrl("http://discord.com/api/webhooks/123456789012345678/" + "a".repeat(64)).ok).toBe(false);
    expect(parseDiscordWebhookUrl("https://evil.com/api/webhooks/123456789012345678/" + "a".repeat(64)).ok).toBe(false);
    expect(parseDiscordWebhookUrl(`${validUrl}?wait=true`).ok).toBe(false);
    expect(parseDiscordWebhookUrl("https://169.254.169.254/latest/meta-data/").ok).toBe(false);
    expect(parseDiscordWebhookUrl("https://discord.com/api/webhooks/123/short").ok).toBe(false);
  });

  it("round-trips AES-256-GCM encryption and rejects wrong keys", async () => {
    const secret = "test-session-secret-with-at-least-32-chars!!";
    const enc = await encryptSecret(validUrl, secret);
    expect(enc.startsWith("v1.")).toBe(true);
    expect(enc).not.toContain("123456789012345678");

    expect(await decryptSecret(enc, secret)).toBe(validUrl);
    expect(await decryptSecret(enc, "wrong-secret-key")).toBeNull();
  });

  it("generates valid 6-digit verification codes and constant-time compares SHA-256 hashes", async () => {
    for (let i = 0; i < 20; i++) {
      expect(generateSixDigitCode()).toMatch(/^\d{6}$/);
    }
    const h1 = await sha256Hex("user1:123456");
    const h2 = await sha256Hex("user1:123456");
    const h3 = await sha256Hex("user1:654321");
    expect(timingSafeEqualStr(h1, h2)).toBe(true);
    expect(timingSafeEqualStr(h1, h3)).toBe(false);
  });

  it("enforces hysteresis, lower-price retrigger, cooldown, and re-arm on alert decisions", () => {
    const t0 = Date.parse("2026-11-30T00:00:00Z");

    // First hit below target -> trigger
    expect(
      evaluatePriceAlertDecision({
        minPrice: 90_000_000,
        targetPrice: 100_000_000,
        lastAlertedAt: null,
        lastAlertedPrice: null,
        nowMs: t0,
      }),
    ).toBe("trigger");

    // Same price within cooldown -> skip
    expect(
      evaluatePriceAlertDecision({
        minPrice: 90_000_000,
        targetPrice: 100_000_000,
        lastAlertedAt: new Date(t0).toISOString(),
        lastAlertedPrice: 90_000_000,
        nowMs: t0 + 10 * 60_000,
      }),
    ).toBe("skip");

    // Even lower price within cooldown -> trigger immediately
    expect(
      evaluatePriceAlertDecision({
        minPrice: 85_000_000,
        targetPrice: 100_000_000,
        lastAlertedAt: new Date(t0).toISOString(),
        lastAlertedPrice: 90_000_000,
        nowMs: t0 + 10 * 60_000,
      }),
    ).toBe("trigger");

    // Same price after cooldown elapsed -> trigger
    expect(
      evaluatePriceAlertDecision({
        minPrice: 90_000_000,
        targetPrice: 100_000_000,
        lastAlertedAt: new Date(t0).toISOString(),
        lastAlertedPrice: 90_000_000,
        nowMs: t0 + DEFAULT_ALERT_COOLDOWN_MS + 1000,
      }),
    ).toBe("trigger");

    // Price rises above target after previous alert -> rearm
    expect(
      evaluatePriceAlertDecision({
        minPrice: 120_000_000,
        targetPrice: 100_000_000,
        lastAlertedAt: new Date(t0).toISOString(),
        lastAlertedPrice: 90_000_000,
        nowMs: t0 + 5 * 60_000,
      }),
    ).toBe("rearm");
  });
});
