import type { PagesFunction, Response as CfResponse } from "@cloudflare/workers-types";
import type { Env } from "../src/core/types.ts";

const SECURITY_HEADERS: ReadonlyArray<[string, string]> = [
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
];

function withSecurityHeaders(response: CfResponse): CfResponse {
  const headers = new Headers();
  response.headers.forEach((value, key) => {
    headers.append(key, value);
  });
  for (const [key, value] of SECURITY_HEADERS) {
    headers.set(key, value);
  }
  return new Response(response.body as BodyInit | null, {
    status: response.status,
    statusText: response.statusText,
    headers,
  }) as unknown as CfResponse;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  try {
    const response = await context.next();
    return withSecurityHeaders(response);
  } catch {
    const errorResponse = new Response(
      JSON.stringify({ error: "서버 처리 중 오류가 발생했습니다." }),
      {
        status: 500,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
        },
      }
    ) as unknown as CfResponse;
    return withSecurityHeaders(errorResponse);
  }
};
