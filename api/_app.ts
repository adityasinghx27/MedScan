import { createApp } from "../server.ts";

// Shared Express app for all Vercel serverless API routes. Each file under
// api/ is a function; Vercel passes the original /api/... path through, so
// the Express routes in server.ts match as they do on a long-lived host.
export default createApp();
