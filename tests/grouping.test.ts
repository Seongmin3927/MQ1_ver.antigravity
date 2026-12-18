import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WEIGHTS,
  assignGroups,
  attendanceTier,
  buildPrevPairs,
  computeGroupStats,
  createRng,
  normalizePrevPairs,
  pairKey,
  scoreAssignment,
} from "../src/core/grouping.ts";
import type { GroupingMember } from "../src/core/types.ts";

function makeSyntheticMembers(count = 44): GroupingMember[] {
  const members: GroupingMember[] = [];
  for (let i = 0; i < count; i++) {
    const id = `m_${String(i + 1).padStart(2, "0")}`;
    const name = `청년_${String(i + 1).padStart(2, "0")}`;
    const gender = i % 2 === 0 ? "M" : "F";
    const age = 25 + ((i * 3) % 14);
    const attendance_rate = Math.round(((i % 10) * 0.1 + 0.05) * 10000) / 10000;
    const sunday_rate = Math.round((((i + 3) % 10) * 0.1 + 0.08) * 10000) / 10000;
    const prev_group = i < 40 ? `${(i % 4) + 1}조` : "신규";
    members.push({
      id,
      name,
      gender,
      age,
      attendance_rate: Math.min(1, attendance_rate),
      sunday_rate: Math.min(1, sunday_rate),
      prev_group,
    });
  }
  return members;
}

describe("M3 grouping engine", () => {
  it("exports expected constants, attendanceTier, pairKey, buildPrevPairs, normalizePrevPairs", () => {
    assert.deepEqual(DEFAULT_WEIGHTS, {
      size: 100.0,
      att: 0.25,
      tier: 18.0,
      gender: 28.0,
      age: 4.5,
      prev: 1.4,
    });

    assert.deepEqual(attendanceTier(0.75), { tier: "상", score: 100 });
    assert.deepEqual(attendanceTier(0.7), { tier: "상", score: 100 });
    assert.deepEqual(attendanceTier(0.3), { tier: "중", score: 70 });
    assert.deepEqual(attendanceTier(0.15), { tier: "하", score: 30 });
    assert.deepEqual(attendanceTier(0), { tier: "0%", score: 0 });
    assert.deepEqual(attendanceTier(null), { tier: "0%", score: 0 });
    assert.deepEqual(attendanceTier(null, true), { tier: "중", score: 70 });
    assert.deepEqual(attendanceTier(0, true), { tier: "0%", score: 0 });

    assert.equal(pairKey("나", "가"), "가\0나");
    assert.equal(pairKey("가", "나"), "가\0나");

    const pairs = buildPrevPairs([
      { name: "A", prev_group: "1조" },
      { name: "B", prev_group: " 1조 " },
      { name: "C", prev_group: "신규" },
      { name: "D", prev_group: "신규" },
      { name: "E", prev_group: "" },
      { name: "F", prev_group: null },
      { name: "G", prev_group: "2조" },
    ]);
    assert.equal(pairs.size, 1);
    assert.equal(pairs.has(pairKey("A", "B")), true);

    const norm = normalizePrevPairs([
      ["B", "A"],
      ["A", "B"],
      ["C", "C"],
    ]);
    assert.equal(norm.size, 1);
    assert.equal(norm.has(pairKey("A", "B")), true);
  });

  it("produces deterministic results for identical seed including seed=0", () => {
    const members = makeSyntheticMembers(44);
    const res1 = assignGroups(members, 6, { seed: 42 });
    const res2 = assignGroups(members, 6, { seed: 42 });

    assert.equal(res1.seed, 42);
    assert.deepEqual(res1.assignments, res2.assignments);
    assert.equal(res1.score, res2.score);
    assert.deepEqual(res1.stats, res2.stats);

    const resZeroA = assignGroups(members, 6, { seed: 0 });
    const resZeroB = assignGroups(members, 6, { seed: 0 });
    assert.equal(resZeroA.seed, 0);
    assert.deepEqual(resZeroA.assignments, resZeroB.assignments);

    const resAutoSeed = assignGroups(members, 4);
    assert.equal(Number.isInteger(resAutoSeed.seed), true);
  });

  it("keeps group sizes balanced (max - min <= 1) and reduces cost compared to random initial assignment", () => {
    const members = makeSyntheticMembers(44);
    const k = 6;
    const result = assignGroups(members, k, { seed: 12345 });

    const sizes = result.stats.map((s) => s.size);
    const maxSize = Math.max(...sizes);
    const minSize = Math.min(...sizes);
    assert.ok(maxSize - minSize <= 1, `Expected balanced sizes, got ${sizes.join(",")}`);
    assert.equal(
      sizes.reduce((a, b) => a + b, 0),
      members.length
    );

    // 무작위 초기 배정(고정 시드)과 비용 비교
    const rng = createRng(999);
    const randomAssign = members.map((_, idx) => {
      const r = Math.floor(rng() * k);
      return (idx + r) % k;
    });
    const randomScore = scoreAssignment(members, randomAssign, k);
    assert.ok(
      result.score < randomScore.cost,
      `Expected optimized cost (${result.score}) < random cost (${randomScore.cost})`
    );
  });

  it("minimizes previous group overlap pairs from Run 1 to Run 2 on 44 synthetic members", () => {
    const members = makeSyntheticMembers(44);
    const k = 4;

    // Run 1: prev_group 기반 이전 쌍을 사용해 1차 편성
    const run1 = assignGroups(members, k, { seed: 101 });
    const run1Groups = new Map<number, string[]>();
    for (let i = 0; i < run1.assignments.length; i++) {
      const { group_no } = run1.assignments[i];
      let list = run1Groups.get(group_no);
      if (!list) {
        list = [];
        run1Groups.set(group_no, list);
      }
      list.push(members[i].name);
    }

    // Run 1의 배정 결과를 prevPairs 집합으로 구성
    const run1Pairs = new Set<string>();
    for (const roster of run1Groups.values()) {
      for (let i = 0; i < roster.length; i++) {
        for (let j = i + 1; j < roster.length; j++) {
          run1Pairs.add(pairKey(roster[i], roster[j]));
        }
      }
    }

    // 동일 배정 유지 시 겹침 쌍 수는 run1Pairs.size 전체와 같음
    const sameAssign0Based = run1.assignments.map((a) => a.group_no - 1);
    const baselineScore = scoreAssignment(members, sameAssign0Based, k, {
      prevPairs: run1Pairs,
    });
    assert.equal(baselineScore.prev_pairs_together, run1Pairs.size);

    // Run 2: prevPairs를 전달해 재편성 시 겹침 쌍 수가 크게 감소해야 함
    const run2 = assignGroups(members, k, {
      seed: 202,
      prevPairs: run1Pairs,
    });

    assert.equal(run2.prev_pairs_total, run1Pairs.size);
    assert.ok(
      run2.prev_pairs_together < baselineScore.prev_pairs_together * 0.5,
      `Expected prev_pairs_together (${run2.prev_pairs_together}) to drop well below baseline (${baselineScore.prev_pairs_together})`
    );
    const statsOverlapSum = run2.stats.reduce((acc, s) => acc + s.prev_pairs_together, 0);
    assert.equal(statsOverlapSum, run2.prev_pairs_together);
  });

  it("handles many null fields (gender/age/attendance_rate) and empty prevPairs without NaN or crash", () => {
    const sparseMembers: GroupingMember[] = [
      { id: "1", name: "멤버1", gender: null, age: null, attendance_rate: null },
      { id: "2", name: "멤버2", gender: null, age: null, attendance_rate: null },
      { id: "3", name: "멤버3", gender: "M", age: 28, attendance_rate: 0.8 },
      { id: "4", name: "멤버4", gender: null, age: null, attendance_rate: 0.0 },
      { id: "5", name: "멤버5", gender: "F", age: null, attendance_rate: null },
      { id: "6", name: "멤버6", gender: null, age: 31, attendance_rate: null },
      { id: "7", name: "멤버7", gender: null, age: null, attendance_rate: 0.45 },
      { id: "8", name: "멤버8", gender: null, age: null, attendance_rate: null },
    ];

    const res = assignGroups(sparseMembers, 3, { seed: 7 });
    assert.equal(Number.isFinite(res.score), true);
    assert.equal(res.weights.prev, 0);
    for (const val of Object.values(res.cost_breakdown)) {
      assert.equal(Number.isFinite(val), true);
    }
    for (const st of res.stats) {
      assert.equal(Number.isFinite(st.avg_score ?? 0), true);
      if (st.avg_attendance !== null) {
        assert.equal(Number.isFinite(st.avg_attendance), true);
      }
      if (st.avg_age !== null) {
        assert.equal(Number.isFinite(st.avg_age), true);
      }
    }

    const allNull: GroupingMember[] = Array.from({ length: 6 }, (_, i) => ({
      id: `n_${i}`,
      name: `무정보_${i}`,
      gender: null,
      age: null,
      attendance_rate: null,
    }));
    const allNullRes = assignGroups(allNull, 2, { seed: 11 });
    assert.equal(allNullRes.score, 0);
    assert.equal(allNullRes.stats[0].avg_attendance, null);
    assert.equal(allNullRes.stats[0].avg_age, null);
  });

  it("throws descriptive errors for invalid k or empty members", () => {
    const members = makeSyntheticMembers(5);

    assert.throws(() => assignGroups([], 2), /멤버가 없습니다/);
    assert.throws(() => assignGroups(members, 0), /1 이상의 정수/);
    assert.throws(() => assignGroups(members, -1), /1 이상의 정수/);
    assert.throws(() => assignGroups(members, 1.5), /1 이상의 정수/);
    assert.throws(() => assignGroups(members, 6), /보다 많을 수 없습니다/);

    assert.throws(() => scoreAssignment(members, [0, 1, 2], 2), /배정 길이가 멤버 수와 다릅니다/);
    assert.throws(() => scoreAssignment(members, [0, 1, 2, 0, 2], 2), /범위를 벗어난 조 번호/);
    assert.throws(() => scoreAssignment(members, [0, 1, 0, 1, -1], 2), /범위를 벗어난 조 번호/);
    assert.throws(() => scoreAssignment(members, [0, 0, 0, 0, 0], 0), /1 이상의 정수/);
  });

  it("matches scoreAssignment with assignGroups cost and reflects manual swaps & sunday criteria", () => {
    const members = makeSyntheticMembers(18);
    const groupNames = ["사랑조", "소망조", "믿음조"];
    const result = assignGroups(members, 3, {
      seed: 77,
      criteria: "sunday",
      groupNames,
    });

    const assign0Based = result.assignments.map((a) => a.group_no - 1);
    const scored = scoreAssignment(members, assign0Based, 3, {
      criteria: "sunday",
      groupNames,
    });

    assert.ok(Math.abs(scored.cost - result.score) < 1e-12);
    assert.deepEqual(scored.cost_breakdown, result.cost_breakdown);
    assert.deepEqual(scored.stats, result.stats);
    assert.equal(scored.stats[0].group_name, "사랑조");

    // 서로 다른 조에 속한 두 멤버를 수동 swap한 뒤 재평가 확인
    const idxA = 0;
    const idxB = assign0Based.findIndex((g) => g !== assign0Based[idxA]);
    assert.ok(idxB > 0);
    const swapped = [...assign0Based];
    const tmp = swapped[idxA];
    swapped[idxA] = swapped[idxB];
    swapped[idxB] = tmp;

    const afterSwap = scoreAssignment(members, swapped, 3, {
      criteria: "sunday",
      groupNames,
    });
    assert.notEqual(afterSwap.cost, scored.cost);

    const directStats = computeGroupStats(
      members,
      swapped,
      3,
      buildPrevPairs(members),
      "sunday",
      groupNames
    );
    assert.deepEqual(afterSwap.stats, directStats);
  });

  it("pins lockedGroups members during assignGroups while optimizing unlocked groups and validating errors", () => {
    const members = makeSyntheticMembers(24);
    const k = 4;
    const pinnedMemberIds = members.slice(0, 6).map((m) => m.id);
    const res = assignGroups(members, k, {
      seed: 123,
      lockedGroups: [{ group_no: 2, member_ids: pinnedMemberIds }],
    });

    const assignedGroup2Ids = res.assignments
      .filter((a) => a.group_no === 2)
      .map((a) => a.member_id)
      .sort();
    assert.deepEqual(assignedGroup2Ids, [...pinnedMemberIds].sort());

    const totalAssigned = res.assignments.length;
    assert.equal(totalAssigned, 24);
    const unlockedSizes = res.stats.filter((s) => s.group_no !== 2).map((s) => s.size);
    assert.equal(Math.max(...unlockedSizes) - Math.min(...unlockedSizes) <= 1, true);

    // Error when all groups are locked and members remain
    assert.throws(
      () =>
        assignGroups(members, 2, {
          lockedGroups: [
            { group_no: 1, member_ids: [members[0].id] },
            { group_no: 2, member_ids: [members[1].id] },
          ],
        }),
      /모든 조가 잠겨/
    );

    // Error when locked group_no is out of range
    assert.throws(
      () =>
        assignGroups(members, 2, {
          lockedGroups: [{ group_no: 3, member_ids: [members[0].id] }],
        }),
      /1 이상 2 이하/
    );
  });
});
