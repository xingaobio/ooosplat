import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  // 相对路径，方便放进任意静态目录或 App 内置网页。
  base: "./",
  // 抠图用的运行时和模型，由 prepare.mjs 准备。
  publicDir: path.join(root, "../.cache/pet-fit-public"),
  plugins: [react()],
  server: { port: 1430, strictPort: true, proxy: { "/api": "http://127.0.0.1:8000" } },
  build: { target: "es2022", outDir: path.join(root, "../.cache/pet-fit"), emptyOutDir: true, chunkSizeWarningLimit: 3000 },
});
