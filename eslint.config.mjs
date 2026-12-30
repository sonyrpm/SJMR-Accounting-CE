import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Lint rules of SJMR Accounting. */
export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "licensing/dist/**",
      ".output/**",
      ".vercel/**",
      ".nitro/**",
      "node_modules/**",
      "src/routeTree.gen.ts",
      // build output (gitignored): the server-fns bundle, installer packs and download caches
      "server-fns/**",
      "dist-win/**",
      "artifacts/**",
      ".cache/**",
      "**/node_modules/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      // ESLint 10 adds these checks: report them while preserving the existing error policy.
      "no-useless-assignment": "warn",
      "preserve-caught-error": "warn",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // Dev-server hot-reload hint only (a file that exports a component and a helper reloads the whole page in dev);
      // it never affects the installed program, so it is off instead of splitting 28 files (Fix 112).
      "react-refresh/only-export-components": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: ["**/*.cjs"],
    rules: {
      // Electron preload and the desktop main process are CommonJS. require() is the module system, not a secret import.
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  // Disable rules that conflict with Prettier formatting.
  prettier,
);
