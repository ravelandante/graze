import { useState } from "react";
import { Modal } from "@components/common/Modal";
import { TRASH_NAME } from "@lib/paths";
import { useStore } from "@store";

export function EmptyRejectedButton() {
  const count = useStore(
    (s) => s.recordings.filter(({ status }) => status === "rejected").length,
  );
  const emptyRejected = useStore((s) => s.emptyRejected);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isEmptying, setIsEmptying] = useState(false);

  async function confirm() {
    setIsEmptying(true);
    try {
      await emptyRejected();
    } finally {
      setIsEmptying(false);
      setIsConfirming(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={count === 0}
        onClick={() => setIsConfirming(true)}
        className="rounded px-2 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent"
      >
        Empty rejected…
      </button>
      {isConfirming && (
        <Modal
          title="Empty rejected"
          onClose={() => {
            if (!isEmptying) setIsConfirming(false);
          }}
        >
          <p className="text-sm text-zinc-300">
            Move {count} recording{count === 1 ? "" : "s"} to the {TRASH_NAME}{" "}
            and remove {count === 1 ? "it" : "them"} from Graze?
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              disabled={isEmptying}
              onClick={() => setIsConfirming(false)}
              className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              disabled={isEmptying}
              onClick={() => void confirm()}
              className="rounded bg-red-700 px-3 py-1.5 text-sm text-white hover:bg-red-600 disabled:opacity-50"
            >
              {isEmptying ? "Moving…" : `Move to ${TRASH_NAME}`}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
