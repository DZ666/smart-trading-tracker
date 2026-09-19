import { closePool } from "@stt/db";
import { runClustering } from "./main.js";
import { DEFAULT_THRESHOLDS } from "./thresholds.js";

const days = Number(process.argv.find((a) => a.startsWith("--days="))?.split("=")[1] ?? 1);

runClustering(DEFAULT_THRESHOLDS, days)
  .then(() => closePool())
  .catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
