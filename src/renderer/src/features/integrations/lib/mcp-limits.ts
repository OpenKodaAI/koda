import type { InputOf } from '@/services';

type Payload = InputOf<'mcp.testDraft'>['draft'];

/** The limits of one server as a person types them (L15 §5.14, §2.1). */
export interface LimitTexts {
  callSeconds: string;
  /** 0 keeps the server running. */
  idleMinutes: string;
  concurrency: string;
}
export type Limit = keyof LimitTexts;

export const LIMITS: Record<Limit, { min: number; max: number; usual: number }> = {
  callSeconds: { min: 5, max: 1800, usual: 120 },
  idleMinutes: { min: 1, max: 120, usual: 15 },
  concurrency: { min: 1, max: 32, usual: 8 },
};

export function limitTexts({
  callTimeoutMs,
  idleStopMs,
  concurrency,
}: Pick<Payload, 'callTimeoutMs' | 'idleStopMs' | 'concurrency'>): LimitTexts {
  const { callSeconds, idleMinutes, concurrency: calls } = LIMITS;
  return {
    callSeconds: String(callTimeoutMs === undefined ? callSeconds.usual : callTimeoutMs / 1000),
    idleMinutes: String(idleStopMs === undefined ? idleMinutes.usual : idleStopMs / 60_000),
    concurrency: String(concurrency ?? calls.usual),
  };
}

export function limitValid(limit: Limit, text: string) {
  const value = text.trim() === '' ? NaN : Number(text);
  if (limit === 'idleMinutes' && value === 0) return true;
  if (limit === 'concurrency' && !Number.isInteger(value)) return false;
  return value >= LIMITS[limit].min && value <= LIMITS[limit].max;
}

export const limitsValid = (texts: LimitTexts) =>
  (Object.keys(LIMITS) as Limit[]).every((limit) => limitValid(limit, texts[limit]));

export const limitValues = (texts: LimitTexts) => ({
  callTimeoutMs: Math.round(Number(texts.callSeconds) * 1000),
  idleStopMs: Math.round(Number(texts.idleMinutes) * 60_000),
  concurrency: Number(texts.concurrency),
});
