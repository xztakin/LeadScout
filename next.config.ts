import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Loaded from node_modules at runtime instead of bundled (native binaries / browser launchers).
  serverExternalPackages: ["better-sqlite3", "playwright", "playwright-core", "imapflow", "mailparser", "nodemailer"],
};

export default nextConfig;
