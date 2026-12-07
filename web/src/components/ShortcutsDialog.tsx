import { useEffect, useRef } from "react";

const SHORTCUTS = [
  { key: "J / K or Up / Down", action: "Move selection between staged calls" },
  { key: "A", action: "Approve selected call for batch execution" },
  { key: "R", action: "Reject selected call (with 5-second undo)" },
  { key: "U", action: "Move selected call back to waiting review" },
  { key: "E", action: "Edit tool arguments inline" },
  { key: "Ctrl / Cmd + Enter", action: "Approve and run, or run selected call" },
  { key: "Shift + Enter", action: "Run all approved calls in the active plan" },
  { key: "?", action: "Open or close keyboard shortcuts" },
  { key: "Esc", action: "Cancel editing or close this dialog" },
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(20, 20, 51, 0.56)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="sheet w-full max-w-md p-6"
        style={{ borderColor: "var(--rule-strong)" }}
      >
        <div
          className="flex items-center justify-between pb-3 mb-2"
          style={{ borderBottom: "1px solid var(--rule)" }}
        >
          <h2 id="shortcuts-title" className="font-display text-[18px] font-semibold m-0">
            Keyboard shortcuts
          </h2>
          <button ref={closeRef} type="button" onClick={onClose} className="btn-secondary h-8 px-3 text-[12.5px]">
            <span>Close</span>
            <kbd>Esc</kbd>
          </button>
        </div>

        <ul className="m-0 p-0 list-none divide-y" style={{ borderColor: "var(--rule)" }}>
          {SHORTCUTS.map((s) => (
            <li
              key={s.key}
              className="py-2.5 flex items-center justify-between gap-4 text-[13.5px]"
              style={{ borderColor: "var(--rule)" }}
            >
              <span style={{ color: "var(--fg-2)" }}>{s.action}</span>
              <kbd className="key shrink-0">{s.key}</kbd>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
