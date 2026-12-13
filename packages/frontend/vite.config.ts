import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import os from "os";
import path from "path";
import svgr from "vite-plugin-svgr";

export default defineConfig(({ mode }) => ({
  plugins: [react(), svgr()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    // Listen on every interface, so other devices on the network can use the
    // dev server, at this machine's name as well as its IP address
    host: true,
    allowedHosts: [os.hostname(), `${os.hostname()}.local`],
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3002",
        changeOrigin: true,
        timeout: 300000,
        proxyTimeout: 300000,
      },
      // With STORAGE_URL_TRANSFORM_ENABLED, the backend gives out MinIO links
      // as PUBLIC_URL/storage/..., as nginx serves them in production. Their
      // signatures cover MinIO's host and the /wavtopia/ bucket path, so the
      // request is passed on with both restored.
      "/storage": {
        target: "http://localhost:9000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/storage\//, "/wavtopia/"),
      },
    },
  },
  build: {
    sourcemap: mode === "development",
    minify: mode !== "development",
  },
}));
