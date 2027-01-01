export async function timed(operation: () => unknown) {
  const samples: number[] = [];
  for (let i = 0; i <= 50; i++) {
    const start = performance.now();
    await operation();
    samples.push(performance.now() - start);
  }
  return summary(samples);
}

export function summary([first, ...samples]: readonly number[]) {
  samples.sort((a, b) => a - b);
  const percentile = (p: number) => samples[Math.ceil(p * samples.length) - 1];
  return { unit: 'ms', first, n: samples.length, p50: percentile(0.5), p95: percentile(0.95) };
}
