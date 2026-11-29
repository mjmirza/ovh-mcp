import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = fileURLToPath(new URL(".", import.meta.url));

// The canvas ships inside the npm package as static files. Nothing here is a runtime dependency.
export default defineConfig({
  root: here,
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: fileURLToPath(new URL("../dist/web", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    // One local-only bundle (React plus the canvas, about 760 kB) served from the loopback map.
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      // xyflow 13 pulls react-compiler-runtime, whose "use no memo" directive is meaningless in a bundle.
      onLog(level, log, handler) {
        if (log.code === "MODULE_LEVEL_DIRECTIVE" && /node_modules\/react-compiler-runtime\//.test(String(log.id ?? "")) && log.message.includes('"use no memo"')) return;
        handler(level, log);
      },
      output: { entryFileNames: "assets/app.js", chunkFileNames: "assets/[name].js", assetFileNames: "assets/[name][extname]" },
    },
  },
  worker: { format: "es" },
  server: { port: 43401, proxy: { "/api": "http://127.0.0.1:43410" } },
});
