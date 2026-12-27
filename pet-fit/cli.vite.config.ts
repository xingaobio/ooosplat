import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

/** 把测量代码打成一个 Node 脚本，给 Python 服务调用。 */
export default defineConfig({
  root,
  publicDir: false,
  build: { target: "node22", ssr: path.join(root, "core/cli.ts"), outDir: path.join(root, "../.cache/pet-studio-cli"), emptyOutDir: true, rollupOptions: { output: { entryFileNames: "measure.mjs" } } },
});
