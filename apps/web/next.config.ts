import type { NextConfig } from "next";

const config: NextConfig = {
  // SHIPYARD_STATIC=1: a static export in out/, served by the API server (the desktop app).
  // trailingSlash: pages become review/index.html, which a plain static server can serve.
  ...(process.env.SHIPYARD_STATIC === "1" ? { output: "export" as const, trailingSlash: true, images: { unoptimized: true } } : {}),
};

export default config;
