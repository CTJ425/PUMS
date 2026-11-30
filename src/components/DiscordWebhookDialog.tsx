import { useEffect, useRef, useState } from "react";
import { Bell, CheckCircle2, ShieldCheck, Trash2, X } from "lucide-react";
import type { DiscordUser, DiscordWebhookStatus } from "../../shared/types.ts";

interface DiscordWebhookDialogProps {
  open: boolean;
  user: DiscordUser | null;
  webhook: DiscordWebhookStatus;
  onClose: () => void;
  onRequestVerify: (webhookUrl: string) => Promise<DiscordWebhookStatus>;
  onConfirmVerify: (code: string) => Promise<DiscordWebhookStatus>;
  onToggleEnabled: (enabled: boolean) => Promise<DiscordWebhookStatus>;
  onRemoveWebhook: () => Promise<DiscordWebhookStatus>;
}

export function DiscordWebhookDialog({
  open,
  user,
  webhook,
  onClose,
  onRequestVerify,
  onConfirmVerify,
  onToggleEnabled,
  onRemoveWebhook,
}: DiscordWebhookDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const wasOpenRef = useRef(false);

  const [urlInput, setUrlInput] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!wasOpenRef.current) {
        setUrlInput("");
        setCodeInput("");
        setStatusMsg(null);
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");
    if ("closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) onClose();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [onClose]);

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || busy) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onRequestVerify(urlInput.trim());
      setCodeInput("");
      setStatusMsg({
        kind: "ok",
        text: "已發送 6 位數驗證碼至該 Discord 頻道，請於 10 分鐘內輸入完成驗證。",
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "發送驗證碼失敗。",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeInput.trim() || busy) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onConfirmVerify(codeInput.trim());
      setCodeInput("");
      setUrlInput("");
      setStatusMsg({ kind: "ok", text: "Discord Webhook 驗證成功，低價提醒已自動啟用！" });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "驗證失敗。",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const next = await onToggleEnabled(!webhook.enabled);
      setStatusMsg({
        kind: "ok",
        text: next.enabled ? "已開啟 Discord 低價推送通知。" : "已暫停 Discord 推送通知。",
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "切換通知狀態失敗。",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (busy) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onRemoveWebhook();
      setUrlInput("");
      setCodeInput("");
      setStatusMsg({ kind: "ok", text: "已移除綁定的 Discord Webhook。" });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "移除失敗。",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="dc-webhook-dialog-title"
      onClose={() => {
        if (openRef.current) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="flex w-[min(92vw,30rem)] flex-col overflow-hidden">
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border)" }}
        >
          <div className="flex items-center gap-2">
            <Bell size={16} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
            <h1 id="dc-webhook-dialog-title" className="text-sm font-bold">
              Discord 低價提醒通知設定
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉 Discord 通知設定視窗"
            className="rounded p-1 hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 p-4 text-xs">
          {user && (
            <div
              className="flex items-center justify-between rounded-lg border px-3 py-2"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            >
              <span style={{ color: "var(--text-secondary)" }}>已登入 Discord 帳號</span>
              <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                {user.globalName || user.username}
              </span>
            </div>
          )}

          {/* Current Webhook Status */}
          {webhook.configured && (
            <div
              className="space-y-2 rounded-lg border p-3"
              style={{
                borderColor: webhook.verified ? "var(--positive)" : "var(--border)",
                backgroundColor: "var(--bg-canvas)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  {webhook.verified ? (
                    <>
                      <CheckCircle2 size={14} aria-hidden="true" style={{ color: "var(--positive)" }} />
                      <span style={{ color: "var(--positive-ink)" }}>
                        {webhook.enabled ? "已驗證・推送啟用中" : "已驗證・已暫停推送"}
                      </span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={14} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
                      <span>待完成 6 位數驗證碼確認</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                  className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] hover:bg-[var(--bg-subtle)]"
                  style={{ borderColor: "var(--border)", color: "var(--negative)" }}
                >
                  <Trash2 size={11} aria-hidden="true" />
                  <span>移除</span>
                </button>
              </div>

              {webhook.preview && (
                <p className="font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Webhook：{webhook.preview}
                </p>
              )}

              {webhook.invalidReason && (
                <p className="text-[11px]" style={{ color: "var(--negative)" }}>
                  上次推送失敗（{webhook.invalidReason}），已自動暫停，請重新綁定有效的 Webhook。
                </p>
              )}

              {webhook.verified && (
                <div className="pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggle()}
                    className="rounded-md border px-3 py-1 font-semibold hover:bg-[var(--bg-subtle)]"
                    style={{
                      borderColor: "var(--border-strong)",
                      backgroundColor: "var(--bg-surface)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {webhook.enabled ? "暫停推送通知" : "重新啟用推送通知"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Step 1: Paste Webhook URL & Send Verification Code */}
          <form onSubmit={(e) => void handleSendCode(e)} className="space-y-2">
            <label htmlFor="dc-webhook-url" className="block font-semibold">
              步驟 1：貼上您的 Discord 頻道 Webhook 網址
            </label>
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              在 Discord 頻道設定 → 整合 → Webhook 中建立並複製網址（僅接受{" "}
              <code>https://discord.com/api/webhooks/...</code>）。系統會以 AES-GCM 加密儲存。
            </p>
            <div className="flex gap-1.5">
              <input
                id="dc-webhook-url"
                type="url"
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://discord.com/api/webhooks/..."
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-xs"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="submit"
                disabled={busy || !urlInput.trim()}
                className="shrink-0 rounded-md px-3 py-1.5 font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: "var(--accent-cta)",
                  color: "var(--accent-ink)",
                }}
              >
                發送驗證碼
              </button>
            </div>
          </form>

          {/* Step 2: Confirm 6-Digit Code */}
          {webhook.pendingVerification && (
            <form
              onSubmit={(e) => void handleConfirmCode(e)}
              className="space-y-2 rounded-lg border p-3"
              style={{ borderColor: "var(--accent)", backgroundColor: "var(--accent-soft)" }}
            >
              <label htmlFor="dc-webhook-code" className="block font-semibold" style={{ color: "var(--accent-text)" }}>
                步驟 2：輸入 Discord 頻道收到的 6 位數驗證碼
              </label>
              <div className="flex gap-1.5">
                <input
                  id="dc-webhook-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  placeholder="6 位數字"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="tabular-nums w-32 rounded-md border px-2.5 py-1.5 text-center font-mono text-sm font-bold tracking-widest"
                  style={{
                    borderColor: "var(--border-strong)",
                    backgroundColor: "var(--bg-surface)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  disabled={busy || codeInput.length !== 6}
                  className="rounded-md px-3.5 py-1.5 font-semibold disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--accent-cta)",
                    color: "var(--accent-ink)",
                  }}
                >
                  確認驗證
                </button>
              </div>
            </form>
          )}

          {/* Persistent Live Status Region */}
          <div
            role="status"
            className={statusMsg ? "rounded-md border px-2.5 py-2 text-xs font-medium" : "visually-hidden"}
            style={{
              borderColor:
                statusMsg?.kind === "error" ? "var(--negative)" : "var(--positive)",
              color:
                statusMsg?.kind === "error" ? "var(--negative)" : "var(--positive-ink)",
              backgroundColor:
                statusMsg?.kind === "error" ? "var(--negative-soft)" : "var(--positive-soft)",
            }}
          >
            {statusMsg?.text ?? ""}
          </div>
        </div>
      </div>
    </dialog>
  );
}
