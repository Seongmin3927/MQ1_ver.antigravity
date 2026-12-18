import type { PagesFunction } from "@cloudflare/workers-types";
import type {
  AttendanceCriteria,
  Env,
  GroupingAssignment,
  GroupingWeights,
  MemberRecord,
} from "../../../src/core/types.ts";
import { assignGroups } from "../../../src/core/grouping.ts";
import { listMembers, saveGrouping } from "../../../src/core/db.ts";
import {
  errorResponse,
  handleApiError,
  jsonResponse,
  makeHydrateStats,
  parseJsonBody,
  resolvePrevPairs,
} from "../_utils.ts";

function parseWeights(raw: unknown): Partial<GroupingWeights> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("weights 형식이 올바르지 않습니다.");
  }
  const obj = raw as Record<string, unknown>;
  const keys: Array<keyof GroupingWeights> = ["size", "gender", "att", "age", "prev"];
  const weights: Partial<GroupingWeights> = {};
  for (const key of keys) {
    if (obj[key] !== undefined) {
      if (typeof obj[key] !== "number" || !Number.isFinite(obj[key]) || obj[key] < 0) {
        throw new Error(`가중치 ${key}는 0 이상의 숫자여야 합니다.`);
      }
      weights[key] = obj[key];
    }
  }
  return weights;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const body = await parseJsonBody<Record<string, unknown>>(context.request);

    const k = body.num_groups;
    if (typeof k !== "number" || !Number.isInteger(k) || k < 1) {
      return errorResponse("조 개수는 1 이상의 정수여야 합니다.", 400, "INVALID_NUM_GROUPS");
    }

    let criteria: AttendanceCriteria = "overall";
    if (body.criteria !== undefined) {
      if (body.criteria !== "overall" && body.criteria !== "sunday") {
        return errorResponse(
          "출석 기준은 'overall' 또는 'sunday'여야 합니다.",
          400,
          "INVALID_CRITERIA"
        );
      }
      criteria = body.criteria;
    }

    let seed: number | undefined;
    if (body.seed !== undefined && body.seed !== null) {
      if (typeof body.seed !== "number" || !Number.isFinite(body.seed)) {
        return errorResponse("seed는 유한한 숫자여야 합니다.", 400, "INVALID_SEED");
      }
      seed = body.seed;
    }

    let weights: Partial<GroupingWeights> | undefined;
    try {
      weights = parseWeights(body.weights);
    } catch (err) {
      return errorResponse(
        err instanceof Error ? err.message : "weights 형식이 올바르지 않습니다.",
        400,
        "INVALID_WEIGHTS"
      );
    }

    if (body.excluded_ids !== undefined && !Array.isArray(body.excluded_ids)) {
      return errorResponse("excluded_ids는 배열이어야 합니다.", 400, "VALIDATION_ERROR");
    }

    const allMembers = await listMembers(context.env.DB, { includeInactive: true });
    if (allMembers.length === 0) {
      return errorResponse("먼저 명단을 업로드해 주세요.", 400, "NO_ELIGIBLE_MEMBERS");
    }

    let eligible: MemberRecord[];
    let excluded: MemberRecord[];

    if (Array.isArray(body.excluded_ids)) {
      const excludedSet = new Set(body.excluded_ids.map((v) => String(v)));
      eligible = allMembers.filter((m) => !excludedSet.has(m.id));
      excluded = allMembers.filter((m) => excludedSet.has(m.id));
    } else {
      eligible = allMembers.filter((m) => m.active);
      excluded = allMembers.filter((m) => !m.active);
    }

    if (eligible.length === 0) {
      return errorResponse(
        "편성 대상 인원이 없습니다. 포함·제외 인원을 확인해 주세요.",
        400,
        "NO_ELIGIBLE_MEMBERS"
      );
    }

    if (k > eligible.length) {
      return errorResponse(
        "조 개수가 편성 대상 인원수보다 많을 수 없습니다.",
        400,
        "TOO_MANY_GROUPS"
      );
    }

    const groupNames =
      Array.isArray(body.group_names) &&
      body.group_names.length === k &&
      body.group_names.every((n) => typeof n === "string" && n.trim().length > 0)
        ? body.group_names.map((n) => String(n).trim())
        : Array.from({ length: k }, (_, idx) => `새 ${idx + 1}조`);

    const prevPairs = await resolvePrevPairs(context.env.DB, eligible);
    const result = assignGroups(eligible, k, {
      prevPairs,
      criteria,
      weights,
      seed,
      groupNames,
    });

    const assignments: GroupingAssignment[] = [
      ...result.assignments,
      ...excluded.map((m) => ({ member_id: m.id, group_no: 0 })),
    ];

    const title =
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : `${k}개 조 편성 (${new Date().toISOString().slice(0, 10)})`;

    const hydrateStats = makeHydrateStats(context.env.DB, prevPairs, criteria);
    const grouping = await saveGrouping(
      context.env.DB,
      {
        title,
        num_groups: k,
        group_names: groupNames,
        params: {
          weights: result.weights,
          seed: result.seed,
          cost_breakdown: result.cost_breakdown,
          criteria,
          prev_pairs_total: result.prev_pairs_total,
          prev_pairs_together: result.prev_pairs_together,
        },
        score: result.score,
        assignments,
      },
      hydrateStats
    );

    return jsonResponse({ grouping }, 201);
  } catch (err) {
    return handleApiError(err);
  }
};
