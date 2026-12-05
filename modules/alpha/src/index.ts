import type { ModuleManifest } from "../../../packages/contracts/src/modules.js";
export const alphaModule: ModuleManifest = {
  id: "alpha", version: "0.1.0", dependencies: [],
  register() { /* Isolated demonstration module; no product behavior. */ },
};
