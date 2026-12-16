import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BrioConsole } from "../../src/debugging/BrioConsole";

const SRC = join(__dirname, "../../src");

function sourceFiles(dir: string): string[] {
    const files: string[] = [];
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
        else if (name.endsWith(".ts")) files.push(path);
    }
    return files;
}

describe("console rule", () => {
    it("routes every engine warning and error through BrioConsole", () => {
        const offenders: string[] = [];
        for (const file of sourceFiles(SRC)) {
            if (file.endsWith(join("debugging", "BrioConsole.ts"))) continue;
            const lines = readFileSync(file, "utf8").split("\n");
            lines.forEach((line, index) => {
                const code = line.trim();
                if (code.startsWith("*") || code.startsWith("//") || code.startsWith("/*")) return;
                if (/\bconsole\.(log|info|warn|error|debug|trace)\s*\(/.test(code)) {
                    offenders.push(`${file.slice(SRC.length + 1)}:${index + 1}`);
                }
            });
        }
        expect(offenders).toEqual([]);
    });
});

describe("BrioConsole.report", () => {
    it("writes to the native console unless diagnostics are off", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        BrioConsole.report("warn", "first");
        BrioConsole.diagnostics = false;
        BrioConsole.report("warn", "second");
        BrioConsole.diagnostics = true;
        expect(warn.mock.calls).toEqual([["first"]]);
        warn.mockRestore();
    });
});
