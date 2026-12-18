import type { PagesFunction } from "@cloudflare/workers-types";
import type { ActiveUpdateItem, Env, Gender } from "../../../src/core/types.ts";
import { MAX_UPLOAD_BYTES, parseDemographicsSheet } from "../../../src/core/parsing.ts";
import { batchUpdateDemographics, DbValidationError } from "../../../src/core/db.ts";
import {
  errorResponse,
  handleApiError,
  jsonResponse,
  mapGender,
  normalizeAgeInput,
  parseJsonBody,
} from "../_utils.ts";

interface BatchItemNormalized {
  name: string;
  gender?: Gender;
  age?: number | null;
  birth_year?: number | null;
  can_lead?: boolean;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const contentType = (context.request.headers.get("content-type") ?? "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      let formData: FormData;
      try {
        formData = (await context.request.formData()) as unknown as FormData;
      } catch {
        return errorResponse("multipart/form-data 요청을 읽을 수 없습니다.", 400, "INVALID_FORM_DATA");
      }

      const fileEntry = formData.get("file");
      if (
        typeof fileEntry !== "object" ||
        fileEntry === null ||
        typeof (fileEntry as { arrayBuffer?: unknown }).arrayBuffer !== "function"
      ) {
        return errorResponse("업로드할 파일을 선택해 주세요.", 400, "MISSING_FILES");
      }

      const fileObj = fileEntry as { name?: string; size?: number; arrayBuffer(): Promise<ArrayBuffer> };
      if (typeof fileObj.size === "number" && fileObj.size > MAX_UPLOAD_BYTES) {
        return errorResponse("파일이 너무 큽니다(최대 5MB).", 413, "PAYLOAD_TOO_LARGE");
      }

      const bytes = await fileObj.arrayBuffer();
      if (bytes.byteLength > MAX_UPLOAD_BYTES) {
        return errorResponse("파일이 너무 큽니다(최대 5MB).", 413, "PAYLOAD_TOO_LARGE");
      }
      if (bytes.byteLength === 0) {
        return errorResponse("빈 파일입니다.", 400, "EmptyFileError");
      }

      const parsed = await parseDemographicsSheet(
        bytes,
        typeof fileObj.name === "string" ? fileObj.name : undefined
      );

      const items: BatchItemNormalized[] = parsed.map((row) => {
        const { age, birth_year } = normalizeAgeInput(row.age_or_birth_year);
        return {
          name: row.name,
          gender: row.gender,
          age,
          birth_year,
        };
      });

      const result = await batchUpdateDemographics(context.env.DB, { items });
      return jsonResponse(result, 200);
    }

    const body = await parseJsonBody<Record<string, unknown>>(context.request);

    if (body.items !== undefined && !Array.isArray(body.items)) {
      throw new DbValidationError("items는 배열이어야 합니다.");
    }
    if (body.activeUpdates !== undefined && !Array.isArray(body.activeUpdates)) {
      throw new DbValidationError("activeUpdates는 배열이어야 합니다.");
    }

    const items: BatchItemNormalized[] = [];
    for (const rawItem of (body.items as unknown[]) ?? []) {
      if (typeof rawItem !== "object" || rawItem === null) {
        throw new DbValidationError("items 항목 형식이 올바르지 않습니다.");
      }
      const itemObj = rawItem as Record<string, unknown>;
      if (typeof itemObj.name !== "string") {
        throw new DbValidationError("각 항목의 이름은 문자열이어야 합니다.");
      }

      const normalized: BatchItemNormalized = { name: itemObj.name };
      if ("gender" in itemObj) {
        normalized.gender = mapGender(itemObj.gender);
      }
      if ("age_or_birth_year" in itemObj) {
        const { age, birth_year } = normalizeAgeInput(itemObj.age_or_birth_year);
        normalized.age = age;
        normalized.birth_year = birth_year;
      }
      if ("can_lead" in itemObj) {
        if (typeof itemObj.can_lead !== "boolean") {
          throw new DbValidationError("can_lead 값은 boolean이어야 합니다.");
        }
        normalized.can_lead = itemObj.can_lead;
      }
      items.push(normalized);
    }

    const activeUpdates: ActiveUpdateItem[] = [];
    for (const rawActive of (body.activeUpdates as unknown[]) ?? []) {
      if (typeof rawActive !== "object" || rawActive === null) {
        throw new DbValidationError("activeUpdates 항목 형식이 올바르지 않습니다.");
      }
      const obj = rawActive as Record<string, unknown>;
      if (typeof obj.id !== "string" || typeof obj.active !== "boolean") {
        throw new DbValidationError("activeUpdates 각 항목에는 id(string)와 active(boolean)가 필요합니다.");
      }
      activeUpdates.push({ id: obj.id, active: obj.active });
    }

    const result = await batchUpdateDemographics(context.env.DB, { items, activeUpdates });
    return jsonResponse(result, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
