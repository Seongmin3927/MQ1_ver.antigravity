import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../../src/core/types.ts";
import { getLatestGrouping } from "../../../src/core/db.ts";
import { handleApiError, jsonResponse, makeHydrateStats } from "../_utils.ts";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const hydrateStats = makeHydrateStats(context.env.DB);
    const grouping = await getLatestGrouping(context.env.DB, hydrateStats);
    return jsonResponse({ grouping }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
