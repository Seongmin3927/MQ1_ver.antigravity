# 세션 인수인계 가이드 (`SESSION_HANDOFF.md`)

> 본 문서는 컨텍스트 부패(context rot)를 방지하고, 새 세션에서 **청년부 조편성 스튜디오 (Antigravity Edition)**의 새로운 기능 추가 및 디자인·UI 수정 작업을 즉시 이어가기 위한 요약 인수인계서입니다.

---

## 1. 프로젝트 기본 정보
- **작업 디렉터리**: `C:\Users\wblud\Desktop\AI agent project collection\AIFFEL_MQ1_ver.antigravity`
- **GitHub 저장소**: https://github.com/Seongmin3927/MQ1_ver.antigravity (`main` 브랜치 · Public)
- **Cloudflare Pages 공개 URL**: https://mq1-antigravity-7gj.pages.dev (`main` 브랜치 푸시 시 자동 빌드·배포)
- **Cloudflare Account ID**: `ca3ac41a90e973fb2948e431f15a6f7b` (`cloudflare_cloudflare` MCP 연동)
- **원격 Cloudflare D1**: `mq1-antigravity-db` (`database_id`: `c929702c-755e-49a4-b0bc-3889edc9132c`)
  - 현재 원격 D1 적재 상태: `members` 44명(더미데이터), `groupings` 2건(수동 조정 1건 + 2차 재편성 1건), `grouping_assignments` 88행
- **참고 원본 경로**:
  - 기존 Claude Code 버전: `C:\Users\wblud\Desktop\AIFFEL_4기\과제\AIFFEL_project4`
  - 디자인 참고 HTML: `C:\Users\wblud\Desktop\청년부_출석_조편성_대시보드_패키지\청년부_출석_조편성_대시보드.html`
- **이전(MVP 구축) 세션**: [MVP 구축 세션 (`be736014-236b-4dc0-9549-463f132e40d1`)](conversation://be736014-236b-4dc0-9549-463f132e40d1)

---

## 2. 완료된 MVP 작업 요약 (M1~M6)
`project-process-lite` 절차에 따라 MVP 구축·배포·검증을 완료했습니다.

| 모듈 | 주요 구현 및 산출물 |
| :--- | :--- |
| **M1 (스캐폴드 · D1)** | `DB/schema.sql`, `src/core/types.ts`, `functions/_middleware.ts`(보안 헤더 3종 + 비노출 JSON 500 래퍼), `functions/api/health.ts`, `tests/helpers/mock-d1.ts`(`node:sqlite`) |
| **M2 (파싱 모듈)** | `src/core/parsing.ts` — 외부 런타임 의존성 없는 순수 TypeScript ZIP + `DecompressionStream('deflate-raw')` `.xlsx` 및 RFC-4180 `.csv` 파서, 44명 더미데이터 회귀 검증 |
| **M3 (조편성 엔진)** | `src/core/grouping.ts` — Mulberry32 시드 PRNG, 적응형 재시작(8/4/2), O(1) 증분 `MeanVar` swap 로컬 탐색(성비·출석·나이 균형 + 이전 조원 중복 최소화), `scoreAssignment` |
| **M4 (D1 DB 계층)** | `src/core/db.ts` — 100% 정적 SQL + `prepare().bind(...)` 파라미터 바인딩 CRUD, `db.batch()`, `updateGroupingManual`, `buildPrevPairsFromDb` |
| **M5 (API + Tab 6 UI)** | `functions/api/*` (`/upload`, `/members*`, `/groupings*`) + `public/index.html`, `public/styles.css`, `public/app.js` (Tab 6 스튜디오 UI, 드래그 앤 드롭·카드 `<select>` 이동·인라인 조 이름 수정·`×` 제외/복원·요약표 실시간 재계산·`현재 조정 저장`·이력 관리·인원/성별나이 모달·복사/엑셀 내보내기) + `scripts/local-dev.ts` |
| **M6 (배포 · 감사 · 문서)** | GitHub 연동 Cloudflare Pages 배포(`https://mq1-antigravity-7gj.pages.dev`), 브라우저 E2E + 스크린샷 4종(`docs/screenshots/`), `final-verifier` 감사 통과, `README.md`, `DEBUG_LOG.md`, `docs/4_FINAL_CHECKLIST.md`, `retrospective.md` 완성 |

- **검증 게이트 현황**:
  - `npm run typecheck`: 통과 (exit code 0)
  - `npm test`: 통과 (`node --test tests/*.test.ts`, 24/24 passed across 4 suites)
  - `npm run build:functions`: 통과 (`.wrangler/build/index.js` + `_routes.json`)

---

## 3. 향후 기능 · 디자인 · UI 수정 시 핵심 파일 맵
- **UI 레이아웃 / 모달 HTML**: [`public/index.html`](../../public/index.html)
- **커스텀 스타일 / 조 팔레트 / 반응형 CSS**: [`public/styles.css`](../../public/styles.css)
- **프론트엔드 상태 관리 · 드래그 앤 드롭 · 요약표 실시간 계산 · API 연동**: [`public/app.js`](../../public/app.js)
- **API 엔드포인트**: `functions/api/_utils.ts`, `upload.ts`, `members.ts`, `members/[id].ts`, `members/demographics-batch.ts`, `groupings.ts`, `groupings/latest.ts`, `groupings/auto.ts`, `groupings/[id].ts`
- **도메인 핵심 로직**: [`src/core/types.ts`](../../src/core/types.ts), [`src/core/parsing.ts`](../../src/core/parsing.ts), [`src/core/grouping.ts`](../../src/core/grouping.ts), [`src/core/db.ts`](../../src/core/db.ts)
- **로컬 개발 서버 (`node:sqlite` + 정적 + Functions 통합)**: [`scripts/local-dev.ts`](../../scripts/local-dev.ts) (`npm run dev:local`)
- **회귀·통합 테스트**: [`tests/api.test.ts`](../../tests/api.test.ts), [`tests/db.test.ts`](../../tests/db.test.ts), [`tests/grouping.test.ts`](../../tests/grouping.test.ts), [`tests/parsing.test.ts`](../../tests/parsing.test.ts), [`tests/health.test.ts`](../../tests/health.test.ts)

---

## 4. 필수 준수 규칙 및 호스트 환경 제약사항
1. **기본 규율 (`GEMINI.md` 및 보안 기준)**:
   - 모든 D1 SQL은 반드시 `prepare(...).bind(...)` 파라미터 바인딩만 사용 (문자열 보간 금지).
   - `public/app.js`에서 DOM 렌더링 시 모든 사용자/DB 문자열은 `escapeHtml(...)` 이스케이프 필수.
   - 비밀 키·API 토큰·`INITIAL_DATASET` 실명 데이터 커밋/노출 금지 (더미 44명 구조 유지).
   - 로그인 기능은 MVP 보안 기준선(자체 미검증 로그인 미구현)으로 제외된 상태이며, 새 기능 추가 시에도 사용자 승인 없이 무단 변경하지 않음.
2. **디버깅 로그 누적 의무 (요구사항 6)**:
   - 오류 발생·디버깅 시 반드시 `docs/DEBUG_LOG.md`에 **`[DBG-005]`부터 `발견 · 원인 파악 · 해결`** 형식으로 기록하고, 프로젝트 루트 `DEBUG_LOG.md`에도 동일하게 동기화할 것.
3. **Windows 호스트 실행 제약 (`[DBG-002]`)**:
   - Windows Application Control 정책이 미서명 `workerd.exe`와 `rollup` 네이티브 바이너리를 차단하므로 **`wrangler pages dev`, `wrangler d1 execute --local`, `vitest` 실행 금지**.
   - 대신 서명된 Node v26 기반 **`npm run typecheck`**, **`npm test`**, **`npm run build:functions`**, **`npm run dev:local`** 을 사용할 것.
4. **Cloudflare Pages 배포 및 D1 조작 (`[DBG-004]`)**:
   - MCP Direct Upload로 대용량 base64 문자열을 인라인 전송하지 말 것(HTTP 500 `1101` / 전사 변형 위험).
   - 배포는 **`git push origin main`**으로 Cloudflare Pages GitHub 자동 배포를 트리거하고, 원격 D1 조회·스킨 변경은 `cloudflare_cloudflare:d1_studio` MCP 도구를 사용할 것.
