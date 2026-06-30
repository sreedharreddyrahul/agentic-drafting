import { startServer } from "./server.js";

startServer().catch((e) => {
  console.error("fatal:", e);
  process.exit(1);
});