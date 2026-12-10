import { resolve } from "node:path";
import { defineConfig } from "vite";

// GitHub Pages serves the site from /mandarin/, so every URL stays relative.
// public/ holds the portfolio (index.html, project.html) and the shared assets, copied as-is.
export default defineConfig({
  base: "./",
  build: {
    chunkSizeWarningLimit: 800,
    outDir: "dist",
    rollupOptions: { input: { play: resolve(__dirname, "play/index.html") } },
  },
  server: { open: "/play/" },
});
