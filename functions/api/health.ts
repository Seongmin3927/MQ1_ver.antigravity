import type { PagesFunction, Response as CfResponse } from "@cloudflare/workers-types";
import type { Env, HealthResponse } from "../../src/core/types.ts";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const row = await context.env.DB.prepare("SELECT COUNT(*) AS cnt FROM members").first<{
    cnt: number;
  }>();
  const memberCount = Number(row?.cnt ?? 0);

  const payload: HealthResponse = {
    ok: true,
    db: "connected",
    memberCount,
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
  }) as unknown as CfResponse;
};
