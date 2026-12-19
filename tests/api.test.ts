import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { EventContext, PagesFunction } from "@cloudflare/workers-types";
import type { Env, GroupingDetail, MemberRecord } from "../src/core/types.ts";
import { MAX_UPLOAD_BYTES } from "../src/core/parsing.ts";
import { createMockD1 } from "./helpers/mock-d1.ts";
import { onRequest as middleware } from "../functions/_middleware.ts";
import { onRequestGet as healthGet } from "../functions/api/health.ts";
import { onRequestPost as uploadPost } from "../functions/api/upload.ts";
import { onRequestGet as membersGet, onRequestPost as membersPost } from "../functions/api/members.ts";
import {
  onRequestPatch as memberPatch,
  onRequestDelete as memberDelete,
} from "../functions/api/members/[id].ts";
import { onRequestPost as demographicsBatchPost } from "../functions/api/members/demographics-batch.ts";
import {
  computeNextGroupingVersion,
  formatDefaultGroupingTitle,
} from "../src/core/versioning.ts";
import {
  onRequestGet as groupingsGet,
  onRequestPost as groupingsPost,
} from "../functions/api/groupings.ts";
import { onRequestGet as groupingsLatestGet } from "../functions/api/groupings/latest.ts";
import { onRequestPost as groupingsAutoPost } from "../functions/api/groupings/auto.ts";
import {
  onRequestGet as groupingGet,
  onRequestPut as groupingPut,
  onRequestDelete as groupingDelete,
} from "../functions/api/groupings/[id].ts";
import { onRequestPost as appsScriptPost } from "../functions/api/integrations/apps-script.ts";
import { onRequestPost as resetPost } from "../functions/api/reset.ts";

function makeContext(
  request: Request,
  env: Env,
  params: Record<string, string> = {},
  nextFn?: () => Promise<Response>
): EventContext<Env, string, Record<string, unknown>> {
  const fullEnv = {
    ...env,
    ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) },
  };
  return {
    request: request as unknown as EventContext<Env, string, Record<string, unknown>>["request"],
    env: fullEnv as unknown as EventContext<Env, string, Record<string, unknown>>["env"],
    params,
    data: {},
    functionPath: new URL(request.url).pathname,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: (nextFn ?? (async () => new Response("Not Found", { status: 404 }))) as unknown as EventContext<
      Env,
      string,
      Record<string, unknown>
    >["next"],
  };
}

async function callHandler(
  env: Env,
  request: Request,
  handler: PagesFunction<Env>,
  params: Record<string, string> = {}
): Promise<Response> {
  return (await middleware(
    makeContext(request, env, params, async () => {
      return (await handler(makeContext(request, env, params))) as unknown as Response;
    })
  )) as unknown as Response;
}

function loadSampleFiles(): { membersBytes: Uint8Array; attendanceBytes: Uint8Array } {
  const baseDir = path.resolve(process.cwd(), "DB", "sample_data");
  return {
    membersBytes: new Uint8Array(fs.readFileSync(path.join(baseDir, "members_sample.xlsx"))),
    attendanceBytes: new Uint8Array(fs.readFileSync(path.join(baseDir, "attendance_sample.xlsx"))),
  };
}

function makeUploadRequest(
  membersData: Uint8Array,
  membersName: string,
  attendanceData: Uint8Array,
  attendanceName: string
): Request {
  const fd = new FormData();
  fd.append(
    "members_file",
    new Blob([new Uint8Array(membersData)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    membersName
  );
  fd.append(
    "attendance_file",
    new Blob([new Uint8Array(attendanceData)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    attendanceName
  );
  return new Request("http://localhost/api/upload", {
    method: "POST",
    body: fd,
  });
}

describe("M5 Pages Functions API integration", () => {
  it("health check returns 200 and security headers", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };
      const res = await callHandler(env, new Request("http://localhost/api/health"), healthGet);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(res.headers.get("X-Frame-Options"), "DENY");
      assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
      const data = (await res.json()) as { ok: boolean; db: string; memberCount: number };
      assert.deepEqual(data, { ok: true, db: "connected", memberCount: 0 });
    } finally {
      mock.close();
    }
  });

  it("uploads sample xlsx files, defends against invalid uploads without corrupting DB", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };
      const { membersBytes, attendanceBytes } = loadSampleFiles();

      // 1. Happy path upload
      const upRes = await callHandler(
        env,
        makeUploadRequest(membersBytes, "members_sample.xlsx", attendanceBytes, "attendance_sample.xlsx"),
        uploadPost
      );
      assert.equal(upRes.status, 200);
      const upData = (await upRes.json()) as { ok: boolean; count: number; members: MemberRecord[] };
      assert.equal(upData.ok, true);
      assert.equal(upData.count, 44);
      assert.equal(upData.members.length, 44);

      const kim = upData.members.find((m) => m.name === "김도윤");
      assert.ok(kim);
      assert.equal(kim.attendance_rate, 0.7096);

      // 2. Reject .pdf extension (400)
      const pdfRes = await callHandler(
        env,
        makeUploadRequest(new Uint8Array([0x25, 0x50, 0x44, 0x46]), "bad.pdf", attendanceBytes, "attendance.xlsx"),
        uploadPost
      );
      assert.equal(pdfRes.status, 400);

      // 3. Reject legacy .xls OLE2 magic bytes (400)
      const xlsRes = await callHandler(
        env,
        makeUploadRequest(
          new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]),
          "old.xls",
          attendanceBytes,
          "attendance.xlsx"
        ),
        uploadPost
      );
      assert.equal(xlsRes.status, 400);

      // 4. Reject 0-byte file (400)
      const emptyRes = await callHandler(
        env,
        makeUploadRequest(new Uint8Array(0), "empty.xlsx", attendanceBytes, "attendance.xlsx"),
        uploadPost
      );
      assert.equal(emptyRes.status, 400);

      // 5. Reject > 5MB file (413)
      const oversized = new Uint8Array(MAX_UPLOAD_BYTES + 1);
      const overRes = await callHandler(
        env,
        makeUploadRequest(oversized, "huge.xlsx", attendanceBytes, "attendance.xlsx"),
        uploadPost
      );
      assert.equal(overRes.status, 413);

      // 6. Reject missing required column CSV (400)
      const badCsv = new TextEncoder().encode("기존조,이름\n1조,테스트\n");
      const colRes = await callHandler(
        env,
        makeUploadRequest(badCsv, "missing_col.csv", attendanceBytes, "attendance.xlsx"),
        uploadPost
      );
      assert.equal(colRes.status, 400);

      // 7. Reject missing one file in FormData (400)
      const partialFd = new FormData();
      partialFd.append("members_file", new Blob([new Uint8Array(membersBytes)]), "members.xlsx");
      const partialRes = await callHandler(
        env,
        new Request("http://localhost/api/upload", { method: "POST", body: partialFd }),
        uploadPost
      );
      assert.equal(partialRes.status, 400);

      // 8. Verify 44 members remain uncorrupted
      const memRes = await callHandler(env, new Request("http://localhost/api/members"), membersGet);
      assert.equal(memRes.status, 200);
      const memBody = (await memRes.json()) as { members: MemberRecord[] };
      assert.equal(memBody.members.length, 44);
    } finally {
      mock.close();
    }
  });

  it("runs auto grouping, persists manual adjustments via PUT, and minimizes overlap on 2nd run", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };
      const { membersBytes, attendanceBytes } = loadSampleFiles();
      await callHandler(
        env,
        makeUploadRequest(membersBytes, "members_sample.xlsx", attendanceBytes, "attendance_sample.xlsx"),
        uploadPost
      );

      // 1st auto grouping (6 groups)
      const auto1Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 6, seed: 42 }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto1Res.status, 201);
      const auto1Data = (await auto1Res.json()) as { grouping: GroupingDetail };
      const g1 = auto1Data.grouping;
      assert.equal(g1.num_groups, 6);
      assert.equal(g1.assignments.length, 44);
      assert.equal(g1.stats.length, 6);
      assert.ok(g1.stats.every((s) => typeof s.avg_score === "number"));

      // Manual adjustment via PUT:
      // Move first assigned member to a different group, exclude second assigned member (group_no = 0), rename group 1
      const movedMember = g1.assignments[0];
      const targetGroupNo = movedMember.group_no === 1 ? 2 : 1;
      const excludedMember = g1.assignments[1];

      const manualAssignments = g1.assignments.map((a) => {
        if (a.member_id === movedMember.member_id) {
          return { member_id: a.member_id, group_no: targetGroupNo };
        }
        if (a.member_id === excludedMember.member_id) {
          return { member_id: a.member_id, group_no: 0 };
        }
        return { member_id: a.member_id, group_no: a.group_no };
      });
      const renamedGroups = [...g1.group_names];
      renamedGroups[0] = "사랑조";

      const putRes = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g1.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_names: renamedGroups,
            assignments: manualAssignments,
          }),
        }),
        groupingPut,
        { id: g1.id }
      );
      assert.equal(putRes.status, 200);
      const putData = (await putRes.json()) as { grouping: GroupingDetail };
      assert.equal(putData.grouping.group_names[0], "사랑조");
      assert.equal(putData.grouping.assignments.length, 43);
      assert.equal(putData.grouping.excluded_members?.length, 1);
      assert.equal(putData.grouping.excluded_members?.[0].id, excludedMember.member_id);

      // Verify GET /api/groupings/latest restores exact saved state
      const latestRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/latest"),
        groupingsLatestGet
      );
      assert.equal(latestRes.status, 200);
      const latestData = (await latestRes.json()) as { grouping: GroupingDetail | null };
      assert.ok(latestData.grouping);
      assert.equal(latestData.grouping.id, g1.id);
      assert.equal(latestData.grouping.group_names[0], "사랑조");
      assert.equal(latestData.grouping.assignments.length, 43);
      assert.equal(latestData.grouping.excluded_members?.length, 1);

      // 2nd auto grouping (6 groups) should reference 1st grouping pairs
      const auto2Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 6, seed: 100 }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto2Res.status, 201);
      const auto2Data = (await auto2Res.json()) as { grouping: GroupingDetail };
      const g2 = auto2Data.grouping;
      assert.ok((g2.params?.prev_pairs_total ?? 0) > 100);
      // Compare against random/naive overlap: 2nd run minimizes together pairs well below 1st grouping's pairs
      const sumStatOverlap = g2.stats.reduce((sum, s) => sum + s.prev_pairs_together, 0);
      assert.equal(sumStatOverlap, g2.params?.prev_pairs_together);
      assert.ok(sumStatOverlap < 30, `Expected low overlap pairs, got ${sumStatOverlap}`);

      // List groupings returns 2 entries
      const listRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings"),
        groupingsGet
      );
      assert.equal(listRes.status, 200);
      const listData = (await listRes.json()) as { groupings: Array<{ id: string }> };
      assert.equal(listData.groupings.length, 2);

      // Delete g2
      const delRes = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g2.id}`, { method: "DELETE" }),
        groupingDelete,
        { id: g2.id }
      );
      assert.equal(delRes.status, 200);
    } finally {
      mock.close();
    }
  });

  it("defends against invalid inputs (400) and missing IDs (404) without 500", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };

      // Auto group with no members -> 400
      const emptyAuto = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 3 }),
        }),
        groupingsAutoPost
      );
      assert.equal(emptyAuto.status, 400);

      // Add 2 members for validation checks
      await callHandler(
        env,
        new Request("http://localhost/api/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "테스트원", gender: "남", age_or_birth_year: 27 }),
        }),
        membersPost
      );
      await callHandler(
        env,
        new Request("http://localhost/api/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "테스트투", gender: "여", age_or_birth_year: 1999 }),
        }),
        membersPost
      );

      // Invalid num_groups values -> 400
      for (const badVal of [0, -1, 999, "abc", 1.5]) {
        const res = await callHandler(
          env,
          new Request("http://localhost/api/groupings/auto", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ num_groups: badVal }),
          }),
          groupingsAutoPost
        );
        assert.equal(res.status, 400);
      }

      // Empty JSON / malformed JSON -> 400
      const emptyJsonRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
        groupingsAutoPost
      );
      assert.equal(emptyJsonRes.status, 400);

      const badJsonRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not-json",
        }),
        groupingsAutoPost
      );
      assert.equal(badJsonRes.status, 400);

      // Missing IDs -> 404
      const get404 = await callHandler(
        env,
        new Request("http://localhost/api/groupings/missing-id"),
        groupingGet,
        { id: "missing-id" }
      );
      assert.equal(get404.status, 404);

      const put404 = await callHandler(
        env,
        new Request("http://localhost/api/groupings/missing-id", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ group_names: ["1조"], assignments: [] }),
        }),
        groupingPut,
        { id: "missing-id" }
      );
      assert.equal(put404.status, 404);

      const del404 = await callHandler(
        env,
        new Request("http://localhost/api/groupings/missing-id", { method: "DELETE" }),
        groupingDelete,
        { id: "missing-id" }
      );
      assert.equal(del404.status, 404);

      const memPatch404 = await callHandler(
        env,
        new Request("http://localhost/api/members/missing-id", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        }),
        memberPatch,
        { id: "missing-id" }
      );
      assert.equal(memPatch404.status, 404);

      const memDel404 = await callHandler(
        env,
        new Request("http://localhost/api/members/missing-id", { method: "DELETE" }),
        memberDelete,
        { id: "missing-id" }
      );
      assert.equal(memDel404.status, 404);
    } finally {
      mock.close();
    }
  });

  it("supports custom member CRUD, duplicate 409, demographics-batch JSON & CSV", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };

      // Create custom member -> 201
      const createRes = await callHandler(
        env,
        new Request("http://localhost/api/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "새가족", gender: "남", age_or_birth_year: "1998" }),
        }),
        membersPost
      );
      assert.equal(createRes.status, 201);
      const { member } = (await createRes.json()) as { member: MemberRecord };
      assert.equal(member.name, "새가족");
      assert.equal(member.gender, "M");
      assert.equal(member.birth_year, 1998);
      assert.equal(member.is_custom, true);

      // Duplicate name -> 409
      const dupRes = await callHandler(
        env,
        new Request("http://localhost/api/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "새가족" }),
        }),
        membersPost
      );
      assert.equal(dupRes.status, 409);

      // PATCH member -> 200
      const patchRes = await callHandler(
        env,
        new Request(`http://localhost/api/members/${member.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ gender: "여", active: false }),
        }),
        memberPatch,
        { id: member.id }
      );
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as { member: MemberRecord };
      assert.equal(patched.member.gender, "F");
      assert.equal(patched.member.active, false);

      // demographics-batch JSON -> 200
      const batchRes = await callHandler(
        env,
        new Request("http://localhost/api/members/demographics-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: [{ name: "새가족", gender: "남", age_or_birth_year: 29 }],
            activeUpdates: [{ id: member.id, active: true }],
          }),
        }),
        demographicsBatchPost
      );
      assert.equal(batchRes.status, 200);
      const batchData = (await batchRes.json()) as { updated: number; members: MemberRecord[] };
      assert.equal(batchData.updated, 1);
      assert.equal(batchData.members[0].gender, "M");
      assert.equal(batchData.members[0].age, 29);
      assert.equal(batchData.members[0].active, true);

      // demographics-batch CSV multipart -> 200
      const csvFd = new FormData();
      csvFd.append(
        "file",
        new Blob([new TextEncoder().encode("이름,성별,나이\n새가족,여,30\n")], { type: "text/csv" }),
        "demo.csv"
      );
      const csvBatchRes = await callHandler(
        env,
        new Request("http://localhost/api/members/demographics-batch", {
          method: "POST",
          body: csvFd,
        }),
        demographicsBatchPost
      );
      assert.equal(csvBatchRes.status, 200);
      const csvBatchData = (await csvBatchRes.json()) as { updated: number; members: MemberRecord[] };
      assert.equal(csvBatchData.members[0].gender, "F");
      assert.equal(csvBatchData.members[0].age, 30);

      // DELETE member -> 200
      const delRes = await callHandler(
        env,
        new Request(`http://localhost/api/members/${member.id}`, { method: "DELETE" }),
        memberDelete,
        { id: member.id }
      );
      assert.equal(delRes.status, 200);
    } finally {
      mock.close();
    }
  });

  it("persists locked_groups via PUT and pins locked groups during auto re-grouping", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };
      const { membersBytes, attendanceBytes } = loadSampleFiles();
      await callHandler(
        env,
        makeUploadRequest(membersBytes, "members_sample.xlsx", attendanceBytes, "attendance_sample.xlsx"),
        uploadPost
      );

      // Initial 4-group auto grouping
      const auto1Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 4, seed: 11 }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto1Res.status, 201);
      const { grouping: g1 } = (await auto1Res.json()) as { grouping: GroupingDetail };

      // Lock group 1 and rename it via PUT
      const renamed = [...g1.group_names];
      renamed[0] = "고정 1조";
      const putRes = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g1.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_names: renamed,
            assignments: g1.assignments.map((a) => ({
              member_id: a.member_id,
              group_no: a.group_no,
            })),
            locked_groups: [1],
          }),
        }),
        groupingPut,
        { id: g1.id }
      );
      assert.equal(putRes.status, 200);

      // Latest grouping restores locked_groups: [1]
      const latestRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/latest"),
        groupingsLatestGet
      );
      assert.equal(latestRes.status, 200);
      const { grouping: latest } = (await latestRes.json()) as { grouping: GroupingDetail };
      assert.deepEqual(latest.params?.locked_groups, [1]);
      assert.equal(latest.group_names[0], "고정 1조");

      const group1Ids = latest.assignments
        .filter((a) => a.group_no === 1)
        .map((a) => a.member_id)
        .sort();

      // Re-run auto grouping with group 1 locked
      const auto2Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            num_groups: 4,
            seed: 99,
            group_names: latest.group_names,
            locked_groups: [{ group_no: 1, member_ids: group1Ids }],
          }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto2Res.status, 201);
      const { grouping: g2 } = (await auto2Res.json()) as { grouping: GroupingDetail };
      assert.deepEqual(g2.params?.locked_groups, [1]);
      assert.equal(g2.group_names[0], "고정 1조");
      const g2Group1Ids = g2.assignments
        .filter((a) => a.group_no === 1)
        .map((a) => a.member_id)
        .sort();
      assert.deepEqual(g2Group1Ids, group1Ids);
      assert.equal(g2.assignments.length, 44);

      // Reject when all groups are locked -> 400
      const allLockedRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            num_groups: 4,
            locked_groups: [
              { group_no: 1, member_ids: group1Ids },
              { group_no: 2, member_ids: [] },
              { group_no: 3, member_ids: [] },
              { group_no: 4, member_ids: [] },
            ],
          }),
        }),
        groupingsAutoPost
      );
      assert.equal(allLockedRes.status, 400);

      // Reject when locked group_no > num_groups -> 400
      const outOfRangeRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            num_groups: 3,
            locked_groups: [{ group_no: 4, member_ids: [] }],
          }),
        }),
        groupingsAutoPost
      );
      assert.equal(outOfRangeRes.status, 400);
    } finally {
      mock.close();
    }
  });

  it("syncs attendance and demographics via Apps Script proxy while defending against SSRF and HTML responses", async () => {
    const mock = createMockD1();
    const origFetch = globalThis.fetch;
    const validExecUrl = "https://script.google.com/macros/s/AKfycbx1234567890abcdef/exec";

    try {
      const env: Env = { DB: mock.d1 };

      // 1. Reject invalid importType (400)
      const badTypeRes = await callHandler(
        env,
        new Request("http://localhost/api/integrations/apps-script", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: validExecUrl, importType: "unknown" }),
        }),
        appsScriptPost
      );
      assert.equal(badTypeRes.status, 400);

      // 2. Reject SSRF / non-Apps-Script URLs (400)
      const ssrfRes = await callHandler(
        env,
        new Request("http://localhost/api/integrations/apps-script", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "http://127.0.0.1:8788/api/health", importType: "attendance" }),
        }),
        appsScriptPost
      );
      assert.equal(ssrfRes.status, 400);

      // 3. Seed one member with gender/age so we verify attendance sync preserves demographics
      await callHandler(
        env,
        new Request("http://localhost/api/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "홍길동", gender: "남", age_or_birth_year: 27 }),
        }),
        membersPost
      );

      // 4. Mock 302 redirect to script.googleusercontent.com -> attendance JSON
      globalThis.fetch = (async (input: string | URL | Request) => {
        const u = String(input);
        if (u.startsWith("https://script.google.com/")) {
          return new Response("", {
            status: 302,
            headers: {
              Location: "https://script.googleusercontent.com/macros/echo?user_content_key=test",
            },
          });
        }
        return new Response(
          JSON.stringify({
            spreadsheetTitle: "2026 테스트 출석부",
            syncedAt: "2026-12-18T12:00:00.000Z",
            meetings: ["주일예배", "오후모임"],
            quarters: [
              {
                name: "1/4분기",
                cols: [
                  ["1/4", 1, 0],
                  ["1/4", 1, 1],
                ],
                members: [
                  ["1조", "홍길동", "11"],
                  ["2조", "김영희", "10"],
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const attSyncRes = await callHandler(
        env,
        new Request("http://localhost/api/integrations/apps-script", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: validExecUrl, importType: "attendance" }),
        }),
        appsScriptPost
      );
      assert.equal(attSyncRes.status, 200);
      const attData = (await attSyncRes.json()) as {
        ok: boolean;
        count: number;
        members: MemberRecord[];
      };
      assert.equal(attData.ok, true);
      assert.equal(attData.count, 2);
      const hong = attData.members.find((m) => m.name === "홍길동");
      assert.equal(hong?.gender, "M");
      assert.equal(hong?.age, 27);
      assert.equal(hong?.attendance_rate, 1);

      // 5. Mock demographics JSON -> preserves 김도희/김영희 attendance_rate
      globalThis.fetch = (async () => {
        return new Response(
          JSON.stringify({
            spreadsheetTitle: "2026 테스트 인적사항",
            sheetName: "인적사항",
            rows: [{ 기존조: "2조", 이름: "김영희", 성별: "여", 나이_또는_출생연도: "25" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const demoSyncRes = await callHandler(
        env,
        new Request("http://localhost/api/integrations/apps-script", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: validExecUrl, importType: "demographics" }),
        }),
        appsScriptPost
      );
      assert.equal(demoSyncRes.status, 200);
      const demoData = (await demoSyncRes.json()) as { members: MemberRecord[] };
      const kim = demoData.members.find((m) => m.name === "김영희");
      assert.equal(kim?.gender, "F");
      assert.equal(kim?.age, 25);
      assert.equal(kim?.attendance_rate, 0.5);

      // 6. HTML login page response -> 502
      globalThis.fetch = (async () => {
        return new Response("<!DOCTYPE html><html><body>Sign in</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }) as typeof fetch;

      const htmlRes = await callHandler(
        env,
        new Request("http://localhost/api/integrations/apps-script", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: validExecUrl, importType: "attendance" }),
        }),
        appsScriptPost
      );
      assert.equal(htmlRes.status, 502);

      // 7. Untrusted redirect host -> 502
      globalThis.fetch = (async () => {
        return new Response("", {
          status: 302,
          headers: { Location: "https://evil.example.com/steal" },
        });
      }) as typeof fetch;

      const badRedirectRes = await callHandler(
        env,
        new Request("http://localhost/api/integrations/apps-script", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: validExecUrl, importType: "attendance" }),
        }),
        appsScriptPost
      );
      assert.equal(badRedirectRes.status, 502);
    } finally {
      globalThis.fetch = origFetch;
      mock.close();
    }
  });

  it("persists can_lead and group leaders with validation, auto-clear on move, and locked re-grouping preservation", async () => {
    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };

      const { membersBytes, attendanceBytes } = loadSampleFiles();
      const upRes = await callHandler(
        env,
        makeUploadRequest(
          membersBytes,
          "members_sample.xlsx",
          attendanceBytes,
          "attendance_sample.xlsx"
        ),
        uploadPost
      );
      assert.equal(upRes.status, 200);
      const upData = (await upRes.json()) as { members: MemberRecord[] };
      const firstMember = upData.members[0];
      const secondMember = upData.members[1];

      // 1. Update can_lead via batch demographics & PATCH member
      const batchRes = await callHandler(
        env,
        new Request("http://localhost/api/members/demographics-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: [{ name: firstMember.name, can_lead: true }],
          }),
        }),
        demographicsBatchPost
      );
      assert.equal(batchRes.status, 200);
      const batchData = (await batchRes.json()) as { members: MemberRecord[] };
      assert.equal(batchData.members.find((m) => m.id === firstMember.id)?.can_lead, true);

      const patchRes = await callHandler(
        env,
        new Request(`http://localhost/api/members/${secondMember.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ can_lead: true }),
        }),
        memberPatch,
        { id: secondMember.id }
      );
      assert.equal(patchRes.status, 200);
      const patchData = (await patchRes.json()) as { member: MemberRecord };
      assert.equal(patchData.member.can_lead, true);

      const badPatchRes = await callHandler(
        env,
        new Request(`http://localhost/api/members/${secondMember.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ can_lead: "yes" }),
        }),
        memberPatch,
        { id: secondMember.id }
      );
      assert.equal(badPatchRes.status, 400);

      // 2. Run auto grouping (4 groups)
      const autoRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 4, seed: 21 }),
        }),
        groupingsAutoPost
      );
      assert.equal(autoRes.status, 201);
      const g1 = ((await autoRes.json()) as { grouping: GroupingDetail }).grouping;

      const g1Leader = g1.assignments.find((a) => a.group_no === 1)!;
      const g2Leader = g1.assignments.find((a) => a.group_no === 2)!;

      // 3. Invalid leader assignment (member assigned to group 2 passed as group 1 leader) -> 400
      const badPutRes = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g1.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_names: g1.group_names,
            assignments: g1.assignments.map((a) => ({
              member_id: a.member_id,
              group_no: a.group_no,
            })),
            leaders: { "1": g2Leader.member_id },
          }),
        }),
        groupingPut,
        { id: g1.id }
      );
      assert.equal(badPutRes.status, 400);

      // 4. Valid leaders save -> GET restores leaders & can_lead
      const putRes = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g1.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_names: g1.group_names,
            assignments: g1.assignments.map((a) => ({
              member_id: a.member_id,
              group_no: a.group_no,
            })),
            locked_groups: [1],
            leaders: {
              "1": g1Leader.member_id,
              "2": g2Leader.member_id,
            },
          }),
        }),
        groupingPut,
        { id: g1.id }
      );
      assert.equal(putRes.status, 200);
      const putData = ((await putRes.json()) as { grouping: GroupingDetail }).grouping;
      assert.deepEqual(putData.params?.leaders, {
        "1": g1Leader.member_id,
        "2": g2Leader.member_id,
      });

      const getRes = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g1.id}`),
        groupingGet,
        { id: g1.id }
      );
      assert.equal(getRes.status, 200);
      const loaded = ((await getRes.json()) as { grouping: GroupingDetail }).grouping;
      assert.deepEqual(loaded.params?.leaders, {
        "1": g1Leader.member_id,
        "2": g2Leader.member_id,
      });

      // 5. Re-grouping with Group 1 locked preserves Group 1 leader, drops Group 2 leader
      const reAutoRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            num_groups: 4,
            seed: 99,
            locked_groups: [
              {
                group_no: 1,
                member_ids: g1.assignments
                  .filter((a) => a.group_no === 1)
                  .map((a) => a.member_id),
              },
            ],
            leaders: {
              "1": g1Leader.member_id,
              "2": g2Leader.member_id,
            },
          }),
        }),
        groupingsAutoPost
      );
      assert.equal(reAutoRes.status, 201);
      const g2 = ((await reAutoRes.json()) as { grouping: GroupingDetail }).grouping;
      assert.deepEqual(g2.params?.leaders, { "1": g1Leader.member_id });

      // 6. PUT without leaders after moving Group 1's leader to Group 3 clears Group 1's leader automatically
      const movedAssignments = g2.assignments.map((a) =>
        a.member_id === g1Leader.member_id
          ? { member_id: a.member_id, group_no: 3 }
          : { member_id: a.member_id, group_no: a.group_no }
      );
      const autoClearPut = await callHandler(
        env,
        new Request(`http://localhost/api/groupings/${g2.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_names: g2.group_names,
            assignments: movedAssignments,
          }),
        }),
        groupingPut,
        { id: g2.id }
      );
      assert.equal(autoClearPut.status, 200);
      const cleared = ((await autoClearPut.json()) as { grouping: GroupingDetail }).grouping;
      assert.equal(cleared.params?.leaders, undefined);

      // 7. Clear demographics via batch endpoint preserves attendance rates while resetting gender/age/can_lead
      const clearDemoRes = await callHandler(
        env,
        new Request("http://localhost/api/members/demographics-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: upData.members.map((m) => ({
              name: m.name,
              gender: null,
              age_or_birth_year: null,
              can_lead: false,
            })),
          }),
        }),
        demographicsBatchPost
      );
      assert.equal(clearDemoRes.status, 200);
      const clearDemoData = (await clearDemoRes.json()) as { members: MemberRecord[] };
      const sampleAfterClear = clearDemoData.members.find((m) => m.name === "김도윤");
      assert.ok(sampleAfterClear);
      assert.equal(sampleAfterClear.gender, null);
      assert.equal(sampleAfterClear.age, null);
      assert.equal(sampleAfterClear.birth_year, null);
      assert.equal(sampleAfterClear.can_lead, false);
      assert.equal(sampleAfterClear.attendance_rate, 0.7096);

      // 8. POST /api/reset wipes all members, groupings, and assignments cleanly
      const resetRes = await callHandler(
        env,
        new Request("http://localhost/api/reset", { method: "POST" }),
        resetPost
      );
      assert.equal(resetRes.status, 200);
      const resetData = (await resetRes.json()) as {
        ok: boolean;
        deletedMembers: number;
        deletedGroupings: number;
      };
      assert.equal(resetData.ok, true);
      assert.equal(resetData.deletedMembers, 44);
      assert.equal(resetData.deletedGroupings, 2);

      const postResetHealth = await callHandler(
        env,
        new Request("http://localhost/api/health"),
        healthGet
      );
      assert.equal(((await postResetHealth.json()) as { memberCount: number }).memberCount, 0);

      const postResetLatest = await callHandler(
        env,
        new Request("http://localhost/api/groupings/latest"),
        groupingsLatestGet
      );
      assert.equal(((await postResetLatest.json()) as { grouping: GroupingDetail | null }).grouping, null);
    } finally {
      mock.close();
    }
  });

  it("generates V{major}.{minor}_{n}개조_(MM_DD_HHmmss) titles and supports custom manual snapshot titles via POST /api/groupings", async () => {
    // Pure unit check on version progression
    assert.deepEqual(computeNextGroupingVersion([], 4), { major: 1, minor: 1 });
    assert.deepEqual(computeNextGroupingVersion([4], 4), { major: 1, minor: 2 });
    assert.deepEqual(computeNextGroupingVersion([4, 4], 3), { major: 2, minor: 1 });
    assert.deepEqual(computeNextGroupingVersion([4, 4, 3], 3), { major: 2, minor: 2 });
    assert.deepEqual(computeNextGroupingVersion([4, 4, 3, 3], 4), { major: 3, minor: 1 });

    // Fixed UTC timestamp -> KST (+09:00): 2026-12-19T09:18:11Z -> 12_19_181811
    const sampleDate = new Date("2026-12-19T09:18:11.000Z");
    assert.equal(
      formatDefaultGroupingTitle({ major: 1, minor: 1 }, 4, sampleDate),
      "V1.1_4개조_(12_19_181811)"
    );

    const mock = createMockD1();
    try {
      const env: Env = { DB: mock.d1 };
      const { membersBytes, attendanceBytes } = loadSampleFiles();
      const upRes = await callHandler(
        env,
        makeUploadRequest(
          membersBytes,
          "members_sample.xlsx",
          attendanceBytes,
          "attendance_sample.xlsx"
        ),
        uploadPost
      );
      assert.equal(upRes.status, 200);

      // 1. Auto grouping with 4 groups -> V1.1_4개조_(MM_DD_HHmmss), group names 1조..4조
      const auto1Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 4, seed: 42 }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto1Res.status, 201);
      const auto1 = ((await auto1Res.json()) as { grouping: GroupingDetail }).grouping;
      assert.match(auto1.title ?? "", /^V1\.1_4개조_\(\d{2}_\d{2}_\d{6}\)$/);
      assert.deepEqual(auto1.group_names, ["1조", "2조", "3조", "4조"]);

      // 2. Manual save without title (same 4 groups) -> V1.2_4개조_(MM_DD_HHmmss) as new history entry
      const manualDefaultRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            num_groups: 4,
            group_names: auto1.group_names,
            assignments: auto1.assignments.map((a) => ({
              member_id: a.member_id,
              group_no: a.group_no,
            })),
            source_grouping_id: auto1.id,
          }),
        }),
        groupingsPost
      );
      assert.equal(manualDefaultRes.status, 201);
      const manualDefault = ((await manualDefaultRes.json()) as { grouping: GroupingDetail })
        .grouping;
      assert.notEqual(manualDefault.id, auto1.id);
      assert.match(manualDefault.title ?? "", /^V1\.2_4개조_\(\d{2}_\d{2}_\d{6}\)$/);

      // 3. Manual save with custom title -> preserves custom title
      const manualCustomRes = await callHandler(
        env,
        new Request("http://localhost/api/groupings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            num_groups: 4,
            group_names: auto1.group_names,
            assignments: auto1.assignments.map((a) => ({
              member_id: a.member_id,
              group_no: a.group_no,
            })),
            source_grouping_id: manualDefault.id,
            title: "수련회 최종 확정안",
          }),
        }),
        groupingsPost
      );
      assert.equal(manualCustomRes.status, 201);
      const manualCustom = ((await manualCustomRes.json()) as { grouping: GroupingDetail }).grouping;
      assert.equal(manualCustom.title, "수련회 최종 확정안");

      // 4. Auto grouping with changed group count (3 groups) -> V2.1_3개조_(MM_DD_HHmmss)
      const auto2Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 3, seed: 42 }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto2Res.status, 201);
      const auto2 = ((await auto2Res.json()) as { grouping: GroupingDetail }).grouping;
      assert.match(auto2.title ?? "", /^V2\.1_3개조_\(\d{2}_\d{2}_\d{6}\)$/);
      assert.deepEqual(auto2.group_names, ["1조", "2조", "3조"]);

      // 5. Same 3 groups again -> V2.2_3개조_(MM_DD_HHmmss)
      const auto3Res = await callHandler(
        env,
        new Request("http://localhost/api/groupings/auto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ num_groups: 3, seed: 43 }),
        }),
        groupingsAutoPost
      );
      assert.equal(auto3Res.status, 201);
      const auto3 = ((await auto3Res.json()) as { grouping: GroupingDetail }).grouping;
      assert.match(auto3.title ?? "", /^V2\.2_3개조_\(\d{2}_\d{2}_\d{6}\)$/);
    } finally {
      mock.close();
    }
  });
});
