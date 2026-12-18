import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../src/core/types.ts";
import { resetAllData } from "../../src/core/db.ts";
import { handleApiError, jsonResponse } from "./_utils.ts";

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const result = await resetAllData(context.env.DB);
    return jsonResponse({ ok: true, ...result }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
