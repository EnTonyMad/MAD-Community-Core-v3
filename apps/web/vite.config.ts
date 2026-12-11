import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
const webRoot = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
  root: "apps/web",
  plugins: [react()],
  build: { rollupOptions: { input: { matches: `${webRoot}/index.html`, infoCells: `${webRoot}/info-cells-preview.html`, rosterProfile: `${webRoot}/roster-profile-preview.html`, cs2Analytics: `${webRoot}/cs2-analytics.html`, communityLifePreview: `${webRoot}/community-life-preview.html` } } },
});
