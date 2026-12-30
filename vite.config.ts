import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { copyPgliteBundleAssets } from "./scripts/copy-pglite-assets.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { isMigrationFile } from "./scripts/migration-plan.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/** Opens the preview database while the dev server starts, before the first page is asked for. */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "sjmr-preview-database",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[preview] The preview database could not start:", err);
        throw err;
      }
    },
  };
}

/** The program name and logo of the About box, answered by the same code as the installed program. */
function brandingApiPlugin(): Plugin {
  return {
    name: "sjmr-branding-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const pathOnly = (req.url ?? "").split("?", 1)[0] ?? "";
          if (pathOnly !== "/__desktop/branding" && pathOnly !== "/__desktop/branding-session") {
            next();
            return;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          let body: Record<string, unknown> = {};
          if (chunks.length) {
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
            } catch {
              body = {};
            }
          }
          const mod = (await import(pathToFileURL(join(server.config.root, "desktop", "branding-store.mjs")).href)) as {
            handleBrandingHttp: (input: {
              root: string;
              method: string;
              pathname: string;
              body: Record<string, unknown>;
              loopback: boolean;
              strictLoopback: boolean;
            }) => Promise<{ status: number; body: Record<string, unknown> }>;
          };
          const result = await mod.handleBrandingHttp({
            root: server.config.root,
            method: req.method || "GET",
            pathname: pathOnly,
            body,
            loopback: true,
            strictLoopback: false,
          });
          res.statusCode = result.status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(result.body));
        } catch (err) {
          console.error("[branding] request failed", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Could not save branding." }));
          }
        }
      });
    },
  };
}

// The dev server answers only on this PC.
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "127.0.0.1",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  // Keep the browser database beside its .data and .wasm files during development.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  resolve: { tsconfigPaths: true },
  plugins: [
    pgliteBootstrapPlugin(),
    brandingApiPlugin(),
    tailwindcss(),
    // Fix 935: unzipper (inside exceljs) can also read ZIP files from Amazon S3 and names that library. SJMR never does and does not ship it.
    {
      name: "sjmr-no-aws",
      enforce: "pre" as const,
      resolveId: (id: string) => (id === "@aws-sdk/client-s3" ? "\0sjmr-no-aws" : undefined),
      load: (id: string) => (id === "\0sjmr-no-aws" ? "export default {};" : undefined),
    },
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: "vercel",
          }),
          {
            name: "sjmr-pglite-bundle-assets",
            apply: "build",
            closeBundle() {
              copyPgliteBundleAssets();
            },
          },
        ]
      : []),
    viteReact(),
  ],
}));
