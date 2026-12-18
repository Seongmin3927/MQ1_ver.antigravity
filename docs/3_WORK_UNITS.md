# 3. 단위 작업 명세서 (Work Units)

> 청년부 조편성 스튜디오 (Antigravity Edition · MVP) · 관련: [2_TECH_SPEC.md](2_TECH_SPEC.md)

## 실행 원칙
- 각 모듈(`M1`~`M6`)은 메인 오케스트레이터가 격리된 서브에이전트(또는 순차/병렬 워커)에 위임해 구현한다.
- 모든 모듈은 완료 직후 **독립 테스트**를 통과해야 한다(미구현 의존 영역은 목업 데이터 사용).
- 오류 디버깅 시 반드시 `docs/DEBUG_LOG.md`에 **발견 · 원인 파악 · 해결** 3요소를 즉시 누적 기록한다. (병렬 워커인 경우 반환 보고서에 포함해 메인 오케스트레이터가 일괄 병합 기록한다.)
- 모듈 완료 시 `docs/handoffs/M{n}_summary.md`를 작성하고, 검증 게이트 통과 후 Git 커밋 체크포인트(`feat(M{n}): ...`)를 남긴다.

## 의존성 및 병렬화 맵
```
M1 (기반 스캐폴드 · D1 스키마 · 헬스체크)
 ├─► M2 (파싱 모듈: src/core/parsing.ts)         ┐
 ├─► M3 (조편성 엔진: src/core/grouping.ts)      ├─► M5 (Pages Functions API + Tab 6 스튜디오 UI 통합) ─► M6 (Cloudflare Pages + 원격 D1 배포 · 최종 감사)
 └─► M4 (D1 DB 계층: src/core/db.ts)             ┘
```
- `M2`, `M3`, `M4`는 수정 파일 경로가 겹치지 않으므로 **병렬 실행 가능**하다.

---

## 진행 상태표
| ID | 모듈 | 선행 | 실행 모드 | 수정 허용 경로 | 독립 테스트 수단 | 상태 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| M1 | 기반 스캐폴드 · D1 스키마 · 헬스체크 | - | 순차 워커 | `package.json`, `tsconfig.json`, `wrangler.jsonc`, `DB/schema.sql`, `src/core/types.ts`, `functions/_middleware.ts`, `functions/api/health.ts`, `public/index.html`, `tests/helpers/mock-d1.ts`, `tests/health.test.ts` | `npm run typecheck`, `npm test`, `npm run build:functions` | ☑ 완료 (2026-12-18) |
| M2 | 파싱 모듈 (`.xlsx`/`.csv` → 정규화 레코드) | M1 | 병렬 워커 | `src/core/parsing.ts`, `tests/parsing.test.ts` | `node --test tests/parsing.test.ts` + `DB/sample_data/` 44명 회귀 검증 | ☑ 완료 (2026-12-18) |
| M3 | 조편성 엔진 (다기준 균형 + 이전쌍 최소화) | M1 | 병렬 워커 | `src/core/grouping.ts`, `tests/grouping.test.ts` | `node --test tests/grouping.test.ts` + 목업 44명 편차·중복 감소 검증 | ☑ 완료 (2026-12-18) |
| M4 | D1 DB 계층 (리포지토리 + 파라미터 바인딩) | M1 | 병렬 워커 | `src/core/db.ts`, `tests/db.test.ts` | `node --test tests/db.test.ts` (`node:sqlite` Mock D1 CRUD 검증) | ☑ 완료 (2026-12-18) |
| M5 | Pages Functions API + Tab 6 스튜디오 UI 통합 | M2~M4 | 순차 워커 | `functions/api/**`, `public/**`, `scripts/local-dev.ts`, `tests/api.test.ts` | `npm test` 전체 + `scripts/local-dev.ts` 로컬 HTTP E2E + `build:functions` | ☑ 완료 (2026-12-18) |
| M6 | Cloudflare Pages + 원격 D1 배포 · 최종 감사 · 문서화 | M5 | 순차 + 검증 서브에이전트 | `wrangler.jsonc`, `README.md`, `DEBUG_LOG.md`, `retrospective.md`, `docs/4_FINAL_CHECKLIST.md` | 공개 `.pages.dev` URL 전 과정 E2E + `4_FINAL_CHECKLIST.md` 감사 | ☑ 완료 (2026-12-18) |

---

### M1: 기반 스캐폴드 · D1 스키마 · 헬스체크
- **목표**: TypeScript + Vitest + Wrangler Pages + D1 로컬 개발 토대 구축 및 스키마 확정.
- **선행 조건**: Phase II 계획 문서 완료.
- **실행 모드**: 순차 워커 (수정 대상: `package.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `DB/schema.sql`, `src/core/types.ts`, `functions/_middleware.ts`, `functions/api/health.ts`, `public/index.html`)
- **참고 문서**: `docs/2_TECH_SPEC.md` (§2.2, §2.3, §2.4)
- **구현 항목**:
  - [x] `package.json` 초기화 및 `npm install` (`node --test` 기반 테스트 스크립트 + `build:functions` 포함)
  - [x] `tsconfig.json`, `wrangler.jsonc` (`pages_build_output_dir: "./public"`, `compatibility_date: "2026-12-18"`, D1 바인딩 `DB`) 작성
  - [x] `DB/schema.sql` 작성 (`members`, `groupings`, `grouping_assignments` + 인덱스)
  - [x] `src/core/types.ts` 공통 타입 정의
  - [x] `functions/_middleware.ts`(보안 헤더 + JSON 에러 래퍼) 및 `functions/api/health.ts` 작성
  - [x] `tests/helpers/mock-d1.ts`(`node:sqlite` D1 테스트 하니스) 및 `tests/health.test.ts` 작성
  - [x] `public/index.html` 최소 플레이스홀더 작성
- **독립 테스트 및 완료 기준**:
  - [x] `npm run typecheck` (`tsc --noEmit`) 통과
  - [x] `npm test` (`node --test tests/health.test.ts`) 통과
  - [x] `npm run build:functions` (`wrangler pages functions build`) 통과 (`_worker.js` 생성)

---

### M2: 파싱 모듈 (`src/core/parsing.ts`)
- **목표**: `.xlsx`/`.csv` 인적사항 + 멀티헤더 분기별 출석부 파일을 읽어 이름 기준으로 병합하고 출석률을 산출하는 순수 함수 모듈 구현.
- **선행 조건**: `M1` 완료 및 `docs/handoffs/M1_summary.md` 확인
- **실행 모드**: 병렬 워커 (수정 대상: `src/core/parsing.ts`, `tests/parsing.test.ts`)
- **참고 문서**: `docs/2_TECH_SPEC.md` (§2.6-A)
- **구현 항목**:
  - [x] 전용 오류 클래스 4종 (`ParsingError`, `UnsupportedFileError`, `MissingColumnError`, `EmptyFileError`)
  - [x] 매직바이트 판별 (`PK\x03\x04` → xlsx, OLE2 `\xd0\xcf\x11\xe0` → 구형 `.xls` 거부, 확장자 검증)
  - [x] `parseMembers(bytes, filename?, refYear?)`: 별칭 매칭, 성별(`M`/`F`/`null`), 나이/출생연도(`>=1900` 분기), 기존조 추출, 이름 공백 정규화
  - [x] `parseAttendance(bytes, filename?, meetingLabel?)`: 4분기 멀티헤더(행0=날짜, 행1=모임라벨, 열0=조, 열1=이름, 열2~=bool/truthy), 명단 존재 시트 합산 분모 처리
  - [x] `parseAndMerge(...)`: `attendance_rate`(전체 모임) 및 `sunday_rate`(주일예배) 동시 산출
- **독립 테스트 및 완료 기준**:
  - [x] `node --test tests/parsing.test.ts` 통과
  - [x] `DB/sample_data/members_sample.xlsx` + `attendance_sample.xlsx` 입력 시 44명, 남 22/여 22, 김도윤 `0.4744`, 서연우 `0.4183`, 조지호 `0.1683`, 전수빈 `0.0321`, 남유진 `0.1635`, 임현우 `0.0` 회귀 일치
  - [x] 구형 `.xls`, `.pdf`, 빈 파일, 깨진 xlsx, 필수 컬럼 누락 파일에서 각각 기대 예외 발생 확인

---

### M3: 조편성 엔진 (`src/core/grouping.ts`)
- **목표**: 성비·출석률·나이 균형 + 이전 조원 중복 최소화 휴리스틱 조편성 엔진 및 수동 조정 후 재평가 함수 구현.
- **선행 조건**: `M1` 완료 및 `docs/handoffs/M1_summary.md` 확인
- **실행 모드**: 병렬 워커 (수정 대상: `src/core/grouping.ts`, `tests/grouping.test.ts`)
- **참고 문서**: `docs/2_TECH_SPEC.md` (§2.6-B)
- **구현 항목**:
  - [x] `DEFAULT_WEIGHTS`, `buildPrevPairs(members)`, `scoreAssignment(members, assignment, k, options)`
  - [x] `assignGroups(members, k, options)`: 결정적 시드 PRNG(Mulberry32), 적응형 재시작(8/4/2), O(1) 증분 `MeanVar` swap 로컬 탐색, 조별 통계 `stats[]` 산출
  - [x] `gender`/`age`/`attendance_rate` null 방어 및 `prevPairs` 빈 집합일 때 `w_prev=0` 처리
  - [x] `k` 유효성 검증 (`k < 1`, 비정수, `k > members.length`, `members.length === 0` 시 `Error`)
- **독립 테스트 및 완료 기준**:
  - [x] `node --test tests/grouping.test.ts` 통과
  - [x] 동일 `seed` 재현성, 무작위 대비 비용/편차 감소, `prevPairs` 전달 시 이전 조 겹침 쌍 수 감소, null 포함 멤버 크래시 없음 검증

---

### M4: D1 DB 계층 (`src/core/db.ts`)
- **목표**: `D1Database` 바인딩 기반 파라미터 바인딩 CRUD 리포지토리 구현.
- **선행 조건**: `M1` 완료 및 `docs/handoffs/M1_summary.md` 확인
- **실행 모드**: 병렬 워커 (수정 대상: `src/core/db.ts`, `tests/db.test.ts`)
- **참고 문서**: `docs/2_TECH_SPEC.md` (§2.4, §2.5)
- **구현 항목**:
  - [x] `upsertMembers(db, records)` (이름 기준 upsert, `attendance_rate`/`sunday_rate`/`prev_group` 갱신, `batch` 트랜잭션 처리)
  - [x] `listMembers(db, includeInactive)`, `createCustomMember`, `updateMember`, `deleteMember`, `batchUpdateDemographics`
  - [x] `saveGrouping(db, payload)` (`groupings` + `grouping_assignments` 일괄 저장, `group_no=0` 제외 인원 포함)
  - [x] `updateGroupingAssignments(db, id, payload)` (수동 조정 결과·`group_names`·재계산 `score`/`params` 갱신)
  - [x] `listGroupings`, `getGrouping(db, id)`, `getLatestGrouping(db)`, `deleteGrouping(db, id)`, `buildPrevPairsFromDb(db, excludeGroupingId?)`
- **독립 테스트 및 완료 기준**:
  - [x] `node --test tests/db.test.ts` 통과 (`node:sqlite` Mock D1 활용)
  - [x] upsert 멱등성, cascade 삭제, 수동 조정 업데이트 반영, `buildPrevPairsFromDb` 정확도 검증

---

### M5: Pages Functions API + Tab 6 스튜디오 UI 통합
- **목표**: `M2`~`M4`를 Pages Functions API와 참고 HTML Tab 6(`조 편성 스튜디오`) 디자인·수동 미세 조정 UI에 통합.
- **선행 조건**: `M2`, `M3`, `M4` 완료 및 `docs/handoffs/M2_summary.md`~`M4_summary.md` 확인
- **실행 모드**: 순차 워커 (수정 대상: `functions/api/**`, `public/**`, `tests/api.test.ts`)
- **참고 문서**: `docs/1_PRD.md`, `docs/2_TECH_SPEC.md` (§2.5, §2.7)
- **구현 항목**:
  - [x] Pages Functions 라우트 일체 구현 (`/api/upload`, `/api/members*`, `/api/groupings*`) — 용량 5MB 제한, 파라미터/입력 검증, 400/404 안전 응답
  - [x] `public/index.html`, `public/styles.css`, `public/app.js` 구현:
    - 참고 HTML 컬러/타이포/카드/테이블 스타일 그대로 반영
    - **차트 제외, Tab 1~5/Apps Script/JSON 백업/로그인 제외**
    - 파일 업로드 모달/패널 + 이력 선택기 + Tab 6 스튜디오(새 조 개수, 출석 기준, 인라인 인원 추가, 포함·제외 모달, 성별·나이/엑셀 모달, 자동 조 편성, 현재 조정 저장, 복사/엑셀 저장, 전체 너비 균형 요약표, 드래그 앤 드롭 보드, 카드 `<select>` 조 이동, 조 이름 인라인 수정, 제외 드롭존/트레이)
- **독립 테스트 및 완료 기준**:
  - [x] `npm test` 전체(24/24) 통과
  - [x] `scripts/local-dev.ts` 로컬 E2E 및 라이브 Pages E2E 완주: 더미 `.xlsx` 2종 업로드 → 44명 D1 저장 → 자동 조편성 → 드래그/셀렉트로 수동 조정 시 요약표 즉시 갱신 → `현재 조정 저장` 클릭 → 새로고침 후 복원 확인 → 2차 자동 조편성 시 이전 조 중복 최소화 확인 → 비정상 입력(`k=0`, 잘못된 확장자 등) 400 방어 확인

---

### M6: Cloudflare Pages + 원격 D1 배포 · 최종 감사 · 문서화
- **목표**: 원격 D1 생성·스키마 적용, Cloudflare Pages 공개 배포, 최종 체크리스트 감사, 루트 `README.md`·`DEBUG_LOG.md`·`retrospective.md` 완성.
- **선행 조건**: `M5` 완료 및 `docs/handoffs/M5_summary.md` 확인
- **실행 모드**: 순차 워커 + 별도 읽기/실행 검증 서브에이전트
- **참고 문서**: `docs/4_FINAL_CHECKLIST.md`, `docs/DEBUG_LOG.md`
- **구현 항목**:
  - [x] 원격 D1 생성 (`mq1-antigravity-db`, `c929702c-755e-49a4-b0bc-3889edc9132c`) 및 `DB/schema.sql` 적용 (`cloudflare_cloudflare` MCP)
  - [x] Cloudflare Pages GitHub 연동 프로젝트 생성 및 공개 배포 (`https://mq1-antigravity-7gj.pages.dev`)
  - [x] 공개 URL 라이브 E2E 검증 (더미 `.xlsx` 2종 업로드 → 조편성 → 수동 조정 저장 → 새로고침 → 재편성)
  - [x] 검증 서브에이전트(`final-verifier`)로 `docs/4_FINAL_CHECKLIST.md` 전 항목 감사
  - [x] 요구사항 6: `docs/DEBUG_LOG.md` 내용을 프로젝트 루트 `DEBUG_LOG.md`로도 별도 저장
  - [x] 루트 `README.md`(배포 URL, APP 소개, APP 사용 방법+화면 캡처, 폴더 구조) 및 `retrospective.md`(사용자 직접 작성용 회고 질문 템플릿) 작성
- **독립 테스트 및 완료 기준**:
  - [x] 공개 `https://mq1-antigravity-7gj.pages.dev` URL에서 Happy Path + 비정상 입력 방어 확인
  - [x] `docs/4_FINAL_CHECKLIST.md` MVP 판정 기준 전 항목 통과
