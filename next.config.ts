import type { NextConfig } from "next";

// Hosted on Coolify: it builds the Dockerfile, which runs the standalone server (node server.js).
const config: NextConfig = {
  output: "standalone",
  reactStrictMode: false, // the WebGL scenes start once per mount; no double start in development
  allowedDevOrigins: ["*.trycloudflare.com"], // the dev server is shared through a Cloudflare tunnel
};

export default config;
