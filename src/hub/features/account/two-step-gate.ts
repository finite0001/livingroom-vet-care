import { useSyncExternalStore } from "react";

// While a page is replaced by the code request, the strip above it stays quiet: one button, not two.
let shown = 0;
const listeners = new Set<() => void>();
const change = (by: number) => {
  shown += by;
  listeners.forEach((listener) => listener());
};
/** Call when the request appears; call the answer when it goes. */
export function showingGate() {
  change(1);
  return () => change(-1);
}
export const useGateShown = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => shown > 0,
  );
