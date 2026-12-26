import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        environment: "node",
        include: [
            "tests/**/*.test.ts",
            "src/**/*.test.ts",
            "tests/**/*.test-d.ts",
        ],
        globals: true,
        // Some tests try every small input, which takes seconds on a slow machine.
        testTimeout: 30_000,
        typecheck: {
            enabled: true,
            tsconfig: "./tsconfig.typecheck.json",
        },
    },
});
