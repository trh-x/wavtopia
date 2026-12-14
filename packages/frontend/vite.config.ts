import { defineConfig, loadEnv } from "vite";
import { execFileSync } from "child_process";
import fs from "fs";
import react from "@vitejs/plugin-react-swc";
import os from "os";
import path from "path";
import svgr from "vite-plugin-svgr";

/**
 * A self-signed certificate for the dev server, for DEV_HTTPS. Browsers only
 * allow some features, such as the module player's AudioWorklet, over HTTPS
 * or on localhost, so other devices on the network need HTTPS to use them.
 * Made with openssl on first use, for this machine's names and addresses;
 * delete packages/frontend/.dev-cert to make a new one.
 */
function devCertificate() {
  const dir = path.resolve(__dirname, ".dev-cert");
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  if (!fs.existsSync(cert)) {
    fs.mkdirSync(dir, { recursive: true });
    const addresses = Object.values(os.networkInterfaces())
      .flat()
      .filter((address) => address && address.family === "IPv4")
      .map((address) => `IP:${address!.address}`);
    const names = [
      "DNS:localhost",
      `DNS:${os.hostname()}`,
      `DNS:${os.hostname()}.local`,
      ...addresses,
    ];
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365"],
        ...["-subj", "/CN=Wavtopia dev server"],
        ...["-addext", `subjectAltName=${names.join(",")}`],
        ...["-keyout", key, "-out", cert],
      ],
      { stdio: "ignore" }
    );
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

export default defineConfig(({ mode, command }) => {
  // DEV_HTTPS can be set in the root .env.local or in the environment
  const env = {
    ...loadEnv(mode, path.resolve(__dirname, "../.."), "DEV_"),
    ...process.env,
  };
  const https =
    command === "serve" && mode !== "test" && env.DEV_HTTPS === "1"
      ? devCertificate()
      : undefined;

  return {
    plugins: [react(), svgr()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      https,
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
    // The module player's AudioWorklet is bundled as an ES module
    worker: {
      format: "es",
    },
    build: {
      sourcemap: mode === "development",
      minify: mode !== "development",
    },
  };
});
