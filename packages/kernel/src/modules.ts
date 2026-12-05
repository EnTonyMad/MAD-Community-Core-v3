import type { ModuleManifest } from "../../contracts/src/modules.js";
export type { ModuleManifest } from "../../contracts/src/modules.js";

/** Composition root rejects undeclared dependencies and duplicate module identities. */
export class ModuleRegistry {
  private readonly manifests = new Map<string, ModuleManifest>();
  register(manifest: ModuleManifest): void {
    if (this.manifests.has(manifest.id)) throw new Error(`Duplicate module: ${manifest.id}`);
    for (const dependency of manifest.dependencies) {
      if (!this.manifests.has(dependency)) throw new Error(`Module ${manifest.id} requires unregistered module ${dependency}`);
    }
    this.manifests.set(manifest.id, manifest);
  }
  list(): string[] { return [...this.manifests.keys()]; }
}
