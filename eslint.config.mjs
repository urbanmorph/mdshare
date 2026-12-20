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
      "mcp/node_modules/**",
      // hand-kept type declarations for lib/ imports of the package's JavaScript
      "mcp/**/*.d.ts",
      "supporting-docs/**",
      "*.config.*",
    ],
  },
  js.configs.recommended,
  // The npm package (mcp/) is plain JavaScript: the TypeScript parser and rules stay off it.
  ...tseslint.configs.recommended.map((config) => ({ ...config, ignores: ["mcp/**"] })),
  ...astro.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-hooks/refs": "error",
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/purity": "error",
      "react-hooks/immutability": "error",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "no-console": ["warn", { allow: ["error", "warn"] }],
    },
  },
  {
    // The npm package (mdshare-mcp) and its tests, run by Node.
    files: ["mcp/**/*.js"],
    languageOptions: { globals: globals.node },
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
    // Code that waits on the database from inside a Durable Object, or decides what such code does,
    // and the API routes and the request code they share. A promise nobody awaits there runs after the
    // request has answered: its error is lost, and it can write to a room that has since closed.
    // These rules need types, so they run on these files only.
    files: [
      "lib/room*.ts",
      "lib/commit.ts",
      "lib/hosted-mcp.ts",
      "lib/authorize.ts",
      "lib/permissions.ts",
      "lib/stats.ts",
      "src/pages/api/**/*.ts",
    ],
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
