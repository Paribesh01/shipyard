import type { NextConfig } from "next";

const config: NextConfig = {
  // SHIPYARD_STATIC=1: a static export in out/, served by the API server (the desktop app).
  ...(process.env.SHIPYARD_STATIC === "1" ? { output: "export" as const, images: { unoptimized: true } } : {}),
};

export default config;
