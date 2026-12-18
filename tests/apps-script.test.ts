import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AppsScriptPayloadError,
  AppsScriptValidationError,
  parseAppsScriptAttendancePayload,
  parseAppsScriptDemographicsPayload,
  validateAppsScriptUrl,
} from "../src/core/apps-script.ts";
import { mergeAttendanceMembers, mergeDemographicsMembers } from "../src/core/db.ts";
import { createMockD1 } from "./helpers/mock-d1.ts";

describe("Apps Script integration core", () => {
  it("validates Apps Script URLs strictly to prevent SSRF", () => {
    const valid1 = validateAppsScriptUrl(
      "https://script.google.com/macros/s/AKfycbx1234567890abcdef/exec"
    );
    assert.equal(valid1.hostname, "script.google.com");

    const valid2 = validateAppsScriptUrl(
      "https://script.google.com/a/macros/example.org/s/AKfycbx1234567890abcdef/exec"
    );
    assert.equal(valid2.hostname, "script.google.com");

    const invalidUrls = [
      "",
      "http://script.google.com/macros/s/AKfycbx1234567890abcdef/exec",
      "https://evil.example.com/macros/s/AKfycbx1234567890abcdef/exec",
      "https://127.0.0.1:8788/macros/s/AKfycbx1234567890abcdef/exec",
      "https://script.google.com/macros/s/AKfycbx1234567890abcdef/dev",
      "https://script.google.com:8443/macros/s/AKfycbx1234567890abcdef/exec",
      "https://user:pass@script.google.com/macros/s/AKfycbx1234567890abcdef/exec",
      "not-a-url",
    ];

    for (const bad of invalidUrls) {
      assert.throws(() => validateAppsScriptUrl(bad), AppsScriptValidationError);
    }
  });

  it("parses multi-quarter attendance payload and calculates overall & sunday rates", () => {
    const payload = {
      spreadsheetTitle: "2026 청년부 출석부(더미)",
      syncedAt: "2026-12-18T10:00:00.000Z",
      meetings: ["주일예배", "오후모임", "조별모임"],
      quarters: [
        {
          name: "1/4분기",
          cols: [
            ["1/4", 1, 0], // held
            ["1/4", 1, 1], // held
            ["1/4", 1, 2], // unheld (all 0)
            ["1/11", 1, 0], // held
          ],
          members: [
            ["1조", "홍길동", "1101"], // 3/3 overall, 2/2 sunday
            ["2조", "김영희", "1000"], // 1/3 overall, 1/2 sunday
          ],
        },
      ],
    };

    const parsed = parseAppsScriptAttendancePayload(payload);
    assert.equal(parsed.spreadsheetTitle, "2026 청년부 출석부(더미)");
    assert.equal(parsed.records.length, 2);

    const hong = parsed.records.find((r) => r.name === "홍길동");
    const kim = parsed.records.find((r) => r.name === "김영희");
    assert.ok(hong);
    assert.ok(kim);
    assert.equal(hong.prev_group, "1조");
    assert.equal(hong.attendance_rate, 1);
    assert.equal(hong.sunday_rate, 1);
    assert.equal(kim.prev_group, "2조");
    // 주일예배 1/2 (0.5) + 오후모임 0/1 (0.0) 평균 = 0.25 (미진행 조별모임 제외)
    assert.equal(kim.attendance_rate, 0.25);
    assert.equal(kim.sunday_rate, 0.5);
  });

  it("parses demographics payload and rejects attendance-only payloads clearly", () => {
    const demoPayload = {
      spreadsheetTitle: "청년부 인적사항",
      sheetName: "인적사항",
      rows: [
        { 기존조: "1조", 이름: "홍길동", 성별: "남", 나이_또는_출생연도: 1998 },
        { 기존조: "", 이름: "김영희", 성별: "여", 나이_또는_출생연도: "26세" },
      ],
    };

    const parsed = parseAppsScriptDemographicsPayload(demoPayload, 2026);
    assert.equal(parsed.sheetName, "인적사항");
    assert.equal(parsed.records.length, 2);
    assert.deepEqual(parsed.records[0], {
      name: "홍길동",
      prev_group: "1조",
      gender: "M",
      age: 28,
      birth_year: 1998,
    });
    assert.deepEqual(parsed.records[1], {
      name: "김영희",
      prev_group: null,
      gender: "F",
      age: 26,
      birth_year: null,
    });

    assert.throws(
      () => parseAppsScriptDemographicsPayload({ meetings: ["주일예배"], quarters: [] }),
      AppsScriptPayloadError
    );
  });

  it("merges attendance preserving demographics and merges demographics preserving attendance", async () => {
    const mock = createMockD1();
    try {
      // 1. Seed initial demographics only (no attendance yet)
      const step1 = await mergeDemographicsMembers(mock.d1, [
        { name: "홍길동", prev_group: "1조", gender: "M", age: 28, birth_year: 1998 },
      ]);
      assert.equal(step1.inserted, 1);
      assert.equal(step1.members[0].gender, "M");
      assert.equal(step1.members[0].attendance_rate, null);

      // 2. Sync attendance -> preserves existing gender/age/birth_year, inserts new member with null demographics
      const step2 = await mergeAttendanceMembers(mock.d1, [
        { name: "홍길동", prev_group: "1조", attendance_rate: 0.85, sunday_rate: 0.9 },
        { name: "이철수", prev_group: "2조", attendance_rate: 0.5, sunday_rate: 0.7 },
      ]);
      assert.equal(step2.inserted, 1);
      assert.equal(step2.updated, 1);

      const hongAfterAtt = step2.members.find((m) => m.name === "홍길동");
      const leeAfterAtt = step2.members.find((m) => m.name === "이철수");
      assert.ok(hongAfterAtt);
      assert.ok(leeAfterAtt);
      assert.equal(hongAfterAtt.gender, "M");
      assert.equal(hongAfterAtt.age, 28);
      assert.equal(hongAfterAtt.birth_year, 1998);
      assert.equal(hongAfterAtt.attendance_rate, 0.85);
      assert.equal(leeAfterAtt.gender, null);
      assert.equal(leeAfterAtt.attendance_rate, 0.5);

      // 3. Sync demographics -> preserves existing attendance_rate/sunday_rate
      const step3 = await mergeDemographicsMembers(mock.d1, [
        { name: "이철수", prev_group: null, gender: "M", age: 25, birth_year: 2001 },
      ]);
      assert.equal(step3.updated, 1);
      const leeAfterDemo = step3.members.find((m) => m.name === "이철수");
      assert.ok(leeAfterDemo);
      assert.equal(leeAfterDemo.gender, "M");
      assert.equal(leeAfterDemo.age, 25);
      assert.equal(leeAfterDemo.prev_group, "2조");
      assert.equal(leeAfterDemo.attendance_rate, 0.5);
      assert.equal(leeAfterDemo.sunday_rate, 0.7);
    } finally {
      mock.close();
    }
  });
});
