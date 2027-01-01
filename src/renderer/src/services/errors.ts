import { KodaError } from '@koda/contracts/errors';

/**
 * The catalogued code of a command's rejection (L00 §4.4), or undefined for anything else.
 * Features branch on codes (`db.conflict`, `*.invalid`) without importing the contract package.
 */
export function errorCode(error: unknown): string | undefined {
  return error instanceof KodaError ? error.code : undefined;
}

/** True for a validation refusal, which the data layer leaves to the screen (L30 §5.4). */
export function isValidationError(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'rpc.invalid_input' || (code?.endsWith('.invalid') ?? false);
}

/** A catalogued error's display parameters, for actions that need more than a toast. */
export function errorParams(error: unknown) {
  return error instanceof KodaError ? error.messageRef.params : undefined;
}

/** The words of a refusal, for a screen that keeps them where the command was given. */
export function errorMessage(error: unknown): KodaError['messageRef'] | undefined {
  return error instanceof KodaError ? error.messageRef : undefined;
}
