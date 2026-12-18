import type { D1Database, Response as CfResponse } from "@cloudflare/workers-types";
import type {
  AttendanceCriteria,
  GroupStats,
  GroupingMember,
} from "../../src/core/types.ts";
import { mapGender, ParsingError, splitAgeBirth } from "../../src/core/parsing.ts";
import { buildPrevPairs, computeGroupStats, normalizePrevPairs } from "../../src/core/grouping.ts";
import {
  buildPrevPairsFromDb,
  DbConflictError,
  DbNotFoundError,
  DbValidationError,
  type HydrateStatsFn,
} from "../../src/core/db.ts";

export class InvalidJsonError extends Error {
  readonly status = 400;
  readonly code = "INVALID_JSON";

  constructor(message = "올바른 JSON 요청 본문이 아닙니다.") {
    super(message);
    this.name = "InvalidJsonError";
  }
}

export function jsonResponse(data: unknown, status = 200): CfResponse {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
  }) as unknown as CfResponse;
}

export function errorResponse(message: string, status = 400, code?: string): CfResponse {
  const payload = code ? { error: message, code } : { error: message };
  return jsonResponse(payload, status);
}

export async function parseJsonBody<T extends Record<string, unknown>>(request: {
  text(): Promise<string>;
}): Promise<T> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    throw new InvalidJsonError("요청 본문을 읽을 수 없습니다.");
  }

  if (!rawText || rawText.trim().length === 0) {
    throw new InvalidJsonError("요청 본문이 비어 있습니다.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new InvalidJsonError("올바른 JSON 형식이 아닙니다.");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InvalidJsonError("JSON 객체 형식이어야 합니다.");
  }

  return parsed as T;
}

export function normalizeAgeInput(
  val: unknown,
  refYear?: number
): { age: number | null; birth_year: number | null } {
  return splitAgeBirth(val, refYear);
}

export { mapGender };

export async function resolvePrevPairs(
  db: D1Database,
  eligibleMembers: ReadonlyArray<{ name: string; prev_group?: string | null }>,
  excludeGroupingId?: string
): Promise<Set<string>> {
  const hasStoredGrouping = excludeGroupingId
    ? await db
        .prepare("SELECT id FROM groupings WHERE id != ? LIMIT 1")
        .bind(excludeGroupingId)
        .first<{ id: string }>()
    : await db
        .prepare("SELECT id FROM groupings LIMIT 1")
        .bind()
        .first<{ id: string }>();

  if (hasStoredGrouping) {
    const dbPairs = await buildPrevPairsFromDb(db, { excludeGroupingId });
    return normalizePrevPairs(dbPairs);
  }

  return buildPrevPairs(eligibleMembers);
}

export function makeHydrateStats(
  db: D1Database,
  prevPairsOverride?: ReadonlySet<string>,
  criteriaOverride?: AttendanceCriteria
): HydrateStatsFn {
  return async ({ grouping, params, assignments }): Promise<GroupStats[]> => {
    const assignedMembers: GroupingMember[] = [];
    const assign0Based: number[] = [];

    for (const a of assignments) {
      if (!a.member) continue;
      if (a.group_no < 1 || a.group_no > grouping.num_groups) continue;
      assignedMembers.push(a.member);
      assign0Based.push(a.group_no - 1);
    }

    const criteria: AttendanceCriteria =
      criteriaOverride ?? params?.criteria ?? grouping.criteria ?? "overall";

    const prevPairs =
      prevPairsOverride !== undefined
        ? prevPairsOverride
        : await resolvePrevPairs(db, assignedMembers, grouping.id);

    return computeGroupStats(
      assignedMembers,
      assign0Based,
      grouping.num_groups,
      prevPairs,
      criteria,
      grouping.group_names
    );
  };
}

export function handleApiError(err: unknown): CfResponse {
  if (err instanceof InvalidJsonError) {
    return errorResponse(err.message, 400, err.code);
  }
  if (err instanceof ParsingError) {
    return errorResponse(err.message, 400, err.name);
  }
  if (err instanceof DbValidationError) {
    return errorResponse(err.message, 400, err.code);
  }
  if (err instanceof DbNotFoundError) {
    return errorResponse(err.message, 404, err.code);
  }
  if (err instanceof DbConflictError) {
    return errorResponse(err.message, 409, err.code);
  }
  throw err;
}
