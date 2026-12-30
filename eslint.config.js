import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      "playwright-report/**",
      "test-results/**",
      "data/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["packages/shared-schemas/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@hometwin/*",
            "three",
            "three/*",
            "react",
            "react-dom",
            "fastify",
            "better-sqlite3",
            "kysely",
            "node:*",
            "fs",
            "path",
          ],
        },
      ],
    },
  },
  {
    files: ["packages/geometry-core/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@hometwin/backend",
            "@hometwin/frontend",
            "three",
            "three/*",
            "react",
            "react-dom",
            "fastify",
            "better-sqlite3",
            "kysely",
            "node:*",
            "fs",
            "path",
          ],
        },
      ],
    },
  },
  {
    files: ["apps/backend/src/**/*.ts"],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: ["@hometwin/frontend", "react", "react-dom", "three", "three/*"],
        },
      ],
    },
  },
  {
    files: ["apps/frontend/src/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "no-restricted-imports": [
        "error",
        {
          patterns: ["@hometwin/backend", "**/apps/backend/**", "fastify", "better-sqlite3", "kysely"],
        },
      ],
    },
  }
);
