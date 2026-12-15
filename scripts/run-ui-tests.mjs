import { globSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  normalizeNodeTestArgs,
  runNodeTestCommand,
} from "./test-runner-utils.mjs";

export function uiTestArgs(argv) {
  // Let Node expand the pattern after spawn. Passing each absolute path
  // exceeded the Windows command-line limit as the UI suite grew.
  const pattern = "ui/src/**/*.test.{ts,tsx}";
  if (globSync(pattern).length === 0) {
    throw new Error("No UI tests found in ui/src");
  }
  return [
    "./node_modules/tsx/dist/cli.mjs",
    "--test",
    ...normalizeNodeTestArgs(argv),
    pattern,
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runNodeTestCommand(uiTestArgs(process.argv.slice(2)));
}
