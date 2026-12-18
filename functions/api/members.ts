import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../src/core/types.ts";
import { createCustomMember, DbValidationError, listMembers } from "../../src/core/db.ts";
import {
  handleApiError,
  jsonResponse,
  mapGender,
  normalizeAgeInput,
  parseJsonBody,
} from "./_utils.ts";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const url = new URL(context.request.url);
    const includeInactiveParam = url.searchParams.get("includeInactive");
    const includeInactive = includeInactiveParam === "false" ? false : true;
    const members = await listMembers(context.env.DB, { includeInactive });
    return jsonResponse({ members }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const body = await parseJsonBody<Record<string, unknown>>(context.request);
    if (typeof body.name !== "string") {
      throw new DbValidationError("이름을 입력해 주세요.");
    }

    const gender = body.gender !== undefined ? mapGender(body.gender) : null;
    const { age, birth_year } = normalizeAgeInput(body.age_or_birth_year);
    const prevGroup =
      typeof body.prev_group === "string" && body.prev_group.trim().length > 0
        ? body.prev_group.trim()
        : null;

    const member = await createCustomMember(context.env.DB, {
      name: body.name,
      gender,
      age,
      birth_year,
      prev_group: prevGroup,
    });

    return jsonResponse({ member }, 201);
  } catch (err) {
    return handleApiError(err);
  }
};
