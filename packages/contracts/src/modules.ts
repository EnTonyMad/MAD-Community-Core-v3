export type ModuleManifest = {
  id: string;
  version: string;
  dependencies: string[];
  register(context: { publish: (event: { id: string; type: string }) => Promise<unknown> }): void;
};
