// Only scene replacement and engine lifetime boundaries retire a scene sample.
// Keep this independent of the editor store so engine reset can invalidate it
// synchronously without a circular dependency or waiting for another frame.
let epoch = 0;
const listeners = new Set<() => void>();

export function getPerformanceContextEpoch(): number {
  return epoch;
}

export function subscribePerformanceContextEpoch(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function retirePerformanceContext(): void {
  epoch += 1;
  for (const listener of listeners) listener();
}
