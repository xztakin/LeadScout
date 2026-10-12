import "server-only";

export const env = {
  appUrl: () => process.env.APP_URL || "http://localhost:3000",
};
