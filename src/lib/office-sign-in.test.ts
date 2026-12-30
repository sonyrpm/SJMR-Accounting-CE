import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { DuplicateSignInError } from "./local-auth.ts";
import { MAIN_PC_UNREACHABLE, mapOfficeReachError, signInThenWarm } from "./office-sign-in.ts";
import { resetLocalSql } from "./local-db.ts";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => data.clear(),
  };
}

function installBrowser() {
  const local = memoryStorage();
  const session = memoryStorage();
  globalThis.localStorage = local as Storage;
  globalThis.sessionStorage = session as Storage;
  globalThis.window = {
    location: { hostname: "100.108.117.86", href: "http://127.0.0.1/", pathname: "/", search: "" },
    localStorage: local,
    sessionStorage: session,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    dispatchEvent() {},
  } as unknown as Window & typeof globalThis;
}

type Hit = { url: string; session: string; device: string };

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

function stubFetch(origin: string) {
  const previous = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const abs = url.startsWith("/") ? origin + url : url;
    return previous(abs, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = previous;
  };
}

function booksHandler(hits: Hit[], loginMode: "ok" | "wrong" | "down"): http.RequestListener {
  return (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      hits.push({
        url: req.url || "",
        session: String(req.headers["x-sjmr-net-session"] || ""),
        device: String(req.headers["x-sjmr-device"] || ""),
      });
      if (req.url === "/sjmr-desktop.json") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ installed: true, name: "SJMR Accounting" }));
        return;
      }
      if (req.url === "/__desktop/login") {
        if (loginMode === "down") {
          res.destroy();
          return;
        }
        if (loginMode === "wrong") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Wrong password" }));
          return;
        }
        const parsed = JSON.parse(body) as { password?: string };
        if (parsed.password !== "secret") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Wrong password" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          sessionId: "sess-1234567890abcdef",
          staff: {
            id: "staff-1",
            user_id: "user-1",
            username: "admin",
            name: "Administrator",
            role: "ADMIN",
            permissions: "{}",
            is_active: true,
            must_change_password: false,
          },
        }));
        return;
      }
      if (req.url === "/__desktop/sql") {
        if (!req.headers["x-sjmr-net-session"]) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Sign in to this company first. The books were not changed." }));
          return;
        }
        const text = String((JSON.parse(body) as { text?: string }).text || "");
        let rows: Record<string, unknown>[] = [];
        if (text.includes("select id from settings where id = 'company'")) rows = [{ id: "company" }];
        else if (text.includes("password_hash from staff_users")) rows = [{ id: "staff-1", password_hash: "pbkdf2$kept" }];
        else if (text.includes("books_ready_version")) rows = [{ books_ready_version: 24 }];
        else if (text.includes("software_name")) rows = [{ software_name: "SJMR Accounting" }];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, rows }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  };
}

test("desktop sign-in opens the books only after the password check", async () => {
  installBrowser();
  await resetLocalSql();
  const hits: Hit[] = [];
  const { server, origin } = await listen(booksHandler(hits, "ok"));
  const restore = stubFetch(origin);
  try {
    const result = await signInThenWarm("admin", "secret");
    assert.equal(result.desktop, true);
    assert.equal(result.staff.username, "admin");
    const loginAt = hits.findIndex((hit) => hit.url === "/__desktop/login");
    const sqlAt = hits.findIndex((hit) => hit.url === "/__desktop/sql");
    assert.ok(loginAt >= 0);
    assert.ok(sqlAt > loginAt);
    const login = hits.find((hit) => hit.url === "/__desktop/login");
    assert.match(login?.device || "", /^[0-9a-f-]{36}$/i);
    assert.equal(login?.device, globalThis.localStorage.getItem("sjmr-device-id"));
    const sql = hits.filter((hit) => hit.url === "/__desktop/sql");
    assert.ok(sql.length > 0);
    assert.equal(sql.some((hit) => !hit.session), false);
    const { booksReady } = await import("./local-db.ts");
    await Promise.race([
      booksReady().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 15000)),
    ]);
  } finally {
    restore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetLocalSql();
  }
});

test("a wrong office password stays Wrong password and does not query the books", async () => {
  installBrowser();
  await resetLocalSql();
  const hits: Hit[] = [];
  const { server, origin } = await listen(booksHandler(hits, "wrong"));
  const restore = stubFetch(origin);
  try {
    await assert.rejects(() => signInThenWarm("admin", "nope"), /Wrong password/);
    assert.equal(hits.some((hit) => hit.url === "/__desktop/sql"), false);
  } finally {
    restore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an unreachable main PC names the VPN instead of a books error", async () => {
  installBrowser();
  await resetLocalSql();
  const hits: Hit[] = [];
  const { server, origin } = await listen(booksHandler(hits, "down"));
  const restore = stubFetch(origin);
  try {
    await assert.rejects(() => signInThenWarm("admin", "secret"), new RegExp(MAIN_PC_UNREACHABLE.replace(/[.]/g, "\\.")));
    assert.equal(hits.some((hit) => hit.url === "/__desktop/sql"), false);
    assert.equal(mapOfficeReachError(new Error("Failed to fetch")), MAIN_PC_UNREACHABLE);
    assert.equal(mapOfficeReachError(new Error("Failed to fetch"), "server"), "This PC could not finish sign-in. The books on this computer did not answer. Wait a moment and try again. This is not a VPN problem.");
    assert.equal(mapOfficeReachError(new Error("Wrong password")), "Wrong password");
  } finally {
    restore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an idle sign-in elsewhere keeps the session table and posts force on Yes", async () => {
  installBrowser();
  await resetLocalSql();
  const sessions = [{ ip: "10.1.0.5", via: "LAN", app: "SJMR app", lastActive: "2026-10-09T04:00:00.000Z", status: "Idle" }];
  const bodies: Array<{ force?: boolean }> = [];
  const { server, origin } = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (req.url === "/sjmr-desktop.json") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ installed: true, name: "SJMR Accounting" }));
        return;
      }
      if (req.url === "/__desktop/login") {
        const parsed = JSON.parse(raw) as { force?: boolean };
        bodies.push(parsed);
        if (parsed.force === true) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            ok: true,
            sessionId: "sess-1234567890abcdef",
            staff: {
              id: "staff-1",
              user_id: "user-1",
              username: "admin",
              name: "Administrator",
              role: "ADMIN",
              permissions: "{}",
              is_active: true,
              must_change_password: false,
            },
          }));
          return;
        }
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({
          ok: false,
          code: "idle",
          error: "Ada is already signed in on another computer and is idle. Sign out that computer?",
          sessions,
        }));
        return;
      }
      if (req.url === "/__desktop/sql") {
        res.writeHead(200, { "content-type": "application/json" });
        const text = String((JSON.parse(raw || "{}") as { text?: string }).text || "");
        let rows: Record<string, unknown>[] = [];
        if (text.includes("select id from settings where id = 'company'")) rows = [{ id: "company" }];
        else if (text.includes("password_hash from staff_users")) rows = [{ id: "staff-1", password_hash: "pbkdf2$kept" }];
        else if (text.includes("books_ready_version")) rows = [{ books_ready_version: 24 }];
        else if (text.includes("software_name")) rows = [{ software_name: "SJMR Accounting" }];
        res.end(JSON.stringify({ ok: true, rows }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  const restore = stubFetch(origin);
  try {
    await assert.rejects(() => signInThenWarm("admin", "secret"), (err: unknown) => {
      assert.equal(err instanceof DuplicateSignInError, true);
      const dup = err as DuplicateSignInError;
      assert.equal(dup.code, "idle");
      assert.deepEqual(dup.sessions, sessions);
      return true;
    });
    const second = await signInThenWarm("admin", "secret", { force: true });
    assert.equal(second.staff.username, "admin");
    assert.equal(bodies.at(-1)?.force, true);
    const { booksReady } = await import("./local-db.ts");
    await Promise.race([
      booksReady().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 15000)),
    ]);
  } finally {
    restore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetLocalSql();
  }
});

test("expired raw SQL clears sign-in and redirects without replaying the statement", async () => {
  installBrowser();
  sessionStorage.setItem("sjmr.net-session", "expired");
  localStorage.setItem("sjmr.net-session", "expired");
  const destinations: string[] = [];
  window.location.replace = (value: string | URL) => { destinations.push(String(value)); };
  const previous = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ ok: false, code: "SESSION_EXPIRED", error: "Sign in again" }), { status: 401 });
  }) as typeof fetch;
  try {
    const { lanQuery } = await import("./lan-sql.ts");
    await assert.rejects(lanQuery("select password_hash from staff_users"), /Sign in again/);
    assert.equal(calls, 1, "an expired statement must never be retried with host privileges");
    assert.equal(sessionStorage.getItem("sjmr.net-session"), null);
    assert.equal(localStorage.getItem("sjmr.net-session"), null);
    assert.deepEqual(destinations, ["/login"]);
  } finally {
    globalThis.fetch = previous;
  }
});

test("main-PC staff warmup leaves schema and administrator setup to server actions", async () => {
  const { forgetFnStatus } = await import("./server-fn-client.ts");
  const { getLocalSql } = await import("./local-db.ts");
  const previous = globalThis.fetch;
  try {
    for (const role of ["SALES", "ACCOUNTANT", "VIEWER"]) {
      installBrowser();
      Object.assign(window, { sjmrOffice: { hostPdfToken: async () => "main-token" } });
      sessionStorage.setItem("sjmr.net-session", role);
      await resetLocalSql();
      forgetFnStatus();
      const hits: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        hits.push(url);
        const answer = url === "/sjmr-desktop.json" ? { installed: true }
          : url === "/__desktop/books-status" ? { hasCompany: true }
          : url === "/__desktop/fn-status" ? { mode: "all", names: [], closed: true }
          : { ok: false, error: "Forbidden bootstrap SQL" };
        return new Response(JSON.stringify(answer), { status: url === "/__desktop/sql" ? 403 : 200 });
      }) as typeof fetch;
      await getLocalSql();
      assert.equal(hits.includes("/__desktop/sql"), false, role + " must not prepare schema or staff credentials in the window");
    }
  } finally {
    globalThis.fetch = previous;
    await resetLocalSql();
    forgetFnStatus();
  }
});
