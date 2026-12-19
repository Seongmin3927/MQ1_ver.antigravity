import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { EventContext, PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../src/core/types.ts";
import { createMockD1 } from "../tests/helpers/mock-d1.ts";
import { onRequest as middleware } from "../functions/_middleware.ts";
import { onRequestGet as healthGet } from "../functions/api/health.ts";
import { onRequestPost as uploadPost } from "../functions/api/upload.ts";
import { onRequestGet as membersGet, onRequestPost as membersPost } from "../functions/api/members.ts";
import {
  onRequestPatch as memberPatch,
  onRequestDelete as memberDelete,
} from "../functions/api/members/[id].ts";
import { onRequestPost as demographicsBatchPost } from "../functions/api/members/demographics-batch.ts";
import {
  onRequestGet as groupingsGet,
  onRequestPost as groupingsPost,
} from "../functions/api/groupings.ts";
import { onRequestGet as groupingsLatestGet } from "../functions/api/groupings/latest.ts";
import { onRequestPost as groupingsAutoPost } from "../functions/api/groupings/auto.ts";
import {
  onRequestGet as groupingGet,
  onRequestPut as groupingPut,
  onRequestDelete as groupingDelete,
} from "../functions/api/groupings/[id].ts";
import { onRequestPost as appsScriptPost } from "../functions/api/integrations/apps-script.ts";
import { onRequestPost as resetPost } from "../functions/api/reset.ts";

const PUBLIC_DIR = path.resolve(process.cwd(), "public");
const PORT = Number(process.env.PORT || 8788);
const DB_PATH = process.env.LOCAL_DB_PATH || ":memory:";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function makeContext(
  request: Request,
  env: Env,
  params: Record<string, string>,
  functionPath: string,
  nextFn?: () => Promise<Response>
): EventContext<Env, string, Record<string, unknown>> {
  const fullEnv = {
    ...env,
    ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) },
  };
  return {
    request: request as unknown as EventContext<Env, string, Record<string, unknown>>["request"],
    env: fullEnv as unknown as EventContext<Env, string, Record<string, unknown>>["env"],
    params,
    data: {},
    functionPath,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: (nextFn ?? (async () => new Response("Not Found", { status: 404 }))) as unknown as EventContext<
      Env,
      string,
      Record<string, unknown>
    >["next"],
  };
}

async function dispatchApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  let handler: PagesFunction<Env> | null = null;
  let params: Record<string, string> = {};
  let functionPath = pathname;

  if (pathname === "/api/health" && method === "GET") {
    handler = healthGet;
  } else if (pathname === "/api/upload" && method === "POST") {
    handler = uploadPost;
  } else if (pathname === "/api/members" && method === "GET") {
    handler = membersGet;
  } else if (pathname === "/api/members" && method === "POST") {
    handler = membersPost;
  } else if (pathname === "/api/members/demographics-batch" && method === "POST") {
    handler = demographicsBatchPost;
  } else if (pathname.startsWith("/api/members/")) {
    const id = decodeURIComponent(pathname.slice("/api/members/".length));
    if (id && !id.includes("/")) {
      params = { id };
      functionPath = "/api/members/[id]";
      if (method === "PATCH") handler = memberPatch;
      else if (method === "DELETE") handler = memberDelete;
    }
  } else if (pathname === "/api/groupings" && method === "GET") {
    handler = groupingsGet;
  } else if (pathname === "/api/groupings" && method === "POST") {
    handler = groupingsPost;
  } else if (pathname === "/api/groupings/latest" && method === "GET") {
    handler = groupingsLatestGet;
  } else if (pathname === "/api/groupings/auto" && method === "POST") {
    handler = groupingsAutoPost;
  } else if (pathname === "/api/integrations/apps-script" && method === "POST") {
    handler = appsScriptPost;
  } else if (pathname === "/api/reset" && method === "POST") {
    handler = resetPost;
  } else if (pathname.startsWith("/api/groupings/")) {
    const id = decodeURIComponent(pathname.slice("/api/groupings/".length));
    if (id && !id.includes("/")) {
      params = { id };
      functionPath = "/api/groupings/[id]";
      if (method === "GET") handler = groupingGet;
      else if (method === "PUT") handler = groupingPut;
      else if (method === "DELETE") handler = groupingDelete;
    }
  }

  const nextFn = async (): Promise<Response> => {
    if (!handler) {
      return new Response(JSON.stringify({ error: "API 경로를 찾을 수 없습니다." }), {
        status: 404,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
    return (await handler(makeContext(request, env, params, functionPath))) as unknown as Response;
  };

  return (await middleware(
    makeContext(request, env, params, functionPath, nextFn)
  )) as unknown as Response;
}

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function serveStatic(reqPath: string, res: http.ServerResponse): void {
  const cleanPath = reqPath === "/" ? "/index.html" : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const content = fs.readFileSync(resolved);
  res.writeHead(200, {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(content);
}

const mock = createMockD1(DB_PATH);
const env: Env = { DB: mock.d1 };

const server = http.createServer(async (req, res) => {
  try {
    const urlStr = req.url || "/";
    const fullUrl = new URL(urlStr, `http://127.0.0.1:${PORT}`);

    if (!fullUrl.pathname.startsWith("/api/")) {
      serveStatic(fullUrl.pathname, res);
      return;
    }

    const method = (req.method || "GET").toUpperCase();
    const headers = new Headers();
    for (const [key, val] of Object.entries(req.headers)) {
      if (Array.isArray(val)) {
        for (const v of val) headers.append(key, v);
      } else if (val !== undefined) {
        headers.set(key, val);
      }
    }

    const hasBody = method !== "GET" && method !== "HEAD";
    const bodyBuf = hasBody ? await readRequestBody(req) : null;
    const webReq = new Request(fullUrl.toString(), {
      method,
      headers,
      body: hasBody && bodyBuf ? new Uint8Array(bodyBuf) : undefined,
    });

    const webRes = await dispatchApi(webReq, env);
    const outHeaders: Record<string, string> = {};
    webRes.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });
    const outBuf = Buffer.from(await webRes.arrayBuffer());
    res.writeHead(webRes.status, outHeaders);
    res.end(outBuf);
  } catch {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "로컬 서버 요청 처리 중 오류가 발생했습니다." }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Local dev server listening at http://127.0.0.1:${PORT} (DB: ${DB_PATH})`);
});

process.on("SIGINT", () => {
  server.close(() => {
    mock.close();
    process.exit(0);
  });
});

process.on("SIGTERM", () => {
  server.close(() => {
    mock.close();
    process.exit(0);
  });
});
