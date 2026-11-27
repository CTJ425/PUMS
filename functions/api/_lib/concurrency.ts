/** Run async tasks with bounded concurrency and optional inter-request start pacing (ms). */
export async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
  gapMs = 0,
): Promise<T[]> {
  if (tasks.length === 0) return [];
  const results: T[] = new Array(tasks.length);
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      if (gapMs > 0 && idx > 0) {
        await new Promise((resolve) => setTimeout(resolve, gapMs));
      }
      results[idx] = await tasks[idx]();
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), tasks.length) }, () => worker()),
  );
  return results;
}
