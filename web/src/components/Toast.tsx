import { useEffect } from "react";

export interface ToastState {
  id: string;
  message: string;
  onUndo?: () => Promise<void> | void;
}

export function Toast({
  toast,
  onClose,
}: {
  toast: ToastState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      onClose();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [toast, onClose]);

  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 px-4 py-3 rounded-[12px] flex items-center gap-4 text-[13.5px]"
      style={{
        backgroundColor: "var(--surface)",
        color: "var(--fg)",
        border: "1.5px solid var(--card-border)",
        borderLeft: "5px solid var(--celadon)",
        boxShadow: "0 4px 0 var(--card-lip)",
      }}
    >
      <span>{toast.message}</span>
      {toast.onUndo && (
        <button
          type="button"
          onClick={async () => {
            await toast.onUndo?.();
            onClose();
          }}
          className="bg-transparent border-0 p-0 text-[13.5px] font-semibold cursor-pointer underline underline-offset-4"
          style={{ color: "var(--accent)" }}
        >
          Undo
        </button>
      )}
    </div>
  );
}
