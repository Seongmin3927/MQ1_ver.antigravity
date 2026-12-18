import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMockD1 } from "./helpers/mock-d1.ts";
import {
  DbConflictError,
  DbNotFoundError,
  DbValidationError,
  batchUpdateDemographics,
  buildPrevPairsFromDb,
  createCustomMember,
  deleteGrouping,
  deleteMember,
  getGrouping,
  getLatestGrouping,
  getMemberById,
  listGroupings,
  listMembers,
  resetAllData,
  saveGrouping,
  updateGroupingManual,
  updateMember,
  upsertMembers,
} from "../src/core/db.ts";
import type { GroupingParams, ParsedMemberRecord } from "../src/core/types.ts";

function makeSampleParams(criteria: "overall" | "sunday" = "overall"): GroupingParams {
  return {
    weights: { size: 100, gender: 28, att: 0.25, tier: 18, age: 4.5, prev: 1.4 },
    seed: 42,
    cost_breakdown: { size: 0, gender: 0.2, att: 0.3, tier: 0.1, age: 0.1, prev: 0 },
    criteria,
    prev_pairs_total: 0,
    prev_pairs_together: 0,
  };
}

describe("M4 D1 repository (src/core/db.ts)", () => {
  it("upsertMembers inserts initially and updates idempotently without duplicates", async () => {
    const mock = createMockD1();
    try {
      const initial: ParsedMemberRecord[] = [
        {
          name: "테스트가나다",
          gender: "M",
          birth_year: 1996,
          age: 30,
          grade: "상",
          attendance_rate: 0.85,
          sunday_rate: 0.9,
          prev_group: "2조",
        },
        {
          name: "테스트라마바",
          gender: "F",
          birth_year: null,
          age: 28,
          grade: "중",
          attendance_rate: 0.55,
          sunday_rate: 0.6,
          prev_group: "1조",
        },
        {
          name: "테스트사아자",
          gender: null,
          birth_year: null,
          age: null,
          grade: "하",
          attendance_rate: 0.1,
          sunday_rate: 0.0,
          prev_group: null,
        },
      ];

      const inserted = await upsertMembers(mock.d1, initial);
      assert.equal(inserted.length, 3);
      // Sorted by COALESCE(prev_group, 'zzzz'), name -> 1조, 2조, null('zzzz')
      assert.deepEqual(
        inserted.map((m) => m.name),
        ["테스트라마바", "테스트가나다", "테스트사아자"]
      );

      const originalIds = new Map(inserted.map((m) => [m.name, m.id]));

      // Re-upload with changed attendance, prev_group, gender and extra whitespace in name
      const reupload: ParsedMemberRecord[] = [
        {
          name: "  테스트가나다 ",
          gender: "M",
          birth_year: 1996,
          age: 31,
          grade: "상",
          attendance_rate: 0.92,
          sunday_rate: 0.95,
          prev_group: "3조",
        },
        {
          name: "테스트라마바",
          gender: "F",
          birth_year: 1998,
          age: 28,
          grade: "상",
          attendance_rate: 0.75,
          sunday_rate: 0.8,
          prev_group: "1조",
        },
        {
          name: "테스트차카타",
          gender: "M",
          birth_year: 1999,
          age: 27,
          grade: "중",
          attendance_rate: 0.5,
          sunday_rate: 0.5,
          prev_group: "1조",
        },
      ];

      const updated = await upsertMembers(mock.d1, reupload);
      assert.equal(updated.length, 4);

      const kim = updated.find((m) => m.name === "테스트가나다");
      assert.ok(kim);
      assert.equal(kim.id, originalIds.get("테스트가나다"));
      assert.equal(kim.age, 31);
      assert.equal(kim.attendance_rate, 0.92);
      assert.equal(kim.prev_group, "3조");
      assert.equal(kim.is_custom, false);
      assert.equal(kim.active, true);
    } finally {
      mock.close();
    }
  });

  it("handles custom member CRUD, conflict, validation, not found, and batch demographics", async () => {
    const mock = createMockD1();
    try {
      await assert.rejects(
        () => createCustomMember(mock.d1, { name: "   " }),
        (err: unknown) => err instanceof DbValidationError
      );

      const created = await createCustomMember(mock.d1, {
        name: "신규멤버일",
        gender: "F",
        age: 27,
        birth_year: 1999,
      });
      assert.equal(created.is_custom, true);
      assert.equal(created.active, true);
      assert.equal(created.prev_group, "신규");

      const created2 = await createCustomMember(mock.d1, {
        name: "신규멤버이",
        gender: "M",
        prev_group: "2조",
      });
      assert.equal(created2.prev_group, "2조");

      await assert.rejects(
        () => createCustomMember(mock.d1, { name: "신규멤버일" }),
        (err: unknown) => err instanceof DbConflictError
      );

      // Rename conflict
      await assert.rejects(
        () => updateMember(mock.d1, created2.id, { name: "신규멤버일" }),
        (err: unknown) => err instanceof DbConflictError
      );

      // Update member fields, can_lead & active status
      assert.equal(created.can_lead, false);
      const patched = await updateMember(mock.d1, created.id, {
        name: "신규멤버일수정",
        age: 28,
        active: false,
        can_lead: true,
      });
      assert.equal(patched.name, "신규멤버일수정");
      assert.equal(patched.age, 28);
      assert.equal(patched.active, false);
      assert.equal(patched.can_lead, true);

      const activeOnly = await listMembers(mock.d1);
      assert.equal(activeOnly.length, 1);
      const allMembers = await listMembers(mock.d1, { includeInactive: true });
      assert.equal(allMembers.length, 2);

      // Batch demographics (with can_lead) & activeUpdates
      const batchRes = await batchUpdateDemographics(mock.d1, {
        items: [
          { name: "신규멤버이", gender: "M", age: 29, birth_year: 1997, can_lead: true },
          { name: "없는사람", gender: "F", age: 25 },
        ],
        activeUpdates: [{ id: created.id, active: true }],
      });
      assert.equal(batchRes.updated, 2);
      const reloaded1 = await getMemberById(mock.d1, created.id);
      const reloaded2 = await getMemberById(mock.d1, created2.id);
      assert.equal(reloaded1?.active, true);
      assert.equal(reloaded1?.can_lead, true);
      assert.equal(reloaded2?.age, 29);
      assert.equal(reloaded2?.birth_year, 1997);
      assert.equal(reloaded2?.can_lead, true);

      // Delete and 404 checks
      await deleteMember(mock.d1, created.id);
      assert.equal(await getMemberById(mock.d1, created.id), null);

      await assert.rejects(
        () => deleteMember(mock.d1, "non-existent-id"),
        (err: unknown) => err instanceof DbNotFoundError
      );
      await assert.rejects(
        () => updateMember(mock.d1, "non-existent-id", { age: 20 }),
        (err: unknown) => err instanceof DbNotFoundError
      );
    } finally {
      mock.close();
    }
  });

  it("saveGrouping -> getGrouping -> getLatestGrouping -> listGroupings roundtrip", async () => {
    const mock = createMockD1();
    try {
      const members = await upsertMembers(mock.d1, [
        {
          name: "멤버A",
          gender: "M",
          birth_year: 1995,
          age: 31,
          grade: "상",
          attendance_rate: 0.8,
          sunday_rate: 0.9,
          prev_group: "1조",
        },
        {
          name: "멤버B",
          gender: "F",
          birth_year: 1997,
          age: 29,
          grade: "중",
          attendance_rate: 0.6,
          sunday_rate: 0.7,
          prev_group: "2조",
        },
        {
          name: "멤버C",
          gender: "M",
          birth_year: 1998,
          age: 28,
          grade: "하",
          attendance_rate: 0.2,
          sunday_rate: 0.1,
          prev_group: "1조",
        },
        {
          name: "멤버D",
          gender: "F",
          birth_year: 1999,
          age: 27,
          grade: "중",
          attendance_rate: 0.5,
          sunday_rate: 0.5,
          prev_group: "3조",
        },
      ]);

      const byName = new Map(members.map((m) => [m.name, m]));

      const first = await saveGrouping(mock.d1, {
        title: "1차 편성",
        num_groups: 2,
        group_names: ["새 1조", "새 2조"],
        params: makeSampleParams("overall"),
        score: 0.7,
        assignments: [
          { member_id: byName.get("멤버A")!.id, group_no: 1 },
          { member_id: byName.get("멤버B")!.id, group_no: 2 },
          { member_id: byName.get("멤버C")!.id, group_no: 1 },
          { member_id: byName.get("멤버D")!.id, group_no: 0 },
        ],
      });

      assert.equal(first.title, "1차 편성");
      assert.equal(first.num_groups, 2);
      assert.deepEqual(first.group_names, ["새 1조", "새 2조"]);
      assert.equal(first.assignments.length, 3);
      assert.equal(first.excluded_members?.length, 1);
      assert.equal(first.excluded_members?.[0]?.name, "멤버D");
      assert.equal(first.stats.length, 2);
      assert.equal(first.stats[0].size, 2);
      assert.equal(first.stats[0].male_count, 2);
      assert.equal(first.stats[0].avg_attendance, 0.5);
      assert.equal(first.stats[1].size, 1);
      assert.equal(first.stats[1].female_count, 1);

      const second = await saveGrouping(mock.d1, {
        title: "2차 편성",
        num_groups: 2,
        group_names: ["사랑조", "믿음조"],
        params: makeSampleParams("sunday"),
        score: 0.45,
        assignments: [
          { member_id: byName.get("멤버A")!.id, group_no: 1 },
          { member_id: byName.get("멤버B")!.id, group_no: 1 },
          { member_id: byName.get("멤버C")!.id, group_no: 2 },
          { member_id: byName.get("멤버D")!.id, group_no: 2 },
        ],
      });

      const fetched = await getGrouping(mock.d1, first.id);
      assert.ok(fetched);
      assert.equal(fetched.id, first.id);
      assert.equal(fetched.assignments.length, 3);

      const hydrated = await getGrouping(mock.d1, first.id, ({ grouping, assignments }) =>
        Array.from({ length: grouping.num_groups }, (_, idx) => ({
          group_no: idx + 1,
          group_name: grouping.group_names[idx],
          size: assignments.filter((a) => a.group_no === idx + 1).length,
          male_count: 0,
          female_count: 0,
          unknown_gender_count: 0,
          avg_attendance: null,
          avg_age: null,
          prev_pairs_together: 99,
        }))
      );
      assert.equal(hydrated?.stats[0]?.prev_pairs_together, 99);

      const latest = await getLatestGrouping(mock.d1);
      assert.ok(latest);
      assert.equal(latest.id, second.id);
      assert.equal(latest.criteria, "sunday");

      const list = await listGroupings(mock.d1);
      assert.equal(list.length, 2);
      assert.equal(list[0].id, second.id);
      assert.equal(list[1].id, first.id);
    } finally {
      mock.close();
    }
  });

  it("updateGroupingManual updates group_names, moves members, handles group_no=0, and validates inputs", async () => {
    const mock = createMockD1();
    try {
      const members = await upsertMembers(mock.d1, [
        {
          name: "조원이",
          gender: "M",
          birth_year: 1995,
          age: 31,
          grade: "상",
          attendance_rate: 0.9,
          sunday_rate: 0.9,
          prev_group: "1조",
        },
        {
          name: "조원삼",
          gender: "F",
          birth_year: 1996,
          age: 30,
          grade: "중",
          attendance_rate: 0.6,
          sunday_rate: 0.6,
          prev_group: "2조",
        },
        {
          name: "조원사",
          gender: "M",
          birth_year: 1997,
          age: 29,
          grade: "하",
          attendance_rate: 0.2,
          sunday_rate: 0.2,
          prev_group: "3조",
        },
      ]);
      const [m1, m2, m3] = members;

      const saved = await saveGrouping(mock.d1, {
        title: "초기 편성",
        num_groups: 2,
        group_names: ["새 1조", "새 2조"],
        params: makeSampleParams(),
        score: 0.8,
        assignments: [
          { member_id: m1.id, group_no: 1 },
          { member_id: m2.id, group_no: 1 },
          { member_id: m3.id, group_no: 2 },
        ],
      });

      // Validation errors
      await assert.rejects(
        () =>
          updateGroupingManual(mock.d1, "missing-grouping-id", {
            group_names: ["A", "B"],
            params: makeSampleParams(),
            score: 0.5,
            assignments: [],
          }),
        (err: unknown) => err instanceof DbNotFoundError
      );

      await assert.rejects(
        () =>
          updateGroupingManual(mock.d1, saved.id, {
            group_names: ["한개만"],
            params: makeSampleParams(),
            score: 0.5,
            assignments: [],
          }),
        (err: unknown) => err instanceof DbValidationError
      );

      await assert.rejects(
        () =>
          updateGroupingManual(mock.d1, saved.id, {
            group_names: ["가조", "나조"],
            params: makeSampleParams(),
            score: 0.5,
            assignments: [{ member_id: m1.id, group_no: 3 }],
          }),
        (err: unknown) => err instanceof DbValidationError
      );

      await assert.rejects(
        () =>
          updateGroupingManual(mock.d1, saved.id, {
            group_names: ["가조", "나조"],
            params: makeSampleParams(),
            score: 0.5,
            assignments: [{ member_id: "unknown-member-id", group_no: 1 }],
          }),
        (err: unknown) => err instanceof DbValidationError
      );

      // Valid manual adjustment: rename groups, move m2 to group 2, exclude m3 (group_no=0)
      const updated = await updateGroupingManual(mock.d1, saved.id, {
        title: "수동 조정 완료",
        group_names: ["소망조", "기쁨조"],
        params: makeSampleParams(),
        score: 0.32,
        assignments: [
          { member_id: m1.id, group_no: 1 },
          { member_id: m2.id, group_no: 2 },
          { member_id: m3.id, group_no: 0 },
        ],
      });

      assert.equal(updated.title, "수동 조정 완료");
      assert.deepEqual(updated.group_names, ["소망조", "기쁨조"]);
      assert.equal(updated.score, 0.32);
      assert.equal(updated.assignments.length, 2);
      assert.equal(updated.assignments.find((a) => a.member_id === m1.id)?.group_no, 1);
      assert.equal(updated.assignments.find((a) => a.member_id === m2.id)?.group_no, 2);
      assert.equal(updated.excluded_members?.length, 1);
      assert.equal(updated.excluded_members?.[0]?.id, m3.id);
      assert.equal(updated.stats[0].group_name, "소망조");
      assert.equal(updated.stats[1].group_name, "기쁨조");
    } finally {
      mock.close();
    }
  });

  it("buildPrevPairsFromDb excludes group_no=0 and honors excludeGroupingId; deleteGrouping cascades", async () => {
    const mock = createMockD1();
    try {
      assert.deepEqual(await buildPrevPairsFromDb(mock.d1), []);

      const members = await upsertMembers(mock.d1, [
        {
          name: "가영",
          gender: "F",
          birth_year: null,
          age: 28,
          grade: "상",
          attendance_rate: 0.8,
          sunday_rate: 0.8,
          prev_group: "1조",
        },
        {
          name: "나훈",
          gender: "M",
          birth_year: null,
          age: 29,
          grade: "상",
          attendance_rate: 0.8,
          sunday_rate: 0.8,
          prev_group: "1조",
        },
        {
          name: "다은",
          gender: "F",
          birth_year: null,
          age: 30,
          grade: "중",
          attendance_rate: 0.5,
          sunday_rate: 0.5,
          prev_group: "2조",
        },
        {
          name: "라온",
          gender: "M",
          birth_year: null,
          age: 27,
          grade: "하",
          attendance_rate: 0.2,
          sunday_rate: 0.2,
          prev_group: "2조",
        },
      ]);
      const byName = new Map(members.map((m) => [m.name, m]));

      // First grouping: group 1 = [가영, 나훈, 다은], excluded (0) = [라온]
      const g1 = await saveGrouping(mock.d1, {
        title: "1차",
        num_groups: 2,
        group_names: ["1조", "2조"],
        params: makeSampleParams(),
        score: 0.5,
        assignments: [
          { member_id: byName.get("가영")!.id, group_no: 1 },
          { member_id: byName.get("나훈")!.id, group_no: 1 },
          { member_id: byName.get("다은")!.id, group_no: 1 },
          { member_id: byName.get("라온")!.id, group_no: 0 },
        ],
      });

      // Second grouping: group 1 = [가영, 다은], excluded (0) = [나훈, 라온]
      const g2 = await saveGrouping(mock.d1, {
        title: "2차",
        num_groups: 2,
        group_names: ["1조", "2조"],
        params: makeSampleParams(),
        score: 0.4,
        assignments: [
          { member_id: byName.get("가영")!.id, group_no: 1 },
          { member_id: byName.get("다은")!.id, group_no: 1 },
          { member_id: byName.get("나훈")!.id, group_no: 0 },
          { member_id: byName.get("라온")!.id, group_no: 0 },
        ],
      });

      // Latest is g2: only [가영, 다은] are in group 1; 나훈 & 라온 (group_no=0) must NOT pair!
      const latestPairs = await buildPrevPairsFromDb(mock.d1);
      assert.deepEqual(latestPairs, [["가영", "다은"]]);

      // Excluding g2 falls back to g1: 3 pairs among [가영, 나훈, 다은], 라온 excluded
      const g1Pairs = await buildPrevPairsFromDb(mock.d1, { excludeGroupingId: g2.id });
      assert.deepEqual(g1Pairs, [
        ["가영", "나훈"],
        ["가영", "다은"],
        ["나훈", "다은"],
      ]);

      // Delete g2 and verify cascade deletes grouping_assignments
      await deleteGrouping(mock.d1, g2.id);
      assert.equal(await getGrouping(mock.d1, g2.id), null);

      const remainingRows = mock.raw
        .prepare("SELECT COUNT(*) AS cnt FROM grouping_assignments WHERE grouping_id = ?")
        .get(g2.id) as { cnt: number };
      assert.equal(remainingRows.cnt, 0);

      // Latest is now g1
      const nowLatest = await getLatestGrouping(mock.d1);
      assert.equal(nowLatest?.id, g1.id);

      await assert.rejects(
        () => deleteGrouping(mock.d1, "non-existent-grouping"),
        (err: unknown) => err instanceof DbNotFoundError
      );

      // resetAllData wipes members, groupings, and assignments cleanly
      const resetRes = await resetAllData(mock.d1);
      assert.equal(resetRes.deletedMembers, 4);
      assert.equal(resetRes.deletedGroupings, 1);
      assert.equal((await listMembers(mock.d1, { includeInactive: true })).length, 0);
      assert.equal((await listGroupings(mock.d1)).length, 0);
    } finally {
      mock.close();
    }
  });
});
