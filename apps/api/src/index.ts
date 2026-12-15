import { createUnifiedApplicationRouter } from './application-router.ts';

/**
 * Production entry stays health-only until real, approved Access and persistence
 * dependencies are bound by the deployment composition. Local/test compositions
 * use the same router factory with explicit server-owned dependencies.
 */
export { createUnifiedApplicationRouter } from './application-router.ts';
export { createUnifiedApplicationComposition } from './application-composition.ts';
export default createUnifiedApplicationRouter();
