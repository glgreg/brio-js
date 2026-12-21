// Emits the declarations of the engine (../../src) into node_modules/.brio-types, so `tsc` checks the site against
// the engine's public types without type-checking the engine itself (its own CI does that, with its own TypeScript).
// Vite bundles the engine straight from ../../src (see vite.config.ts).
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(site, "node_modules", ".brio-types");
rmSync(out, { recursive: true, force: true });
execFileSync(
    process.execPath,
    [
        join(site, "node_modules", "typescript", "bin", "tsc"),
        "-p",
        join(site, "..", "..", "tsconfig.json"),
        "--emitDeclarationOnly",
        "--declaration",
        "--noCheck",
        "--declarationMap",
        "false",
        "--outDir",
        out,
        "--declarationDir",
        out,
    ],
    { stdio: "inherit" },
);
