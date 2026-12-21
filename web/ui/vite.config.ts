import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": decodeURIComponent(new URL("./src", import.meta.url).pathname) } },
  // The Bun server serves the built files; the Vite dev server, if used, stays on loopback (safety review F8).
  server: { host: "127.0.0.1", port: 5173, strictPort: true, allowedHosts: ["localhost", "127.0.0.1"] },
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 1500 },
});
