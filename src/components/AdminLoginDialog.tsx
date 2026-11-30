import { useEffect, useRef, useState } from "react";
import { Lock, X } from "lucide-react";

interface AdminLoginDialogProps {
  open: boolean;
  initialError?: string | null;
  onClose: () => void;
  onLogin: (username: string, password: string) => Promise<void>;
}

export function AdminLoginDialog({
  open,
  initialError,
  onClose,
  onLogin,
}: AdminLoginDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const wasOpenRef = useRef(false);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!wasOpenRef.current) {
        setPassword("");
        setErrorMsg(initialError ?? null);
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
    wasOpenRef.current = open;
  }, [open, initialError]);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onLogin(username.trim(), password);
      setPassword("");
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "登入失敗，請檢查帳號與密碼。");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="admin-login-title"
      onClose={() => {
        if (openRef.current) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="w-[min(92vw,24rem)] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Lock size={16} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
            <h1 id="admin-login-title" className="text-sm font-bold">
              管理員登入
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉登入視窗"
            className="rounded p-1 hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <p className="mb-3 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          登入後可管理共用追蹤清單、設定各職業 Discord 自動推送規則，以及檢視 API 效能與系統日誌。
        </p>

        <div className="space-y-2.5 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold">管理員帳號</span>
            <input
              type="text"
              required
              autoComplete="username"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="輸入管理員帳號"
              className="w-full rounded-md border px-2.5 py-1.5 text-xs"
              style={{
                borderColor: "var(--border)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </label>

          <label className="block space-y-1">
            <span className="font-semibold">管理員密碼</span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="輸入密碼"
              className="w-full rounded-md border px-2.5 py-1.5 text-xs"
              style={{
                borderColor: "var(--border)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
          </label>

          <div
            role="status"
            className={errorMsg ? "rounded border px-2.5 py-1.5 text-xs font-medium" : "visually-hidden"}
            style={{
              borderColor: "var(--negative)",
              color: "var(--negative)",
              backgroundColor: "var(--negative-soft)",
            }}
          >
            {errorMsg ?? ""}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border px-3 py-1.5 font-medium"
              style={{ borderColor: "var(--border)" }}
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !username.trim() || !password}
              className="rounded px-4 py-1.5 font-semibold disabled:opacity-50"
              style={{
                backgroundColor: "var(--accent-cta)",
                color: "var(--accent-ink)",
              }}
            >
              {submitting ? "驗證中..." : "登入"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
