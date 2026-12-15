import { createApiApp } from "../src/server/apiApp.ts";

// Reused across warm Vercel serverless invocations; never calls .listen()
const { app } = createApiApp();

export default app;
