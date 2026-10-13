import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a second copy (e.g. a test server) build without touching the running app's .next folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Loaded from node_modules at runtime instead of bundled (native binaries / browser launchers).
  serverExternalPackages: ["better-sqlite3", "playwright", "playwright-core", "imapflow", "mailparser", "nodemailer"],
};

export default nextConfig;
