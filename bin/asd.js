#!/usr/bin/env node
import { runCli } from "../src/cli.js";

runCli().catch((error) => {
  process.stderr.write(`ERROR: ${error.message}\n`);
  process.exitCode = 1;
});
