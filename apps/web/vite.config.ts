import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
const webRoot = fileURLToPath(new URL(".", import.meta.url));
const previewBuildMetadata = {
  name: "preview-build-metadata",
  transformIndexHtml(html: string) {
    const sha = process.env.MAD_PREVIEW_BUILD_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const builtAt = process.env.MAD_PREVIEW_BUILD_DATE ?? new Date().toISOString();
    if (!/^[0-9a-f]{40}$/i.test(sha) || Number.isNaN(Date.parse(builtAt))) throw new Error("Invalid MAD Preview build metadata.");
    return html.replaceAll("__MAD_PREVIEW_SHA__", sha).replaceAll("__MAD_PREVIEW_BUILD_DATE__", builtAt);
  },
};

export default defineConfig({
  root: "apps/web",
  plugins: [react(), previewBuildMetadata],
  build: { rollupOptions: { input: { matches: `${webRoot}/index.html`, publicCard: `${webRoot}/public-card.html`, publicPreview: `${webRoot}/public-preview.html`, infoCells: `${webRoot}/info-cells-preview.html`, rosterProfile: `${webRoot}/roster-profile-preview.html`, cs2Analytics: `${webRoot}/cs2-analytics.html`, communityLifePreview: `${webRoot}/community-life-preview.html` } } },
});
