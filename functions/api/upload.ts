import type { PagesFunction } from "@cloudflare/workers-types";
import type { Env } from "../../src/core/types.ts";
import { MAX_UPLOAD_BYTES, parseAndMerge } from "../../src/core/parsing.ts";
import { upsertMembers } from "../../src/core/db.ts";
import { errorResponse, handleApiError, jsonResponse } from "./_utils.ts";

interface UploadedFileLike {
  name?: string;
  size?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function isUploadedFile(entry: unknown): entry is UploadedFileLike {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { arrayBuffer?: unknown }).arrayBuffer === "function"
  );
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    let formData: FormData;
    try {
      formData = (await context.request.formData()) as unknown as FormData;
    } catch {
      return errorResponse(
        "multipart/form-data 형식의 파일 업로드 요청이 필요합니다.",
        400,
        "INVALID_FORM_DATA"
      );
    }

    const membersEntry = formData.get("members_file");
    const attendanceEntry = formData.get("attendance_file");

    if (
      !isUploadedFile(membersEntry) ||
      !isUploadedFile(attendanceEntry) ||
      (typeof membersEntry.name === "string" && membersEntry.name.trim() === "") ||
      (typeof attendanceEntry.name === "string" && attendanceEntry.name.trim() === "")
    ) {
      return errorResponse(
        "인적사항 파일과 출석부 파일을 모두 선택해 주세요.",
        400,
        "MISSING_FILES"
      );
    }

    if (typeof membersEntry.size === "number" && membersEntry.size > MAX_UPLOAD_BYTES) {
      return errorResponse("인적사항 파일이 너무 큽니다(최대 5MB).", 413, "PAYLOAD_TOO_LARGE");
    }
    if (typeof attendanceEntry.size === "number" && attendanceEntry.size > MAX_UPLOAD_BYTES) {
      return errorResponse("출석부 파일이 너무 큽니다(최대 5MB).", 413, "PAYLOAD_TOO_LARGE");
    }

    const [membersBuf, attendanceBuf] = await Promise.all([
      membersEntry.arrayBuffer(),
      attendanceEntry.arrayBuffer(),
    ]);

    if (membersBuf.byteLength > MAX_UPLOAD_BYTES) {
      return errorResponse("인적사항 파일이 너무 큽니다(최대 5MB).", 413, "PAYLOAD_TOO_LARGE");
    }
    if (attendanceBuf.byteLength > MAX_UPLOAD_BYTES) {
      return errorResponse("출석부 파일이 너무 큽니다(최대 5MB).", 413, "PAYLOAD_TOO_LARGE");
    }
    if (membersBuf.byteLength === 0) {
      return errorResponse("인적사항 파일이 비어 있습니다.", 400, "EmptyFileError");
    }
    if (attendanceBuf.byteLength === 0) {
      return errorResponse("출석부 파일이 비어 있습니다.", 400, "EmptyFileError");
    }

    const membersFilename = typeof membersEntry.name === "string" ? membersEntry.name : undefined;
    const attendanceFilename =
      typeof attendanceEntry.name === "string" ? attendanceEntry.name : undefined;

    const records = await parseAndMerge(membersBuf, attendanceBuf, {
      membersFilename,
      attendanceFilename,
    });

    const members = await upsertMembers(context.env.DB, records);
    return jsonResponse({ ok: true, count: members.length, members }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
