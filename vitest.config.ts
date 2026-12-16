import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
    resolve: {
        // Packages in packages/ import core by its package name; their tests run against the sources
        alias: { "@brio-js/core": fileURLToPath(new URL("./src/index.ts", import.meta.url)) },
    },
    test: {
        environment: "jsdom",
        include: ["tests/**/*.test.ts", "packages/*/tests/**/*.test.ts"],
        globals: false,
    },
});
