// Opt in from DevTools. Frame intervals include browser scheduling, not just canvas drawing.
export function measureGrid(cacheBytes: () => number, signal: AbortSignal) {
  const memory = () => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  const initialHeapBytes = memory();
  let peakHeapBytes = initialHeapBytes;
  let peakRowBytes = cacheBytes();
  const intervals: number[] = [];
  return new Promise<{
    intervals: number[]; p95Ms: number; longestMs: number; initialHeapBytes?: number; peakHeapBytes?: number; peakRowBytes: number;
  }>((resolve, reject) => {
    let start = 0, previous = 0;
    function frame(time: number) {
      if (signal.aborted || document.hidden) {
        reject(new Error("Keep the base open and the tab visible during measurement."));
        return;
      }
      if (previous) intervals.push(time - previous);
      else start = time;
      previous = time;
      const heap = memory();
      if (heap !== undefined) peakHeapBytes = Math.max(peakHeapBytes ?? 0, heap);
      peakRowBytes = Math.max(peakRowBytes, cacheBytes());
      if (time - start < 15000) {
        requestAnimationFrame(frame);
        return;
      }
      const sorted = [...intervals].sort((a, b) => a - b);
      resolve({ intervals, p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], longestMs: sorted[sorted.length - 1], initialHeapBytes, peakHeapBytes, peakRowBytes });
    }
    requestAnimationFrame(frame);
  });
}
