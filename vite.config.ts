import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src/web",
  publicDir: "public",
  plugins: [react()],
  build: {
    outDir: "../../dist/client",
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    // Keep the grid's lazily loaded editors in the grid chunk so the first keystroke opens an editor instantly.
    rollupOptions: {
      input: { index: "src/web/index.html", "docs-controls": "src/web/docs-controls.js" },
      output: {
        // The worker renders /scalar outside Vite's HTML pipeline.
        entryFileNames: chunk => chunk.name === "docs-controls" ? "docs-controls.js" : "assets/[name]-[hash].js",
        manualChunks: id => {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id) || id.includes("preload-helper")) return "react";
          if (/node_modules\/(@glideapps|lodash|marked|react-responsive-carousel)\//.test(id)) return "grid";
          return undefined;
        },
      },
      onwarn: (w, warn) => w.code !== "INVALID_ANNOTATION" && warn(w),
    },
  },
  // Vite matches against the request URL including its query string.
  // Proxy backend routes (including Scalar deep links), not modules such as /api.ts.
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy: { "^(?:/api(?:/|\\?|$)|/scalar(?:\\?|$)|/openapi\\.json(?:\\?|$))": { target: "http://127.0.0.1:8787", ws: true } } },
});
