import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { getStoredWatchlistKey } from "../lib/api.ts";

interface WatchlistKeyDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (key: string) => void;
}

export function WatchlistKeyDialog({
  open,
  onClose,
  onSave,
}: WatchlistKeyDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [val, setVal] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setVal(getStoredWatchlistKey());
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="wl-key-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form
        className="w-full max-w-md space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(val);
        }}
      >
        <div className="flex items-center justify-between">
          <h1 id="wl-key-title" className="text-base font-bold">
            設定追蹤清單寫入金鑰
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉視窗"
            className="rounded p-1"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          瀏覽搜尋與查看走勢不需金鑰；新增、修改或刪除共用 Supabase 追蹤清單時，伺服器會驗證此{" "}
          <code>X-Watchlist-Key</code>（對應 Cloudflare 環境變數 <code>WATCHLIST_WRITE_KEY</code>）。
        </p>

        <input
          type="password"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder="輸入寫入金鑰（留空並儲存可清除）"
          aria-label="追蹤清單寫入金鑰"
          autoFocus
          className="w-full rounded border px-3 py-1.5 text-sm"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
          }}
        />

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border px-3 py-1.5 text-xs font-medium"
            style={{ borderColor: "var(--border)" }}
          >
            取消
          </button>
          <button
            type="submit"
            className="rounded px-4 py-1.5 text-xs font-semibold"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            儲存金鑰
          </button>
        </div>
      </form>
    </dialog>
  );
}
