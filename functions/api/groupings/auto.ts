import type { PagesFunction } from "@cloudflare/workers-types";
import type {
  AttendanceCriteria,
  Env,
  GroupingAssignment,
  GroupingParams,
  GroupingWeights,
  LockedGroupInput,
  MemberRecord,
} from "../../../src/core/types.ts";
import { assignGroups } from "../../../src/core/grouping.ts";
import {
  buildNextDefaultGroupingTitle,
  listMembers,
  saveGrouping,
} from "../../../src/core/db.ts";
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
  const keys: Array<keyof GroupingWeights> = ["size", "gender", "att", "tier", "age", "prev"];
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
        "편성 대상 인원이 없습니다. 인원 추가·제외를 확인해 주세요.",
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

    let lockedGroups: LockedGroupInput[] | undefined;
    let lockedGroupNos: number[] = [];
    if (body.locked_groups !== undefined && body.locked_groups !== null) {
      if (!Array.isArray(body.locked_groups)) {
        return errorResponse("locked_groups는 배열이어야 합니다.", 400, "INVALID_LOCKED_GROUPS");
      }

      const eligibleIdSet = new Set(eligible.map((m) => m.id));
      const seenGroupNos = new Set<number>();
      const seenMemberIds = new Set<string>();
      const parsedLocked: LockedGroupInput[] = [];

      for (const rawItem of body.locked_groups) {
        if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
          return errorResponse(
            "locked_groups 항목 형식이 올바르지 않습니다.",
            400,
            "INVALID_LOCKED_GROUPS"
          );
        }
        const item = rawItem as Record<string, unknown>;
        const groupNo = item.group_no;
        if (typeof groupNo !== "number" || !Number.isInteger(groupNo) || groupNo < 1 || groupNo > k) {
          return errorResponse(
            `잠긴 조 번호(group_no)는 1 이상 ${k} 이하의 정수여야 합니다.`,
            400,
            "INVALID_LOCKED_GROUPS"
          );
        }
        if (seenGroupNos.has(groupNo)) {
          return errorResponse(
            `중복된 잠긴 조 번호입니다: ${groupNo}`,
            400,
            "INVALID_LOCKED_GROUPS"
          );
        }
        seenGroupNos.add(groupNo);

        if (!Array.isArray(item.member_ids)) {
          return errorResponse(
            "locked_groups 항목의 member_ids는 배열이어야 합니다.",
            400,
            "INVALID_LOCKED_GROUPS"
          );
        }

        const memberIds: string[] = [];
        for (const rawMid of item.member_ids) {
          if (typeof rawMid !== "string" || rawMid.trim().length === 0) {
            return errorResponse(
              "locked_groups의 member_ids에는 유효한 문자열 ID가 필요합니다.",
              400,
              "INVALID_LOCKED_GROUPS"
            );
          }
          if (!eligibleIdSet.has(rawMid)) {
            return errorResponse(
              `잠긴 조에 편성 대상이 아닌 인원이 포함되어 있습니다: ${rawMid}`,
              400,
              "INVALID_LOCKED_GROUPS"
            );
          }
          if (seenMemberIds.has(rawMid)) {
            return errorResponse(
              `동일한 인원이 여러 잠긴 조에 중복 포함되었습니다: ${rawMid}`,
              400,
              "INVALID_LOCKED_GROUPS"
            );
          }
          seenMemberIds.add(rawMid);
          memberIds.push(rawMid);
        }

        parsedLocked.push({ group_no: groupNo, member_ids: memberIds });
      }

      if (parsedLocked.length > 0) {
        lockedGroupNos = Array.from(seenGroupNos).sort((a, b) => a - b);
        if (lockedGroupNos.length >= k) {
          return errorResponse(
            "모든 조가 잠겨 있어 자동 조 편성을 실행할 수 없습니다. 최소 1개 조의 잠금을 해제해 주세요.",
            400,
            "ALL_GROUPS_LOCKED"
          );
        }
        const unlockedMembers = eligible.length - seenMemberIds.size;
        const unlockedGroups = k - lockedGroupNos.length;
        if (unlockedMembers === 0) {
          return errorResponse(
            "잠긴 조 외에 재편성할 인원이 없습니다.",
            400,
            "NO_UNLOCKED_MEMBERS"
          );
        }
        if (unlockedGroups > unlockedMembers) {
          return errorResponse(
            "잠기지 않은 인원수보다 잠기지 않은 조 개수가 많을 수 없습니다.",
            400,
            "TOO_MANY_GROUPS"
          );
        }
        lockedGroups = parsedLocked;
      }
    }

    const groupNames =
      Array.isArray(body.group_names) &&
      body.group_names.length === k &&
      body.group_names.every((n) => typeof n === "string" && n.trim().length > 0)
        ? body.group_names.map((n) => String(n).trim())
        : Array.from({ length: k }, (_, idx) => `${idx + 1}조`);

    const prevPairs = await resolvePrevPairs(context.env.DB, eligible);
    const result = assignGroups(eligible, k, {
      prevPairs,
      criteria,
      weights,
      seed,
      groupNames,
      lockedGroups,
    });

    const assignments: GroupingAssignment[] = [
      ...result.assignments,
      ...excluded.map((m) => ({ member_id: m.id, group_no: 0 })),
    ];

    const title =
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : await buildNextDefaultGroupingTitle(context.env.DB, k);

    let preservedLeaders: Record<string, string> | undefined;
    if (lockedGroups && lockedGroups.length > 0 && body.leaders !== undefined && body.leaders !== null) {
      if (typeof body.leaders !== "object" || Array.isArray(body.leaders)) {
        return errorResponse("leaders는 객체여야 합니다.", 400, "INVALID_LEADERS");
      }
      const lockedMembersByGroup = new Map<number, Set<string>>(
        lockedGroups.map((lg) => [lg.group_no, new Set(lg.member_ids)])
      );
      const nextLeaders: Record<string, string> = {};
      for (const [rawKey, rawMemberId] of Object.entries(
        body.leaders as Record<string, unknown>
      )) {
        const trimmedKey = rawKey.trim();
        const groupNo = Number(trimmedKey);
        if (!Number.isInteger(groupNo) || String(groupNo) !== trimmedKey) continue;
        const memberSet = lockedMembersByGroup.get(groupNo);
        if (memberSet && typeof rawMemberId === "string" && memberSet.has(rawMemberId)) {
          nextLeaders[String(groupNo)] = rawMemberId;
        }
      }
      if (Object.keys(nextLeaders).length > 0) {
        preservedLeaders = nextLeaders;
      }
    }

    const paramsPayload: GroupingParams = {
      weights: result.weights,
      seed: result.seed,
      cost_breakdown: result.cost_breakdown,
      criteria,
      prev_pairs_total: result.prev_pairs_total,
      prev_pairs_together: result.prev_pairs_together,
      ...(lockedGroupNos.length > 0 ? { locked_groups: lockedGroupNos } : {}),
      ...(preservedLeaders ? { leaders: preservedLeaders } : {}),
    };

    const hydrateStats = makeHydrateStats(context.env.DB, prevPairs, criteria);
    const grouping = await saveGrouping(
      context.env.DB,
      {
        title,
        num_groups: k,
        group_names: groupNames,
        params: paramsPayload,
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
