// ESLint configuration for every package in the workspace.
module.exports = {
  root: true,
  parser: "@typescript-eslint/parser",
  parserOptions: { ecmaVersion: "latest", sourceType: "module" },
  plugins: ["@typescript-eslint"],
  extends: ["eslint:recommended", "plugin:@typescript-eslint/recommended"],
  ignorePatterns: [
    "node_modules/",
    "dist/",
    "types/",
    "coverage/",
    "packages/media/deps/",
  ],
  rules: {
    // Unused names prefixed with `_` are intentional, as are fields left out
    // of an object with a rest pattern (`const { password, ...user } = row`).
    "@typescript-eslint/no-unused-vars": [
      "error",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true },
    ],
    // Existing code still has some `any`; new code should avoid it.
    "@typescript-eslint/no-explicit-any": "warn",
    // `while (true)` polling loops are fine.
    "no-constant-condition": ["error", { checkLoops: false }],
    // Prisma's `XGetPayload<{}>` types take `{}`.
    "@typescript-eslint/ban-types": [
      "error",
      { extendDefaults: true, types: { "{}": false } },
    ],
    // Allows `declare global { namespace Express { ... } }`.
    "@typescript-eslint/no-namespace": ["error", { allowDeclarations: true }],
  },
  overrides: [
    {
      files: ["packages/backend/**", "packages/media/**", "packages/core-storage/**"],
      env: { node: true, es2022: true },
    },
    {
      // The Prisma client and its types come from @wavtopia/core-storage.
      files: ["packages/backend/**", "packages/media/**", "packages/frontend/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "@prisma/client",
                message: "Import Prisma types and the client from @wavtopia/core-storage.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["packages/frontend/**"],
      env: { browser: true, es2022: true },
      plugins: ["react-refresh"],
      extends: ["plugin:react-hooks/recommended"],
      rules: {
        "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
        // core-storage loads the Prisma client, MinIO and server config, so
        // the browser bundle may only take types from it.
        "@typescript-eslint/no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "@wavtopia/core-storage",
                allowTypeImports: true,
                message:
                  "The frontend may only import types from @wavtopia/core-storage (use `import type`).",
              },
            ],
          },
        ],
      },
    },
  ],
};
