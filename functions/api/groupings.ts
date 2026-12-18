import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../src/core/types.ts";
import { listGroupings } from "../../src/core/db.ts";
import { handleApiError, jsonResponse } from "./_utils.ts";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const groupings = await listGroupings(context.env.DB);
    return jsonResponse({ groupings }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
