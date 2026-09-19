import { closePool } from "@stt/db";
import { runScoring } from "./main.js";

runScoring()
  .then(() => closePool())
  .catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
