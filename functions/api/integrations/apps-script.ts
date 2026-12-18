import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../../src/core/types.ts";
import {
  AppsScriptFetchError,
  AppsScriptPayloadError,
  AppsScriptValidationError,
  fetchAppsScriptJson,
  parseAppsScriptAttendancePayload,
  parseAppsScriptDemographicsPayload,
  validateAppsScriptUrl,
  type AppsScriptImportType,
} from "../../../src/core/apps-script.ts";
import { mergeAttendanceMembers, mergeDemographicsMembers } from "../../../src/core/db.ts";
import { errorResponse, handleApiError, jsonResponse, parseJsonBody } from "../_utils.ts";

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const body = await parseJsonBody<Record<string, unknown>>(context.request);

    const rawType = body.importType;
    if (rawType !== "attendance" && rawType !== "demographics") {
      return errorResponse(
        "불러올 데이터 유형(importType)은 'attendance' 또는 'demographics'여야 합니다.",
        400,
        "INVALID_IMPORT_TYPE"
      );
    }
    const importType: AppsScriptImportType = rawType;

    let validUrl: URL;
    try {
      validUrl = validateAppsScriptUrl(typeof body.url === "string" ? body.url : "");
    } catch (err) {
      if (err instanceof AppsScriptValidationError) {
        return errorResponse(err.message, 400, "INVALID_APPS_SCRIPT_URL");
      }
      throw err;
    }

    let payload: unknown;
    try {
      payload = await fetchAppsScriptJson(validUrl, importType);
    } catch (err) {
      if (err instanceof AppsScriptFetchError) {
        return errorResponse(err.message, 502, "APPS_SCRIPT_FETCH_ERROR");
      }
      throw err;
    }

    if (importType === "attendance") {
      let parsed: ReturnType<typeof parseAppsScriptAttendancePayload>;
      try {
        parsed = parseAppsScriptAttendancePayload(payload);
      } catch (err) {
        if (err instanceof AppsScriptPayloadError) {
          return errorResponse(err.message, 400, "INVALID_PAYLOAD");
        }
        throw err;
      }

      const merged = await mergeAttendanceMembers(context.env.DB, parsed.records);
      return jsonResponse(
        {
          ok: true,
          importType: "attendance",
          spreadsheetTitle: parsed.spreadsheetTitle,
          syncedAt: parsed.syncedAt ?? new Date().toISOString(),
          count: merged.total,
          inserted: merged.inserted,
          updated: merged.updated,
          members: merged.members,
        },
        200
      );
    }

    let parsedDemo: ReturnType<typeof parseAppsScriptDemographicsPayload>;
    try {
      parsedDemo = parseAppsScriptDemographicsPayload(payload);
    } catch (err) {
      if (err instanceof AppsScriptPayloadError) {
        return errorResponse(err.message, 400, "INVALID_PAYLOAD");
      }
      throw err;
    }

    const mergedDemo = await mergeDemographicsMembers(context.env.DB, parsedDemo.records);
    return jsonResponse(
      {
        ok: true,
        importType: "demographics",
        spreadsheetTitle: parsedDemo.spreadsheetTitle,
        sheetName: parsedDemo.sheetName,
        syncedAt: parsedDemo.syncedAt ?? new Date().toISOString(),
        count: mergedDemo.total,
        inserted: mergedDemo.inserted,
        updated: mergedDemo.updated,
        members: mergedDemo.members,
      },
      200
    );
  } catch (err) {
    return handleApiError(err);
  }
};
