import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  base: "./",
  publicDir: false,
  plugins: [react()],
  server: { port: 1431, strictPort: true, proxy: { "/api": "http://127.0.0.1:8010" } },
  build: { target: "es2022", outDir: path.join(root, "../../.cache/pet-studio"), emptyOutDir: true, chunkSizeWarningLimit: 3000 },
});
