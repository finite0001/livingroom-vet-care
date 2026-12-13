import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { publicDiscoveryPlugin } from "./scripts/public-discovery.ts";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [publicDiscoveryPlugin(), react(), mode === "development" && componentTagger()].filter(Boolean),
  // Discover the worker decoder and on-demand PDF writer before an open
  // clinical draft can be interrupted by a dev server dependency reload.
  optimizeDeps: { include: ["zxing-wasm/reader", "zxing-wasm/writer", "pdf-lib"] },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          query: ["@tanstack/react-query"],
          supabase: ["@supabase/supabase-js"],
        },
      },
    },
  },
}));
