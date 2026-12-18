import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMockD1 } from "./helpers/mock-d1.ts";
import { onRequest as middleware } from "../functions/_middleware.ts";
import { onRequestGet as healthHandler } from "../functions/api/health.ts";
import type { EventContext } from "@cloudflare/workers-types";
import type { Env } from "../src/core/types.ts";

function makeContext(request: Request, env: Env, nextFn?: () => Promise<Response>): EventContext<Env, string, Record<string, unknown>> {
  const fullEnv = {
    ...env,
    ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) },
  };
  return {
    request: request as unknown as EventContext<Env, string, Record<string, unknown>>["request"],
    env: fullEnv as unknown as EventContext<Env, string, Record<string, unknown>>["env"],
    params: {},
    data: {},
    functionPath: "/api/health",
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: (nextFn ?? (async () => new Response("Not Found", { status: 404 }))) as unknown as EventContext<Env, string, Record<string, unknown>>["next"],
  };
}

describe("M1 healthcheck and security middleware", () => {
  it("returns 200 connected with memberCount 0 and security headers", async () => {
    const mock = createMockD1();
    try {
      const req = new Request("http://localhost/api/health", { method: "GET" });
      const res = await middleware(
        makeContext(req, { DB: mock.d1 }, async () => {
          return (await healthHandler(makeContext(req, { DB: mock.d1 }))) as unknown as Response;
        })
      );

      assert.equal(res.status, 200);
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(res.headers.get("X-Frame-Options"), "DENY");
      assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");

      const body = (await res.json()) as { ok: boolean; db: string; memberCount: number };
      assert.deepEqual(body, { ok: true, db: "connected", memberCount: 0 });
    } finally {
      mock.close();
    }
  });

  it("catches unhandled errors and returns safe 500 JSON without stack trace", async () => {
    const mock = createMockD1();
    try {
      const req = new Request("http://localhost/api/boom", { method: "GET" });
      const res = await middleware(
        makeContext(req, { DB: mock.d1 }, async () => {
          throw new Error("INTERNAL_SECRET_DETAIL_SHOULD_NOT_LEAK");
        })
      );

      assert.equal(res.status, 500);
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
      const text = await res.text();
      assert.equal(text.includes("INTERNAL_SECRET_DETAIL_SHOULD_NOT_LEAK"), false);
      const parsed = JSON.parse(text) as { error: string };
      assert.equal(parsed.error, "서버 처리 중 오류가 발생했습니다.");
    } finally {
      mock.close();
    }
  });
});
