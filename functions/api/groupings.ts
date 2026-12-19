import type { PagesFunction } from "@cloudflare/workers-types";
import type {
  AttendanceCriteria,
  Env,
  GroupingMember,
  GroupingParams,
  ManualAssignmentInput,
} from "../../src/core/types.ts";
import { DEFAULT_WEIGHTS, scoreAssignment } from "../../src/core/grouping.ts";
import {
  DbValidationError,
  buildNextDefaultGroupingTitle,
  getGrouping,
  listGroupings,
  listMembers,
  saveGrouping,
} from "../../src/core/db.ts";
import {
  handleApiError,
  jsonResponse,
  makeHydrateStats,
  parseJsonBody,
  resolvePrevPairs,
} from "./_utils.ts";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const groupings = await listGroupings(context.env.DB);
    return jsonResponse({ groupings }, 200);
  } catch (err) {
    return handleApiError(err);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const body = await parseJsonBody<Record<string, unknown>>(context.request);

    const numGroups = body.num_groups;
    if (typeof numGroups !== "number" || !Number.isInteger(numGroups) || numGroups < 1) {
      throw new DbValidationError("조 개수는 1 이상의 정수여야 합니다.");
    }

    if (!Array.isArray(body.group_names) || body.group_names.length !== numGroups) {
      throw new DbValidationError(`조 이름은 ${numGroups}개여야 합니다.`);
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
        item.group_no > numGroups
      ) {
        throw new DbValidationError(`group_no는 0 이상 ${numGroups} 이하의 정수여야 합니다.`);
      }

      assignments.push({ member_id: item.member_id, group_no: item.group_no });
      if (item.group_no >= 1) {
        assignedMembers.push(member);
        assign0Based.push(item.group_no - 1);
      }
    }

    const sourceId =
      typeof body.source_grouping_id === "string" && body.source_grouping_id.trim().length > 0
        ? body.source_grouping_id.trim()
        : null;
    const sourceGrouping = sourceId ? await getGrouping(context.env.DB, sourceId) : null;

    let criteria: AttendanceCriteria =
      sourceGrouping?.params?.criteria ?? sourceGrouping?.criteria ?? "overall";
    if (body.criteria !== undefined) {
      if (body.criteria !== "overall" && body.criteria !== "sunday") {
        throw new DbValidationError("출석 기준은 'overall' 또는 'sunday'여야 합니다.");
      }
      criteria = body.criteria;
    }

    const weights = sourceGrouping?.params?.weights ?? { ...DEFAULT_WEIGHTS };
    const prevPairs = await resolvePrevPairs(context.env.DB, assignedMembers);

    const scored =
      assignedMembers.length > 0
        ? scoreAssignment(assignedMembers, assign0Based, numGroups, {
            weights,
            criteria,
            prevPairs,
            groupNames,
          })
        : {
            cost: 0,
            cost_breakdown: { size: 0, gender: 0, att: 0, tier: 0, age: 0, prev: 0 },
            prev_pairs_together: 0,
            prev_pairs_total: 0,
          };

    let lockedGroups: number[] | undefined;
    if (body.locked_groups !== undefined && body.locked_groups !== null) {
      if (!Array.isArray(body.locked_groups)) {
        throw new DbValidationError("locked_groups는 배열이어야 합니다.");
      }
      const lockedSet = new Set<number>();
      for (const rawNo of body.locked_groups) {
        if (
          typeof rawNo !== "number" ||
          !Number.isInteger(rawNo) ||
          rawNo < 1 ||
          rawNo > numGroups
        ) {
          throw new DbValidationError(
            `locked_groups의 조 번호는 1 이상 ${numGroups} 이하의 정수여야 합니다.`
          );
        }
        lockedSet.add(rawNo);
      }
      if (lockedSet.size > 0) {
        lockedGroups = Array.from(lockedSet).sort((a, b) => a - b);
      }
    }

    const assignedGroupByMember = new Map<string, number>();
    for (const a of assignments) {
      if (a.group_no >= 1) {
        assignedGroupByMember.set(a.member_id, a.group_no);
      }
    }

    let leaders: Record<string, string> | undefined;
    if (body.leaders !== undefined && body.leaders !== null) {
      if (typeof body.leaders !== "object" || Array.isArray(body.leaders)) {
        throw new DbValidationError("leaders는 객체여야 합니다.");
      }
      const validated: Record<string, string> = {};
      for (const [rawKey, rawMemberId] of Object.entries(
        body.leaders as Record<string, unknown>
      )) {
        const trimmedKey = rawKey.trim();
        const groupNo = Number(trimmedKey);
        if (
          !Number.isInteger(groupNo) ||
          String(groupNo) !== trimmedKey ||
          groupNo < 1 ||
          groupNo > numGroups
        ) {
          throw new DbValidationError(
            `leaders의 조 번호는 1 이상 ${numGroups} 이하의 정수여야 합니다.`
          );
        }
        if (rawMemberId === null || rawMemberId === "") {
          continue;
        }
        if (typeof rawMemberId !== "string" || rawMemberId.trim().length === 0) {
          throw new DbValidationError(`${groupNo}조 조장 member_id가 올바르지 않습니다.`);
        }
        if (assignedGroupByMember.get(rawMemberId) !== groupNo) {
          throw new DbValidationError(
            `조장으로 지정한 인원(${rawMemberId})이 ${groupNo}조에 속해 있지 않습니다.`
          );
        }
        validated[String(groupNo)] = rawMemberId;
      }
      if (Object.keys(validated).length > 0) {
        leaders = validated;
      }
    }

    const nextParams: GroupingParams = {
      weights,
      seed: sourceGrouping?.params?.seed ?? 0,
      cost_breakdown: scored.cost_breakdown,
      criteria,
      prev_pairs_total: scored.prev_pairs_total,
      prev_pairs_together: scored.prev_pairs_together,
      ...(lockedGroups && lockedGroups.length > 0 ? { locked_groups: lockedGroups } : {}),
      ...(leaders && Object.keys(leaders).length > 0 ? { leaders } : {}),
    };

    const title =
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : await buildNextDefaultGroupingTitle(context.env.DB, numGroups);

    const hydrateStats = makeHydrateStats(context.env.DB, prevPairs, criteria);
    const grouping = await saveGrouping(
      context.env.DB,
      {
        title,
        num_groups: numGroups,
        group_names: groupNames,
        params: nextParams,
        score: scored.cost,
        assignments,
      },
      hydrateStats
    );

    return jsonResponse({ grouping }, 201);
  } catch (err) {
    return handleApiError(err);
  }
};
