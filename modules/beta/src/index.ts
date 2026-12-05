import type { ModuleManifest } from "../../../packages/contracts/src/modules.js";
export const betaModule: ModuleManifest = {
  id: "beta", version: "0.1.0", dependencies: [],
  register() { /* Demonstrates independent addition without changing alpha. */ },
};
