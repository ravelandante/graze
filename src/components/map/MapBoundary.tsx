import { Component, type ReactNode } from "react";

export class MapBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function MapUnavailable({ hint }: { hint: string }) {
  return (
    <div
      role="status"
      className="flex h-full flex-col items-center justify-center gap-1 rounded bg-zinc-900 px-3 py-2 text-center text-xs"
    >
      <p className="text-zinc-300">Map unavailable</p>
      <p className="text-zinc-400">{hint}</p>
    </div>
  );
}
