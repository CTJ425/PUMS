import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { getStoredWatchlistKey } from "../lib/api.ts";

interface WatchlistKeyDialogProps {
  open: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  onSave: (key: string) => void;
}

export function WatchlistKeyDialog({
  open,
  errorMessage,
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
          <h2 id="wl-key-title" className="text-base font-bold">
            輸入追蹤清單編輯金鑰
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉視窗"
            className="rounded p-1 hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          瀏覽商品與查看走勢不需要任何金鑰；只有新增、修改目標價或刪除共用追蹤清單時，才需要輸入擁有者的編輯密碼驗證身分。
        </p>

        {errorMessage && (
          <div
            role="alert"
            className="rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              borderColor: "var(--negative)",
              backgroundColor: "var(--negative-soft)",
              color: "var(--negative)",
            }}
          >
            {errorMessage}
          </div>
        )}

        <input
          type="password"
          autoComplete="current-password"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder="輸入編輯金鑰（留空並儲存可清除本機紀錄）"
          aria-label="追蹤清單編輯金鑰"
          autoFocus
          className="w-full rounded-lg border px-3 py-1.5 text-sm"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{ borderColor: "var(--border)" }}
          >
            取消
          </button>
          <button
            type="submit"
            className="rounded-lg px-4 py-1.5 text-xs font-semibold"
            style={{
              backgroundColor: "var(--accent-cta)",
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
