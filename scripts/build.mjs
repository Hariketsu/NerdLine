import { chmodSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import * as esbuild from "esbuild";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "dist");
mkdirSync(outDir, { recursive: true });

const cliOut = resolve(outDir, "cli.mjs");
const piOut = resolve(outDir, "pi.mjs");

await Promise.all([
  esbuild.build({
    entryPoints: [resolve(root, "src/cli/main.ts")],
    outfile: cliOut,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    minify: false,
    sourcemap: false,
    banner: {
      js: "#!/usr/bin/env node",
    },
  }),
  esbuild.build({
    entryPoints: [resolve(root, "src/pi/index.ts")],
    outfile: piOut,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    external: ["@earendil-works/*"],
    minify: false,
    sourcemap: false,
  }),
]);

if (process.platform !== "win32") {
  chmodSync(cliOut, 0o755);
}

console.log(`Built ${cliOut}`);
console.log(`Built ${piOut}`);
