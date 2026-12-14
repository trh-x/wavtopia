import path from "path";

const root = __dirname;

/**
 * Aliases shared by the Node packages' Vitest configs.
 *
 * - `.prisma/client` (the generated Prisma client) is a dot-prefixed package
 *   name that Vite cannot resolve as a bare import, so point it at the file.
 * - `@wavtopia/core-storage` and `@wavtopia/module-engine` resolve to their
 *   TypeScript source rather than the built `dist/`, so tests always run
 *   against the current code.
 */
export const nodeAliases = [
  {
    find: /^\.prisma\/client$/,
    replacement: path.join(
      root,
      "packages/core-storage/node_modules/.prisma/client/index.js"
    ),
  },
  {
    find: /^@wavtopia\/core-storage$/,
    replacement: path.join(root, "packages/core-storage/src/index.ts"),
  },
  {
    find: /^@wavtopia\/module-engine$/,
    replacement: path.join(root, "packages/module-engine/src/index.ts"),
  },
];
