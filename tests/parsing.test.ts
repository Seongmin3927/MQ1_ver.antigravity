import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EmptyFileError,
  MAX_UPLOAD_BYTES,
  MissingColumnError,
  ParsingError,
  SUNDAY_WORSHIP,
  UnsupportedFileError,
  mapGender,
  normalizeName,
  parseAndMerge,
  parseAttendance,
  parseDemographicsSheet,
  parseMembers,
  splitAgeBirth,
} from "../src/core/parsing.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");
const MEMBERS_XLSX_PATH = resolve(ROOT_DIR, "DB/sample_data/members_sample.xlsx");
const ATTENDANCE_XLSX_PATH = resolve(
  ROOT_DIR,
  "DB/sample_data/attendance_sample.xlsx",
);

const encoder = new TextEncoder();

/**
 * 테스트용 무압축(method=0 stored) ZIP 빌더
 */
function buildStoredZip(files: Record<string, string>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint16(8, 0, true); // stored
    lfhView.setUint32(18, dataBytes.length, true);
    lfhView.setUint32(22, dataBytes.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true);
    cdhView.setUint16(4, 20, true);
    cdhView.setUint16(6, 20, true);
    cdhView.setUint16(10, 0, true); // stored
    cdhView.setUint32(20, dataBytes.length, true);
    cdhView.setUint32(24, dataBytes.length, true);
    cdhView.setUint16(28, nameBytes.length, true);
    cdhView.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    localParts.push(lfh, dataBytes);
    cdParts.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const part of cdParts) cdSize += part.length;

  const entryCount = Object.keys(files).length;
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entryCount, true);
  eocdView.setUint16(10, entryCount, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);

  const total = cdOffset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

test("상수 및 정규화 헬퍼(normalizeName, mapGender, splitAgeBirth) 동작 확인", () => {
  assert.equal(SUNDAY_WORSHIP, "주일예배");
  assert.equal(MAX_UPLOAD_BYTES, 5 * 1024 * 1024);

  assert.equal(normalizeName("  김   도윤\t "), "김 도윤");
  assert.equal(normalizeName(null), "");
  assert.equal(normalizeName(undefined), "");

  for (const m of ["남", "남자", "남성", "m", "M", "male", "형제", " 남 "]) {
    assert.equal(mapGender(m), "M");
  }
  for (const f of ["여", "여자", "여성", "f", "F", "female", "자매", " 여 "]) {
    assert.equal(mapGender(f), "F");
  }
  for (const u of ["", "  ", null, undefined, "기타", "X"]) {
    assert.equal(mapGender(u), null);
  }

  assert.deepEqual(splitAgeBirth(1999, 2026), { age: 27, birth_year: 1999 });
  assert.deepEqual(splitAgeBirth("1999", 2026), { age: 27, birth_year: 1999 });
  assert.deepEqual(splitAgeBirth("1999년", 2026), { age: 27, birth_year: 1999 });
  assert.deepEqual(splitAgeBirth(2030, 2026), { age: null, birth_year: 2030 });
  assert.deepEqual(splitAgeBirth(27, 2026), { age: 27, birth_year: null });
  assert.deepEqual(splitAgeBirth("28세", 2026), { age: 28, birth_year: null });
  assert.deepEqual(splitAgeBirth(99, 2026), { age: 99, birth_year: null });
  assert.deepEqual(splitAgeBirth(null, 2026), { age: null, birth_year: null });
  assert.deepEqual(splitAgeBirth("미상", 2026), { age: null, birth_year: null });
  assert.deepEqual(splitAgeBirth(-3, 2026), { age: null, birth_year: null });
});

test("DB/sample_data 44명 .xlsx 회귀 검증 (refYear=2026)", async () => {
  const membersBuf = readFileSync(MEMBERS_XLSX_PATH);
  const attendanceBuf = readFileSync(ATTENDANCE_XLSX_PATH);

  // parseMembers 단독 확인
  const rawMembers = await parseMembers(membersBuf, "members_sample.xlsx", {
    refYear: 2026,
  });
  assert.equal(rawMembers.length, 44);
  for (const m of rawMembers) {
    assert.equal(m.attendance_rate, null);
    assert.equal(m.sunday_rate, null);
    assert.equal(m.grade, null);
  }

  // ArrayBuffer 입력으로도 parseAndMerge 검증
  const membersAb = membersBuf.buffer.slice(
    membersBuf.byteOffset,
    membersBuf.byteOffset + membersBuf.byteLength,
  );
  const attendanceAb = attendanceBuf.buffer.slice(
    attendanceBuf.byteOffset,
    attendanceBuf.byteOffset + attendanceBuf.byteLength,
  );

  const merged = await parseAndMerge(membersAb, attendanceAb, {
    membersFilename: "members_sample.xlsx",
    attendanceFilename: "attendance_sample.xlsx",
    refYear: 2026,
  });

  assert.equal(merged.length, 44);

  const males = merged.filter((m) => m.gender === "M").length;
  const females = merged.filter((m) => m.gender === "F").length;
  assert.equal(males, 22);
  assert.equal(females, 22);

  const ages = merged
    .map((m) => m.age)
    .filter((a): a is number => a !== null);
  assert.equal(ages.length, 44);
  assert.equal(Math.min(...ages), 27);
  assert.equal(Math.max(...ages), 40);

  const byName = new Map(merged.map((m) => [m.name, m]));
  assert.equal(byName.get("김도윤")?.attendance_rate, 0.7096);
  assert.equal(byName.get("서연우")?.attendance_rate, 0.7123);
  assert.equal(byName.get("조지호")?.attendance_rate, 0.2764);
  assert.equal(byName.get("전수빈")?.attendance_rate, 0.041);
  assert.equal(byName.get("남유진")?.attendance_rate, 0.3021);
  assert.equal(byName.get("임현우")?.attendance_rate, 0);

  const seoyeonwooSunday = byName.get("서연우")?.sunday_rate ?? -1;
  assert.ok(Math.abs(seoyeonwooSunday - 0.8163) < 1e-4);
  assert.equal(seoyeonwooSunday, 0.8163);
});

test("CSV 파싱(BOM, 따옴표, 이스케이프, CRLF, 동명이인, 출석 truthy) 및 parseDemographicsSheet 검증", async () => {
  const membersCsv =
    "\uFEFF기존조,성명,gender,출생연도\r\n" +
    '1조,"홍  길동",male,1999\r\n' +
    '2조,"  홍   길동 ",F,2000\r\n' +
    '2조,"김, ""영희""",자매,1998\r\n';

  const attendanceCsv =
    "\uFEFF,,2026-01-04,2026-01-04,2026-01-11,2026-01-11\n" +
    ",,주일예배,오후모임,주일예배,청년모임\n" +
    '1조,"홍  길동",O,출석,v,✓\n' +
    '2조,"김, ""영희""",1,0,참석,결석\n';

  const merged = await parseAndMerge(
    encoder.encode(membersCsv),
    encoder.encode(attendanceCsv),
    {
      membersFilename: "members.csv",
      attendanceFilename: "attendance.csv",
      refYear: 2026,
    },
  );

  // 동명이인은 첫 레코드 유지 (홍 길동 1조/M/1999 유지)
  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, "홍 길동");
  assert.equal(merged[0].gender, "M");
  assert.deepEqual(
    { age: merged[0].age, birth_year: merged[0].birth_year },
    { age: 27, birth_year: 1999 },
  );
  assert.equal(merged[0].prev_group, "1조");
  assert.equal(merged[0].attendance_rate, 1);
  assert.equal(merged[0].sunday_rate, 1);

  assert.equal(merged[1].name, '김, "영희"');
  assert.equal(merged[1].gender, "F");
  assert.equal(merged[1].age, 28);
  assert.equal(merged[1].birth_year, 1998);
  assert.equal(merged[1].attendance_rate, 0.3333);
  assert.equal(merged[1].sunday_rate, 1);

  // 미진행 회차(전원 0) 및 요약 열(참석률/0.0%) 제외 + 모임별 균등 평균 검증
  const unheldCsv =
    ",,1/4,1/4,1/11,1/11,참석률\n" +
    ",,주일예배,오후모임,주일예배,오후모임,합계\n" +
    "1조,홍길동,1,0,1,0,50%\n" +
    "2조,김철수,1,0,0,0,25%\n";
  const unheldMembersCsv = "이름,성별,나이\n홍길동,남,27\n김철수,남,28\n";
  const mergedUnheld = await parseAndMerge(
    encoder.encode(unheldMembersCsv),
    encoder.encode(unheldCsv),
    { membersFilename: "m.csv", attendanceFilename: "a.csv", refYear: 2026 },
  );
  // 오후모임은 전원 미출석(미진행)이므로 분모에서 제외 -> 주일예배 2회만 계산
  assert.equal(mergedUnheld[0].attendance_rate, 1);
  assert.equal(mergedUnheld[0].sunday_rate, 1);
  assert.equal(mergedUnheld[1].attendance_rate, 0.5);
  assert.equal(mergedUnheld[1].sunday_rate, 0.5);

  // 확장자 없는 비-ZIP 텍스트도 CSV로 처리 + parseAttendance truthy 다양한 값 확인
  const noExtAtt =
    ",,1/1,1/1,1/8,1/8\n" +
    ",,주일예배,오후모임,주일예배,조별모임\n" +
    "1조,홍길동,yes,y,1.0,true\n";
  const attMap = await parseAttendance(encoder.encode(noExtAtt));
  assert.deepEqual(attMap.get("홍길동"), { present: 4, possible: 4 });

  // parseDemographicsSheet 검증 (.xlsx & .csv)
  const sampleDemo = await parseDemographicsSheet(
    readFileSync(MEMBERS_XLSX_PATH),
    "members_sample.xlsx",
  );
  assert.equal(sampleDemo.length, 44);
  assert.deepEqual(sampleDemo[0], {
    name: "김도윤",
    gender: "M",
    age_or_birth_year: "27",
  });

  const csvDemo = await parseDemographicsSheet(
    encoder.encode(membersCsv),
    "demo.csv",
  );
  assert.equal(csvDemo.length, 2);
  assert.deepEqual(csvDemo[0], {
    name: "홍 길동",
    gender: "M",
    age_or_birth_year: "1999",
  });
});

test("무압축(stored) OOXML, inlineStr, 리치텍스트, XML 엔티티 디코딩 처리", async () => {
  const xlsxBytes = buildStoredZip({
    "xl/workbook.xml":
      '<?xml version="1.0" encoding="UTF-8"?><workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml":
      '<sst><si><r><t>박</t></r><r><t> &amp; 김</t></r><rPh sb="0" eb="1"><t>루비</t></rPh></si></sst>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>이름</t></is></c><c r="B1" t="inlineStr"><is><t>성별</t></is></c><c r="C1" t="inlineStr"><is><t>나이</t></is></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="str"><v>형제</v></c><c r="C2"><v>29</v></c></row>' +
      "</sheetData></worksheet>",
  });

  const members = await parseMembers(xlsxBytes, "stored.xlsx");
  assert.equal(members.length, 1);
  assert.equal(members[0].name, "박 & 김");
  assert.equal(members[0].gender, "M");
  assert.equal(members[0].age, 29);
});

test("오류 케이스 전종 (.pdf, 구형 .xls, 0바이트, 손상된 PK\\x03\\x04, 필수 컬럼 누락, 빈 데이터)", async () => {
  // 1. .pdf 거부
  await assert.rejects(
    () => parseMembers(encoder.encode("%PDF-1.4\n..."), "document.pdf"),
    (err: unknown) =>
      err instanceof UnsupportedFileError && err instanceof ParsingError,
  );

  // 2. 구형 .xls (OLE2 매직바이트) 거부
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(
    () => parseMembers(ole2, "legacy.xls"),
    (err: unknown) =>
      err instanceof UnsupportedFileError &&
      err.message.includes("OLE2"),
  );

  // 3. 0바이트 -> EmptyFileError
  await assert.rejects(
    () => parseMembers(new Uint8Array(0), "empty.xlsx"),
    (err: unknown) => err instanceof EmptyFileError,
  );

  // 4. 손상된 PK\x03\x04 -> UnsupportedFileError
  const brokenZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff, 0xaa]);
  await assert.rejects(
    () => parseMembers(brokenZip, "broken.xlsx"),
    (err: unknown) => err instanceof UnsupportedFileError,
  );

  // 5. 성별 컬럼 누락 -> MissingColumnError
  const missingGenderCsv = "이름,나이\n김도윤,27\n";
  await assert.rejects(
    () => parseMembers(encoder.encode(missingGenderCsv), "missing_gender.csv"),
    (err: unknown) =>
      err instanceof MissingColumnError && err.message.includes("성별"),
  );

  // 6. 헤더만 있는 빈 파일 -> EmptyFileError
  const headerOnlyCsv = "이름,성별,나이_또는_출생연도\n";
  await assert.rejects(
    () => parseMembers(encoder.encode(headerOnlyCsv), "header_only.csv"),
    (err: unknown) => err instanceof EmptyFileError,
  );

  // 7. method=8 deflate 스트림이 손상된 ZIP -> UnsupportedFileError
  const corruptDeflateZip = buildStoredZip({
    "xl/workbook.xml": "not-deflate-data-at-all",
  });
  // compressionMethod 0 -> 8로 변조 (LFH +8, CDH +10)
  const view = new DataView(corruptDeflateZip.buffer);
  view.setUint16(8, 8, true);
  const cdPos = view.getUint32(corruptDeflateZip.length - 6, true);
  view.setUint16(cdPos + 10, 8, true);
  await assert.rejects(
    () => parseMembers(corruptDeflateZip, "corrupt_deflate.xlsx"),
    (err: unknown) => err instanceof UnsupportedFileError,
  );
});

test("3모임 출석부에서 1행 날짜 블록 밖의 무헤더 요약 열(100%=1 포함)과 소수/퍼센트 요약 열을 자동 제외", async () => {
  const membersCsv = "기존조,이름,성별,나이_또는_출생연도\n1조,김철수,남,27\n2조,이영희,여,26\n";
  // 2개 날짜 블록(1/3, 1/10 — 각 3모임: 주일예배/오후모임/조별모임) +
  // 우측 무헤더 요약 3열(김철수 100%=1, 이영희 50%=0.5 또는 0% 문자열)
  const attendanceCsv = [
    ",,1/3,,,1/10,,,,,",
    "조이름,조원,주일예배,오후모임,조별모임,주일예배,오후모임,조별모임,주일예배,오후모임,조별모임",
    "1조,김철수,TRUE,TRUE,TRUE,TRUE,FALSE,FALSE,1,0.5,50.0%",
    "2조,이영희,FALSE,TRUE,FALSE,TRUE,FALSE,FALSE,0.5,1,0.0%",
  ].join("\n");

  const merged = await parseAndMerge(
    encoder.encode(membersCsv),
    encoder.encode(attendanceCsv),
    { membersFilename: "m.csv", attendanceFilename: "a.csv" },
  );

  // 김철수: 주일예배 2/2(1.0), 오후모임 1/1(1.0, 1/10 오후모임 전원 FALSE 미진행 제외), 조별모임 1/1(1.0, 1/10 조별모임 미진행 제외)
  // 우측 요약 3열이 제외되므로 김철수 sunday_rate=1.0, attendance_rate=1.0
  const kim = merged.find((m) => m.name === "김철수");
  assert.ok(kim);
  assert.equal(kim.sunday_rate, 1);
  assert.equal(kim.attendance_rate, 1);

  // 이영희: 주일예배 1/2(0.5), 오후모임 1/1(1.0), 조별모임 0/1(0.0) -> 평균 (0.5 + 1.0 + 0.0)/3 = 0.5
  const lee = merged.find((m) => m.name === "이영희");
  assert.ok(lee);
  assert.equal(lee.sunday_rate, 0.5);
  assert.equal(lee.attendance_rate, 0.5);
});
