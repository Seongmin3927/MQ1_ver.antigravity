# M2 인수인계 요약 (`M2: 파싱 모듈 — 무의존성 순수 TypeScript OOXML/CSV`)

- **상태**: 완료
- **작성일**: 2026-12-18

---

## 1. 변경 및 생성 파일 목록
| 파일 경로 | 용도 |
| :--- | :--- |
| `src/core/parsing.ts` | 무의존성 순수 TypeScript OOXML(`.xlsx` ZIP + `DecompressionStream("deflate-raw")`) 및 RFC-4180 `.csv` 파서, 오류 클래스 4종, 정규화 헬퍼, `parseMembers`/`parseAttendance`/`parseAndMerge`/`parseDemographicsSheet` 구현 |
| `tests/parsing.test.ts` | `node --test` 기반 `DB/sample_data/` 44명 회귀 검증, CSV/OOXML edge case, `parseDemographicsSheet`, 오류 케이스 전종 단위 테스트 |
| `docs/handoffs/M2_summary.md` | M2 인수인계 요약 문서 |

---

## 2. 공개 인터페이스 (`src/core/parsing.ts`)
- **오류 클래스**: `ParsingError`, `UnsupportedFileError`, `MissingColumnError`, `EmptyFileError`
- **상수**: `SUNDAY_WORSHIP = "주일예배"`, `MAX_UPLOAD_BYTES = 5 * 1024 * 1024`
- **정규화 헬퍼**:
  - `normalizeName(value)` — trim + 내부 연속 공백 단일화
  - `mapGender(value)` — `남`/`남자`/`남성`/`m`/`male`/`형제` → `"M"`, `여`/`여자`/`여성`/`f`/`female`/`자매` → `"F"`, 그 외 `null`
  - `splitAgeBirth(value, refYear?)` — `>= 1900`이면 `birth_year` + `age = refYear - birth_year` (음수 시 `null`), 미만이면 `age` + `birth_year = null`
- **파싱 함수**:
  - `parseMembers(source, filename?, opts?)` → `Promise<ParsedMemberRecord[]>`
  - `parseAttendance(source, filename?, opts?)` → `Promise<Map<string, { present: number; possible: number }>>`
  - `parseAndMerge(membersSource, attendanceSource, opts?)` → `Promise<ParsedMemberRecord[]>`
  - `parseDemographicsSheet(source, filename?)` → `Promise<Array<{ name: string; gender: Gender; age_or_birth_year: string | null }>>`

---

## 3. 주요 결정 및 다음 모듈(`M5`) 주의사항
1. **외부 패키지 무의존성(Workers 번들 경량화)**:
   - `xlsx` 등 런타임 npm 패키지 없이 ZIP EOCD(`0x06054b50`) → Central Directory(`0x02014b50`) → Local File Header(`0x04034b50`) 및 Web `DecompressionStream("deflate-raw")`로 `.xlsx`를 직접 디코딩한다.
   - `inflateRaw`는 `Promise.all([writePromise, readPromise])` 구조로 `writer`/`reader` 동시 오류 시 미처리 거부를 방지하고 `UnsupportedFileError`로 변환한다.
2. **빈 서식 셀 제외 및 시트 폭 산정**:
   - `<c r="..." s="..."/>`처럼 `<v>`/`<is>`가 없는 빈 서식 셀을 row 배열에 넣지 않아 불필요한 trailing 열 팽창을 막고, `maxCols = Math.max(row0.length, row1.length)` 기준으로 `attendance_sample.xlsx`의 54열(값 열 52개)을 정확히 집계한다.
3. **`M5`(`/api/upload`, `/api/members/demographics-batch`) 연동 주의사항**:
   - `MAX_UPLOAD_BYTES` 초과 여부는 API 계층(`413 Payload Too Large`)에서 선제 검증 후 `Uint8Array`/`ArrayBuffer`를 `parseAndMerge` 또는 `parseDemographicsSheet`에 전달한다.
   - `ParsingError` 계층(`EmptyFileError`, `UnsupportedFileError`, `MissingColumnError`)을 `400 Bad Request` JSON(`{ error, code }`)으로 매핑하면 된다.
   - `parseAndMerge`는 `refYear` 미지정 시 `new Date().getFullYear()`를 사용한다.

---

## 4. 독립 테스트 및 검증 결과
- `node --test tests/parsing.test.ts`: **PASS** (5/5 테스트 통과)
  - `DB/sample_data/members_sample.xlsx` + `attendance_sample.xlsx` (`refYear: 2026`): 44명(남 22 / 여 22, 나이 27~40), 김도윤 `0.4744`, 서연우 `0.4183`(주일 `0.7692`), 조지호 `0.1683`, 전수빈 `0.0321`, 남유진 `0.1635`, 임현우 `0` 회귀 일치
  - CSV(BOM/따옴표/이스케이프/CRLF/동명이인/출석 truthy), `parseDemographicsSheet`, stored OOXML/`inlineStr`/리치텍스트/XML 엔티티 디코딩 검증 통과
  - `.pdf`, 구형 `.xls`(OLE2), 0바이트, 손상된 `PK\x03\x04`, 손상된 deflate 스트림, `성별` 누락, 헤더만 있는 빈 파일 오류 예외 검증 통과
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)

---

## 5. 관련 디버깅 로그
- 특이 런타임/빌드 버그 없음 (테스트 픽스처 내 띄어쓰기 불일치 1건 수정 후 전항목 통과).
