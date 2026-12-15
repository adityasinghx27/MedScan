import { createApp } from "../server.ts";

// Vercel serverless entry point: every /api/* request is handled by the same
// Express app that server.ts runs locally / on a long-lived host. Without
// this, Vercel only serves the static Vite build and all AI calls 404.
export const config = {
  maxDuration: 60,
};

export default createApp();
