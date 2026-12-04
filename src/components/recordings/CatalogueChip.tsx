import { X } from "lucide-react";

export function CatalogueChip({
  name,
  mixed,
  removeLabel,
  onRemove,
}: {
  name: string;
  mixed: boolean;
  removeLabel: string;
  onRemove: () => void;
}) {
  return (
    <li className="flex min-w-0 items-center gap-1 rounded bg-zinc-800 pl-2 text-xs text-zinc-200">
      <span className="break-all">{name}</span>
      {mixed && <span className="text-zinc-400">Mixed</span>}
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className="shrink-0 rounded p-1.5 text-zinc-400 hover:bg-zinc-700 hover:text-white"
      >
        <X size={12} aria-hidden="true" />
      </button>
    </li>
  );
}
