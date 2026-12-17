import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import astro from "eslint-plugin-astro";
import globals from "globals";

const PROMISE_RULES = {
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-misused-promises": "error",
  "@typescript-eslint/await-thenable": "error",
};

export default [
  {
    ignores: [
      "dist/**",
      ".astro/**",
      ".wrangler/**",
      "node_modules/**",
      "public/**",
      "mcp/**",
      "supporting-docs/**",
      "*.config.*",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...astro.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The newer eslint-plugin-react-hooks v7 rules flag patterns the codebase
      // uses intentionally (mirroring props into refs for stale-closure safety,
      // lazy state initialization, Date.now/Math.random in render). Downgrade
      // to warn until each is audited; track in CLAUDE.md if/when we tighten.
      "react-hooks/refs": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/immutability": "warn",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "no-console": ["warn", { allow: ["error", "warn"] }],
    },
  },
  {
    // One-off Node scripts (run with `node scripts/...`), not bundled code.
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["worker/**/*.ts", "src/worker.ts"],
    languageOptions: { globals: globals.worker },
  },
  {
    // Code that waits on the database from inside a Durable Object, or decides what such code does.
    // A promise nobody awaits there runs after the request has answered: its error is lost, and it
    // can write to a room that has since closed. These rules need types, so they run on these files only.
    files: ["lib/room*.ts", "lib/commit.ts"],
    ignores: ["**/*.test.ts"],
    languageOptions: { parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname } },
    rules: PROMISE_RULES,
  },
  {
    // the Durable Objects and the Worker entry have their own TypeScript project (tsconfig.worker.json)
    files: ["worker/**/*.ts", "src/worker.ts"],
    languageOptions: { parserOptions: { project: "./tsconfig.worker.json", tsconfigRootDir: import.meta.dirname } },
    rules: PROMISE_RULES,
  },
];
