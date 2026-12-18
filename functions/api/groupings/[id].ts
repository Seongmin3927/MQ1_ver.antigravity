import type { PagesFunction } from "@cloudflare/workers-types";
import type {
  AttendanceCriteria,
  Env,
  GroupingMember,
  GroupingParams,
  ManualAssignmentInput,
} from "../../../src/core/types.ts";
import { DEFAULT_WEIGHTS, scoreAssignment } from "../../../src/core/grouping.ts";
import {
  DbValidationError,
  deleteGrouping,
  getGrouping,
  listMembers,
  updateGroupingManual,
} from "../../../src/core/db.ts";
import {
  errorResponse,
  handleApiError,
  jsonResponse,
  makeHydrateStats,
  parseJsonBody,
  resolvePrevPairs,
} from "../_utils.ts";

function extractId(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const id = extractId(context.params.id);
    if (!id) {
      return errorResponse("유효하지 않은 조편성 ID입니다.", 400, "VALIDATION_ERROR");
    }

    const hydrateStats = makeHydrateStats(context.env.DB);
    const grouping = await getGrouping(context.env.DB, id, hydrateStats);
    if (!grouping) {
      return errorResponse(`조편성을 찾을 수 없습니다: ${id}`, 404, "NOT_FOUND");
    }

    return jsonResponse({ grouping }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};

export const onRequestPut: PagesFunction<Env> = async (context) => {
  try {
    const id = extractId(context.params.id);
    if (!id) {
      return errorResponse("유효하지 않은 조편성 ID입니다.", 400, "VALIDATION_ERROR");
    }

    const existing = await getGrouping(context.env.DB, id);
    if (!existing) {
      return errorResponse(`조편성을 찾을 수 없습니다: ${id}`, 404, "NOT_FOUND");
    }

    const body = await parseJsonBody<Record<string, unknown>>(context.request);

    if (!Array.isArray(body.group_names) || body.group_names.length !== existing.num_groups) {
      throw new DbValidationError(`조 이름은 ${existing.num_groups}개여야 합니다.`);
    }
    const groupNames: string[] = [];
    for (const rawName of body.group_names) {
      if (typeof rawName !== "string" || rawName.trim().length === 0) {
        throw new DbValidationError("조 이름은 비어 있을 수 없습니다.");
      }
      groupNames.push(rawName.trim());
    }

    if (!Array.isArray(body.assignments)) {
      throw new DbValidationError("배정 목록(assignments)이 필요합니다.");
    }

    const allMembers = await listMembers(context.env.DB, { includeInactive: true });
    const memberById = new Map(allMembers.map((m) => [m.id, m]));
    const seenIds = new Set<string>();
    const assignments: ManualAssignmentInput[] = [];
    const assignedMembers: GroupingMember[] = [];
    const assign0Based: number[] = [];

    for (const rawItem of body.assignments) {
      if (typeof rawItem !== "object" || rawItem === null) {
        throw new DbValidationError("assignments 항목 형식이 올바르지 않습니다.");
      }
      const item = rawItem as Record<string, unknown>;
      if (typeof item.member_id !== "string" || item.member_id.trim().length === 0) {
        throw new DbValidationError("유효하지 않은 member_id 입니다.");
      }
      if (seenIds.has(item.member_id)) {
        throw new DbValidationError(`중복된 member_id 입니다: ${item.member_id}`);
      }
      seenIds.add(item.member_id);

      const member = memberById.get(item.member_id);
      if (!member) {
        throw new DbValidationError(`존재하지 않는 member_id 입니다: ${item.member_id}`);
      }

      if (
        typeof item.group_no !== "number" ||
        !Number.isInteger(item.group_no) ||
        item.group_no < 0 ||
        item.group_no > existing.num_groups
      ) {
        throw new DbValidationError(
          `group_no는 0 이상 ${existing.num_groups} 이하의 정수여야 합니다.`
        );
      }

      assignments.push({ member_id: item.member_id, group_no: item.group_no });
      if (item.group_no >= 1) {
        assignedMembers.push(member);
        assign0Based.push(item.group_no - 1);
      }
    }

    const criteria: AttendanceCriteria = existing.params?.criteria ?? existing.criteria ?? "overall";
    const weights = existing.params?.weights ?? { ...DEFAULT_WEIGHTS };
    const prevPairs = await resolvePrevPairs(context.env.DB, assignedMembers, id);

    const scored =
      assignedMembers.length > 0
        ? scoreAssignment(assignedMembers, assign0Based, existing.num_groups, {
            weights,
            criteria,
            prevPairs,
            groupNames,
          })
        : {
            cost: 0,
            cost_breakdown: { size: 0, gender: 0, att: 0, age: 0, prev: 0 },
            prev_pairs_together: 0,
            prev_pairs_total: 0,
          };

    const nextParams: GroupingParams = {
      weights,
      seed: existing.params?.seed ?? 0,
      cost_breakdown: scored.cost_breakdown,
      criteria,
      prev_pairs_total: scored.prev_pairs_total,
      prev_pairs_together: scored.prev_pairs_together,
    };

    const nextTitle =
      body.title === undefined
        ? existing.title
        : body.title === null
          ? null
          : typeof body.title === "string"
            ? body.title.trim() || null
            : existing.title;

    const hydrateStats = makeHydrateStats(context.env.DB, prevPairs, criteria);
    const grouping = await updateGroupingManual(
      context.env.DB,
      id,
      {
        title: nextTitle,
        group_names: groupNames,
        params: nextParams,
        score: scored.cost,
        assignments,
      },
      hydrateStats
    );

    return jsonResponse({ grouping }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const id = extractId(context.params.id);
    if (!id) {
      return errorResponse("유효하지 않은 조편성 ID입니다.", 400, "VALIDATION_ERROR");
    }

    await deleteGrouping(context.env.DB, id);
    return jsonResponse({ ok: true }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};
