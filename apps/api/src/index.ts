import { createUnifiedApplicationRouter } from './application-router.ts';
import type { createUnifiedApplicationComposition as composeUnifiedApplication } from './application-composition.ts';

/** A server-owned runtime created by the approved shared composition factory. */
export type AuthorizedApiRuntime = ReturnType<typeof composeUnifiedApplication>;

/**
 * Ordinary Worker entrypoint. Callers may inject an already-authorized runtime
 * created by createUnifiedApplicationComposition; the deployed default below
 * receives none and remains health-only.
 */
export function createApiEntrypoint(runtime?: AuthorizedApiRuntime) {
  if (runtime !== undefined && (!runtime.app || typeof runtime.app.fetch !== 'function' || typeof runtime.fetch !== 'function')) {
    throw new TypeError('API runtime must be an explicitly composed application');
  }
  const healthOnly = runtime ? null : createUnifiedApplicationRouter();
  return Object.freeze({
    async fetch(request: Request): Promise<Response> {
      return runtime ? await runtime.fetch(request) : await healthOnly!.fetch(request);
    },
  });
}

/**
 * Production entry stays health-only until real, approved Access and persistence
 * dependencies are bound by the deployment composition. Local/test compositions
 * use the same router factory with explicit server-owned dependencies.
 */
export { createUnifiedApplicationRouter } from './application-router.ts';
export { createUnifiedApplicationComposition } from './application-composition.ts';
export default createApiEntrypoint();
