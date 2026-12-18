import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../../src/core/types.ts";
import {
  DbValidationError,
  deleteMember,
  updateMember,
} from "../../../src/core/db.ts";
import {
  errorResponse,
  handleApiError,
  jsonResponse,
  mapGender,
  normalizeAgeInput,
  parseJsonBody,
} from "../_utils.ts";

function extractId(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export const onRequestPatch: PagesFunction<Env> = async (context) => {
  try {
    const id = extractId(context.params.id);
    if (!id) {
      return errorResponse("유효하지 않은 멤버 ID입니다.", 400, "VALIDATION_ERROR");
    }

    const body = await parseJsonBody<Record<string, unknown>>(context.request);
    const patch: Parameters<typeof updateMember>[2] = {};

    if ("name" in body) {
      if (typeof body.name !== "string") {
        throw new DbValidationError("이름은 문자열이어야 합니다.");
      }
      patch.name = body.name;
    }

    if ("gender" in body) {
      patch.gender = mapGender(body.gender);
    }

    if ("age_or_birth_year" in body) {
      const { age, birth_year } = normalizeAgeInput(body.age_or_birth_year);
      patch.age = age;
      patch.birth_year = birth_year;
    }

    if ("prev_group" in body) {
      if (body.prev_group !== null && typeof body.prev_group !== "string") {
        throw new DbValidationError("기존 조는 문자열 또는 null이어야 합니다.");
      }
      patch.prev_group = body.prev_group;
    }

    if ("active" in body) {
      if (typeof body.active !== "boolean") {
        throw new DbValidationError("active 값은 boolean이어야 합니다.");
      }
      patch.active = body.active;
    }

    if ("can_lead" in body) {
      if (typeof body.can_lead !== "boolean") {
        throw new DbValidationError("can_lead 값은 boolean이어야 합니다.");
      }
      patch.can_lead = body.can_lead;
    }

    const member = await updateMember(context.env.DB, id, patch);
    return jsonResponse({ member }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const id = extractId(context.params.id);
    if (!id) {
      return errorResponse("유효하지 않은 멤버 ID입니다.", 400, "VALIDATION_ERROR");
    }

    await deleteMember(context.env.DB, id);
    return jsonResponse({ ok: true }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
