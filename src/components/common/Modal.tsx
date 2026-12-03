import { useEffect } from "react";
import { X } from "lucide-react";

interface Props {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
}

export function Modal({ title, onClose, children, wide = false }: Props) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative z-10 bg-zinc-900 border border-zinc-700 rounded-lg shadow-2xl w-full mx-4 flex flex-col ${wide ? "max-w-3xl h-[min(36rem,calc(100vh-4rem))]" : "max-w-md"}`}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
          <h2 className="text-sm font-semibold text-white">{title}</h2>
          <button
            onClick={onClose}
            className="text-zinc-500 hover:text-zinc-300 p-0.5 rounded cursor-pointer"
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>
        <div className={wide ? "flex-1 min-h-0" : "p-4"}>{children}</div>
      </div>
    </div>
  );
}
