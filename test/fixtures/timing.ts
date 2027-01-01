export async function sample(count: number, operation: () => unknown, after?: () => Promise<void>) {
  const elapsed: number[] = [];
  for (let i = 0; i <= count; i++) {
    const start = performance.now();
    await operation();
    elapsed.push(performance.now() - start);
    await after?.();
  }
  const cold = elapsed.shift();
  elapsed.sort((a, b) => a - b);
  return {
    cold,
    n: count,
    median: elapsed[Math.ceil(count * 0.5) - 1],
    p95: elapsed[Math.ceil(count * 0.95) - 1],
    max: elapsed.at(-1),
  };
}
