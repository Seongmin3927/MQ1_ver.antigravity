# 세션 인수인계 가이드 (`SESSION_HANDOFF.md`)

> 본 문서는 컨텍스트 부패(context rot)를 방지하고, 새 세션에서 **청년부 조편성 스튜디오 (Antigravity Edition)**의 새로운 기능 추가 및 디자인·UI 수정 작업을 즉시 이어가기 위한 요약 인수인계서입니다.

---

## 1. 프로젝트 기본 정보
- **작업 디렉터리**: `C:\Users\wblud\Desktop\AI agent project collection\AIFFEL_MQ1_ver.antigravity`
- **GitHub 저장소**: https://github.com/Seongmin3927/MQ1_ver.antigravity (`main` 브랜치 · Public)
- **Cloudflare Pages 공개 URL**: https://mq1-antigravity-7gj.pages.dev (`main` 브랜치 푸시 시 자동 빌드·배포)
- **Cloudflare Account ID**: `ca3ac41a90e973fb2948e431f15a6f7b` (`cloudflare_cloudflare` MCP 연동)
- **원격 Cloudflare D1**: `mq1-antigravity-db` (`database_id`: `c929702c-755e-49a4-b0bc-3889edc9132c`)
  - 최신 `/api/health` 확인 기준: `{"ok":true,"db":"connected","memberCount":83}`
- **참고 원본 경로**:
  - 기존 Claude Code 버전: `C:\Users\wblud\Desktop\AIFFEL_4기\과제\AIFFEL_project4`
  - 디자인 참고 HTML: `C:\Users\wblud\Desktop\청년부_출석_조편성_대시보드_패키지\청년부_출석_조편성_대시보드.html`
- **이전 세션 링크**:
  - [MVP 구축 세션 (`be736014-236b-4dc0-9549-463f132e40d1`)](conversation://be736014-236b-4dc0-9549-463f132e40d1)
  - [기능 확장 및 UI·통계 보정 세션 (`96554407-5eb9-45b9-85d6-c9f20da4396c`)](conversation://96554407-5eb9-45b9-85d6-c9f20da4396c)
- **최신 배포 커밋 기준**: `295150e` (본 문서 업데이트 커밋 직전 기준)

---

## 2. 완료된 작업 요약 (MVP + 2차 기능 확장·UI·통계 보정)

### MVP 구축 (M1~M6)
`project-process-lite` 절차에 따라 MVP 구축·배포·검증을 완료했습니다.

| 모듈 | 주요 구현 및 산출물 |
| :--- | :--- |
| **M1 (스캐폴드 · D1)** | `DB/schema.sql`, `src/core/types.ts`, `functions/_middleware.ts`(보안 헤더 3종 + 비노출 JSON 500 래퍼), `functions/api/health.ts`, `tests/helpers/mock-d1.ts`(`node:sqlite`) |
| **M2 (파싱 모듈)** | `src/core/parsing.ts` — 외부 런타임 의존성 없는 순수 TypeScript ZIP + `DecompressionStream('deflate-raw')` `.xlsx` 및 RFC-4180 `.csv` 파서, 44명 더미데이터 회귀 검증 |
| **M3 (조편성 엔진)** | `src/core/grouping.ts` — Mulberry32 시드 PRNG, 적응형 재시작(8/4/2), O(1) 증분 `MeanVar` swap 로컬 탐색(성비·출석·나이 균형 + 이전 조원 중복 최소화), `scoreAssignment` |
| **M4 (D1 DB 계층)** | `src/core/db.ts` — 100% 정적 SQL + `prepare().bind(...)` 파라미터 바인딩 CRUD, `db.batch()`, `updateGroupingManual`, `buildPrevPairsFromDb` |
| **M5 (API + Tab 6 UI)** | `functions/api/*` (`/upload`, `/members*`, `/groupings*`) + `public/index.html`, `public/styles.css`, `public/app.js` (Tab 6 스튜디오 UI, 드래그 앤 드롭·카드 `<select>` 이동·인라인 조 이름 수정·`×` 제외/복원·요약표 실시간 재계산·`현재 조정 저장`·이력 관리·인원/성별나이 모달·복사/엑셀 내보내기) + `scripts/local-dev.ts` |
| **M6 (배포 · 감사 · 문서)** | GitHub 연동 Cloudflare Pages 배포(`https://mq1-antigravity-7gj.pages.dev`), 브라우저 E2E + 스크린샷 4종(`docs/screenshots/`), `final-verifier` 감사 통과, `README.md`, `DEBUG_LOG.md`, `docs/4_FINAL_CHECKLIST.md`, `retrospective.md` 완성 |

### 2차 기능 확장 · UI 개선 · 통계 보정 (커밋별 요약)
| 커밋 | 주요 내용 |
| :--- | :--- |
| **`7b74e0c`** | • **우측 슬라이드 스튜디오 설정 드로어** (모든 설정은 대표 아코디언 버튼 클릭 시 세부 항목 표시)<br>• **조 편성 블록 락(Lock)** — 헤더 색 명도 대응 단색 선형 자물쇠 SVG, 재편성 시 잠긴 조 고정, 조 이름 수정 잠금<br>• **Google 스프레드시트(Apps Script) 연동 불러오기** (`POST /api/integrations/apps-script`, 출석부/인적사항 동시 체크박스, `?` 양식 안내 및 `Code.gs` 배포방법 인터랙티브 시각 가이드 + 전체화면 라이트박스)<br>• **전체/부분 폰트 크기 조절 바** (조편성 보드·이름·수치·조이름·제목 등 하위 영역별 조절)<br>• **조장 설정** (`members.can_lead`, 조장 가능 인원 강조, 한 조 1명 조장 선택·최상단 자동 배치·이동 시 자동 해제·절제된 테두리 디자인)<br>• **조 헤더 색 테마 매칭** 및 **조편성 현황 PNG 이미지 다운로드** (`이미지로 다운`, 조 이름·조원 이름만 포함) |
| **`6d318fe`** | 모바일·태블릿 반응형 QA 및 UI 다듬기 (모달 줄바꿈, 툴팁 테이블, 태블릿 카드 배지) |
| **`985aa5b` & `295150e`** | 1. **전체 초기화 버튼 (`#btnResetAllData`)** — 메인 화면 `"엑셀 저장"` 옆 `"초기화"` 버튼(`rotate-ccw` 단색 아이콘), `POST /api/reset`로 D1 `grouping_assignments`/`groupings`/`members` + `localStorage` + 클라이언트 상태 완전 초기화<br>2. **인적사항 모달 삭제 버튼 (`#btnClearDemoData`)** — `#demoModal`("성별 · 나이(출생연도) 입력 및 엑셀 업로드") 툴바 우측 끝(`ml-auto`) `"삭제"` 버튼 (명단·출석률 유지, 성별·나이·조장 가능 데이터만 초기화)<br>3. **출석률 산정 및 조편성 가중치 보정** — 미진행 모임 열(`trues === 0`) 및 요약 열/시트 제외, 모임별 출석률 동일 가중 평균(샘플 `김도윤` `0.7096` 상 / `서연우` `0.7123` 상), `DEFAULT_WEIGHTS = { size: 100.0, att: 0.25, tier: 18.0, gender: 28.0, age: 4.5, prev: 1.4 }`, 요약표 헤더 `평균 출석점수 (출석률)` |

### 최신 검증 게이트 현황
- `npm run typecheck`: 통과 (exit code 0)
- `npm test`: 통과 (`node --test tests/*.test.ts`, **32/32 passed across 5 suites**)
- `npm run build:functions`: 통과 (`Compiled Worker successfully`)
- 프로덕션 확인 (`https://mq1-antigravity-7gj.pages.dev`): `/api/health` 200 OK (`memberCount: 83`), `/`, `/app.js` 최신 커밋(`295150e`) 반영 확인

---

## 3. 향후 기능 · 디자인 · UI 수정 시 핵심 파일 맵
- **UI 레이아웃 / 모달 / 설정 드로어 HTML**: [`public/index.html`](../../public/index.html)
- **커스텀 스타일 / 조 팔레트 / 반응형 CSS**: [`public/styles.css`](../../public/styles.css)
- **프론트엔드 상태 관리 · 드래그 앤 드롭 · 시각 가이드 · 이미지 다운로드 · API 연동**: [`public/app.js`](../../public/app.js)
- **API 엔드포인트**:
  - `functions/api/_utils.ts`, `health.ts`, `upload.ts`, `reset.ts`
  - `functions/api/members.ts`, `members/[id].ts`, `members/demographics-batch.ts`
  - `functions/api/groupings.ts`, `groupings/latest.ts`, `groupings/auto.ts`, `groupings/[id].ts`
  - `functions/api/integrations/apps-script.ts`
- **도메인 핵심 로직**: [`src/core/types.ts`](../../src/core/types.ts), [`src/core/parsing.ts`](../../src/core/parsing.ts), [`src/core/grouping.ts`](../../src/core/grouping.ts), [`src/core/db.ts`](../../src/core/db.ts), [`src/core/apps-script.ts`](../../src/core/apps-script.ts)
- **DB 스키마**: [`DB/schema.sql`](../../DB/schema.sql) (`members.can_lead` 포함)
- **로컬 개발 서버 (`node:sqlite` + 정적 + Functions 통합)**: [`scripts/local-dev.ts`](../../scripts/local-dev.ts) (`npm run dev:local`)
- **회귀·통합 테스트**: [`tests/api.test.ts`](../../tests/api.test.ts), [`tests/apps-script.test.ts`](../../tests/apps-script.test.ts), [`tests/db.test.ts`](../../tests/db.test.ts), [`tests/grouping.test.ts`](../../tests/grouping.test.ts), [`tests/parsing.test.ts`](../../tests/parsing.test.ts), [`tests/health.test.ts`](../../tests/health.test.ts)

---

## 4. 필수 준수 규칙, 호스트 환경 제약사항 및 사용자 선호 스타일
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
   - 배포는 **`git push origin main`**으로 Cloudflare Pages GitHub 자동 배포를 트리거하고, 원격 D1 조회·스키마 변경은 `cloudflare_cloudflare:d1_studio` MCP 도구를 사용할 것.
5. **사용자 작업 방식 · 디자인 선호**:
   - 새 기능/UI 수정은 로컬(`npm run dev:local`)에서 확인·승인 후 커밋/푸시/배포를 진행할 것.
   - 아이콘은 화려한 컬러 이모지 대신 단순한 단색 선형 아이콘(Lucide 등)을 선호함.
   - 설정 드로어 항목은 대표 아코디언 버튼을 클릭해야 세부 설정이 펼쳐지는 구조를 유지할 것.
   - 조장 표시는 왕관/별 이모지·그라데이션·네온 없이 절제된 테두리 두께를 유지할 것.
