import type { NextConfig } from "next";

// A static site (out/), deployed to GitHub Pages under /mandarin: the workflow sets PAGES_BASE_PATH.
const basePath = process.env.PAGES_BASE_PATH ?? "";

const config: NextConfig = {
  output: "export",
  basePath,
  trailingSlash: true, // /projects/peel-co/ -> projects/peel-co/index.html, which Pages serves as is
  reactStrictMode: false, // the WebGL scenes start once per mount; no double start in development
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  allowedDevOrigins: ["*.trycloudflare.com"], // the dev server is shared through a Cloudflare tunnel
};

export default config;
