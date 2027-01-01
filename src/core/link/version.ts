/**
 * The number that both sides compare before anything else (L24b §5.14, §5.22). Before 1.0 each minor
 * version may break the contract (L01 §5.9), so it is the minor then, and the thousands of the major
 * after it.
 */
export function compatibilityOf(contractVersion: string): number {
  const [major = 0, minor = 0] = contractVersion.split('.').map(Number);
  return major === 0 ? minor : major * 1_000;
}
