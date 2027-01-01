import type { Model, ModelProfile } from '@/domain';

/** A model's executor is independent of the provider's currently selected credential. */
export function modelRuntime(model: Model & { runtime?: ModelProfile['runtime'] }) {
  return model.runtime;
}
