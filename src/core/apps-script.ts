import { mapGender, normalizeName, splitAgeBirth, SUNDAY_WORSHIP } from "./parsing.ts";
import type { Gender } from "./types.ts";

export type AppsScriptImportType = "attendance" | "demographics";

export interface AttendanceSyncRecord {
  name: string;
  prev_group: string | null;
  attendance_rate: number | null;
  sunday_rate: number | null;
}

export interface DemographicsSyncRecord {
  name: string;
  prev_group: string | null;
  gender: Gender;
  age: number | null;
  birth_year: number | null;
}

export class AppsScriptValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppsScriptValidationError";
  }
}

export class AppsScriptPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppsScriptPayloadError";
  }
}

export class AppsScriptFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppsScriptFetchError";
  }
}

const STANDARD_MACRO_PATH_RE = /^\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;
const WORKSPACE_MACRO_PATH_RE = /^\/a\/macros\/[A-Za-z0-9.-]+\/s\/[A-Za-z0-9_-]{10,}\/exec$/;
const ALLOWED_REDIRECT_HOSTS = new Set(["script.google.com", "script.googleusercontent.com"]);

export function validateAppsScriptUrl(rawUrl: string): URL {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw new AppsScriptValidationError("Apps Script 웹 앱 URL을 입력해 주세요.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppsScriptValidationError(
      "올바른 URL 형식이 아닙니다. https://script.google.com/macros/s/.../exec 형식의 URL을 입력해 주세요."
    );
  }

  if (parsed.protocol !== "https:") {
    throw new AppsScriptValidationError("Apps Script 웹 앱 URL은 https:// 프로토콜만 허용됩니다.");
  }

  if (parsed.hostname !== "script.google.com") {
    throw new AppsScriptValidationError(
      "보안을 위해 script.google.com 도메인의 Apps Script 웹 앱 URL만 허용됩니다."
    );
  }

  if (parsed.port || parsed.username || parsed.password) {
    throw new AppsScriptValidationError("허용되지 않는 URL 구성 요소가 포함되어 있습니다.");
  }

  if (
    !STANDARD_MACRO_PATH_RE.test(parsed.pathname) &&
    !WORKSPACE_MACRO_PATH_RE.test(parsed.pathname)
  ) {
    throw new AppsScriptValidationError(
      "Apps Script 웹 앱 실행 URL(/macros/s/.../exec) 형식이 아닙니다."
    );
  }

  return parsed;
}

export function buildAppsScriptFetchUrl(
  validUrl: URL,
  importType: AppsScriptImportType
): string {
  const next = new URL(validUrl.toString());
  next.searchParams.set("format", "json");
  next.searchParams.set("type", importType);
  return next.toString();
}

export async function fetchAppsScriptJson(
  validUrl: URL,
  importType: AppsScriptImportType,
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  let currentUrl = buildAppsScriptFetchUrl(validUrl, importType);

  for (let hop = 0; hop <= 3; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let res: Response;
    try {
      res = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "application/json, text/plain;q=0.9",
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new AppsScriptFetchError(
          "Apps Script 서버 응답 시간이 초과되었습니다(15초). 잠시 후 다시 시도해 주세요."
        );
      }
      throw new AppsScriptFetchError(
        "Apps Script 웹 앱에 연결할 수 없습니다. URL과 배포 상태를 확인해 주세요."
      );
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) {
        throw new AppsScriptFetchError("Apps Script 리다이렉트 위치를 확인할 수 없습니다.");
      }
      if (hop === 3) {
        throw new AppsScriptFetchError("Apps Script 리다이렉트 횟수가 너무 많습니다.");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, currentUrl);
      } catch {
        throw new AppsScriptFetchError("유효하지 않은 Apps Script 리다이렉트 URL입니다.");
      }
      if (nextUrl.protocol !== "https:" || !ALLOWED_REDIRECT_HOSTS.has(nextUrl.hostname)) {
        throw new AppsScriptFetchError(
          `허용되지 않은 리다이렉트 호스트입니다: ${nextUrl.hostname}`
        );
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    if (!res.ok) {
      throw new AppsScriptFetchError(`Apps Script 요청이 실패했습니다 (HTTP ${res.status}).`);
    }

    const text = (await res.text()).trim();
    if (!text) {
      throw new AppsScriptFetchError("Apps Script 응답이 비어 있습니다.");
    }
    if (text.startsWith("<")) {
      throw new AppsScriptFetchError(
        "Apps Script가 JSON 대신 웹/로그인 페이지를 반환했습니다. 웹 앱 배포 시 액세스 권한을 '모든 사용자'로 설정했는지 확인해 주세요."
      );
    }

    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppsScriptFetchError(
        "Apps Script가 JSON 대신 웹/로그인 페이지를 반환했습니다. 웹 앱 배포 시 액세스 권한을 '모든 사용자'로 설정했는지 확인해 주세요."
      );
    }
  }

  throw new AppsScriptFetchError("Apps Script 리다이렉트 횟수가 너무 많습니다.");
}

function roundRate(attended: number, held: number): number | null {
  if (held <= 0) return null;
  return Math.round((attended / held) * 10000) / 10000;
}

export function parseAppsScriptAttendancePayload(payload: unknown): {
  spreadsheetTitle: string | null;
  syncedAt: string | null;
  records: AttendanceSyncRecord[];
} {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new AppsScriptPayloadError("출석부 JSON 응답 형식이 올바르지 않습니다.");
  }

  const obj = payload as Record<string, unknown>;
  if (!Array.isArray(obj.meetings) || !Array.isArray(obj.quarters)) {
    throw new AppsScriptPayloadError(
      "출석부 데이터(meetings, quarters)를 찾을 수 없습니다. 출석부 시트에 Code.gs가 올바르게 배포되었는지 확인해 주세요."
    );
  }

  const meetings = obj.meetings.map((m) => String(m ?? ""));
  const numMeetings = meetings.length;
  const sundayIdx = meetings.findIndex((m) => m.replace(/\s+/g, "").includes(SUNDAY_WORSHIP));

  const accByName = new Map<
    string,
    {
      prev_group: string | null;
      mAtt: number[];
      mDen: number[];
    }
  >();

  for (const rawQ of obj.quarters) {
    if (typeof rawQ !== "object" || rawQ === null || Array.isArray(rawQ)) continue;
    const q = rawQ as Record<string, unknown>;
    if (!Array.isArray(q.cols) || !Array.isArray(q.members)) continue;

    const cols = q.cols;
    const members = q.members;
    const heldMask = new Array<boolean>(cols.length).fill(false);

    for (const rawMem of members) {
      if (!Array.isArray(rawMem) || rawMem.length < 3) continue;
      const bits = String(rawMem[2] ?? "");
      const limit = Math.min(cols.length, bits.length);
      for (let i = 0; i < limit; i++) {
        if (bits.charAt(i) === "1") {
          heldMask[i] = true;
        }
      }
    }

    const colMeetingIdx = new Array<number>(cols.length).fill(-1);
    for (let i = 0; i < cols.length; i++) {
      if (!heldMask[i]) continue;
      const colEntry = cols[i];
      const mIdx = Array.isArray(colEntry) ? Number(colEntry[2]) : -1;
      if (Number.isInteger(mIdx) && mIdx >= 0 && mIdx < numMeetings) {
        colMeetingIdx[i] = mIdx;
      }
    }

    for (const rawMem of members) {
      if (!Array.isArray(rawMem) || rawMem.length < 3) continue;
      const rawGroup = String(rawMem[0] ?? "").trim();
      const name = normalizeName(rawMem[1]);
      if (!name) continue;
      const bits = String(rawMem[2] ?? "");

      let acc = accByName.get(name);
      if (!acc) {
        acc = {
          prev_group: null,
          mAtt: new Array<number>(numMeetings).fill(0),
          mDen: new Array<number>(numMeetings).fill(0),
        };
        accByName.set(name, acc);
      }

      if (rawGroup && rawGroup !== "미지정") {
        acc.prev_group = rawGroup;
      } else if (!acc.prev_group && rawGroup) {
        acc.prev_group = rawGroup;
      }

      const limit = Math.min(cols.length, bits.length);
      for (let i = 0; i < cols.length; i++) {
        const mIdx = colMeetingIdx[i];
        if (mIdx < 0) continue;
        acc.mDen[mIdx] += 1;
        if (i < limit && bits.charAt(i) === "1") {
          acc.mAtt[mIdx] += 1;
        }
      }
    }
  }

  const records: AttendanceSyncRecord[] = [];
  for (const [name, acc] of accByName.entries()) {
    const mRates = meetings.map((_, idx) =>
      acc.mDen[idx] > 0 ? acc.mAtt[idx] / acc.mDen[idx] : null
    );
    const validRates = mRates.filter((v): v is number => v !== null);
    const attendanceRate =
      validRates.length > 0
        ? Math.round((validRates.reduce((sum, r) => sum + r, 0) / validRates.length) * 10000) /
          10000
        : null;
    const sundayRate =
      sundayIdx !== -1 && mRates[sundayIdx] !== null
        ? Math.round((mRates[sundayIdx] as number) * 10000) / 10000
        : null;

    records.push({
      name,
      prev_group: acc.prev_group,
      attendance_rate: attendanceRate,
      sunday_rate: sundayRate,
    });
  }

  if (records.length === 0) {
    throw new AppsScriptPayloadError(
      "출석부에서 유효한 멤버 데이터를 찾지 못했습니다. 분기 시트 형식을 확인해 주세요."
    );
  }

  return {
    spreadsheetTitle:
      typeof obj.spreadsheetTitle === "string" && obj.spreadsheetTitle.trim()
        ? obj.spreadsheetTitle.trim()
        : null,
    syncedAt:
      typeof obj.syncedAt === "string" && obj.syncedAt.trim() ? obj.syncedAt.trim() : null,
    records,
  };
}

function normalizeHeaderKey(key: string): string {
  return key.replace(/\s+/g, "").replace(/_/g, "").toLowerCase();
}

const DEMO_NAME_KEYS = new Set(["이름", "성명", "name"]);
const DEMO_GENDER_KEYS = new Set(["성별", "gender", "sex"]);
const DEMO_AGE_KEYS = new Set([
  "나이또는출생연도",
  "나이",
  "출생연도",
  "생년",
  "출생년도",
  "age",
  "birthyear",
  "birth",
]);
const DEMO_GROUP_KEYS = new Set(["기존조", "이전조", "작년조", "조", "prevgroup"]);

export function parseAppsScriptDemographicsPayload(
  payload: unknown,
  refYear = new Date().getFullYear()
): {
  spreadsheetTitle: string | null;
  syncedAt: string | null;
  sheetName: string | null;
  records: DemographicsSyncRecord[];
} {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new AppsScriptPayloadError("인적사항 JSON 응답 형식이 올바르지 않습니다.");
  }

  const obj = payload as Record<string, unknown>;
  const rawRows = Array.isArray(obj.rows)
    ? obj.rows
    : Array.isArray(obj.demographics)
      ? obj.demographics
      : null;

  if (!rawRows) {
    if (Array.isArray(obj.quarters)) {
      throw new AppsScriptPayloadError(
        "인적사항 데이터를 찾지 못했습니다. 최신 Code.gs를 재배포했는지, 그리고 '성별·나이 입력 / 엑셀'의 엑셀 양식(기존조·이름·성별·나이_또는_출생연도)에 맞춘 시트가 있는지 확인해 주세요."
      );
    }
    throw new AppsScriptPayloadError(
      "인적사항 응답(rows)을 찾을 수 없습니다. '성별·나이 입력 / 엑셀'의 엑셀 양식에 맞춰 시트를 구성했는지 확인해 주세요."
    );
  }

  let hasNameKey = false;
  let hasDemoField = false;
  const deduped = new Map<string, DemographicsSyncRecord>();

  for (const rawRow of rawRows) {
    if (typeof rawRow !== "object" || rawRow === null || Array.isArray(rawRow)) continue;
    const row = rawRow as Record<string, unknown>;

    let rawName: unknown = undefined;
    let rawGender: unknown = undefined;
    let rawAge: unknown = undefined;
    let rawGroup: unknown = undefined;

    for (const [k, v] of Object.entries(row)) {
      const nk = normalizeHeaderKey(k);
      if (DEMO_NAME_KEYS.has(nk)) {
        hasNameKey = true;
        rawName = v;
      } else if (DEMO_GENDER_KEYS.has(nk)) {
        hasDemoField = true;
        rawGender = v;
      } else if (DEMO_AGE_KEYS.has(nk)) {
        hasDemoField = true;
        rawAge = v;
      } else if (DEMO_GROUP_KEYS.has(nk)) {
        rawGroup = v;
      }
    }

    const name = normalizeName(rawName);
    if (!name) continue;

    const gender = mapGender(rawGender);
    const { age, birth_year } = splitAgeBirth(rawAge, refYear);
    const prevGroupRaw =
      typeof rawGroup === "string" || typeof rawGroup === "number"
        ? String(rawGroup).trim()
        : "";

    deduped.set(name, {
      name,
      prev_group: prevGroupRaw || null,
      gender,
      age,
      birth_year,
    });
  }

  if (!hasNameKey || !hasDemoField || deduped.size === 0) {
    throw new AppsScriptPayloadError(
      "인적사항 양식(이름·성별·나이_또는_출생연도)에 맞지 않거나 유효한 인원 데이터가 없습니다. 상단 '성별·나이 입력 / 엑셀'의 엑셀 양식을 참고해 주세요."
    );
  }

  return {
    spreadsheetTitle:
      typeof obj.spreadsheetTitle === "string" && obj.spreadsheetTitle.trim()
        ? obj.spreadsheetTitle.trim()
        : null,
    syncedAt:
      typeof obj.syncedAt === "string" && obj.syncedAt.trim() ? obj.syncedAt.trim() : null,
    sheetName:
      typeof obj.sheetName === "string" && obj.sheetName.trim() ? obj.sheetName.trim() : null,
    records: Array.from(deduped.values()),
  };
}
