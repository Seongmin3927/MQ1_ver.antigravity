# 4. 최종 프로젝트 체크리스트 (Final Checklist)

> 청년부 조편성 스튜디오 (Antigravity Edition · MVP)
> 최종 수정: 2026-12-18 · 관련: [1_PRD.md](1_PRD.md) · [3_WORK_UNITS.md](3_WORK_UNITS.md)

---

## A. 핵심 기능 정상 동작 (PRD FR 대응 · Happy Path)
- [x] `.xlsx` 더미데이터 2종(`members_sample.xlsx`, `attendance_sample.xlsx`) 업로드 시 이름 키 병합(44명) 및 출석률 산출 성공 (FR-1, FR-2) — *단위/회귀(`tests/parsing.test.ts`), API 통합(`tests/api.test.ts`) 및 라이브 URL E2E 확인*
- [x] `.csv` 파일 업로드 파싱 지원 (FR-1) — *`tests/parsing.test.ts` BOM/따옴표/CRLF/이스케이프 검증 통과*
- [x] 업로드된 44명 명단 및 출석률·성별·나이·기존조가 Cloudflare D1 `members` 테이블에 저장·조회됨 (FR-3) — *원격 D1 `members` 44행 확인*
- [x] 조 개수 지정 후 자동 조편성 실행 시 성비·출석률·나이 균형 + 이전 조원 중복 최소화가 반영되어 D1에 저장됨 (FR-4, FR-5) — *6개 조 자동 편성 HTTP 201 확인*
- [x] 재편성 실행 시 직전 저장된 조편성을 "이전 조"로 참조해 중복 쌍이 최소화됨 (FR-5) — *라이브 2회차 편성 시 기존 조 겹침 쌍 `20쌍 → 7쌍` 감소 확인*
- [x] `새 조별 균형 요약표`에 조 이름·인원수·평균 출석점수/출석률·성비·평균 나이·기존 조 겹침 쌍 수가 정확히 표시됨 (FR-6) — *`docs/screenshots/02_studio_main.png` 확인*
- [x] **수동 미세 조정 (요구사항 5)**: 카드 드래그 앤 드롭, 카드 우측 `<select>` 이동, 조 이름 인라인 수정, `×` 제외 및 제외 트레이 복원 시 요약표와 조 헤더 통계가 즉시 갱신됨 (FR-7) — *브라우저 E2E(`1조 (수정)`, `강하은` 이동, `권지훈` 제외) 및 요약표 즉시 재계산 확인*
- [x] `현재 조정 저장` 실행 후 브라우저 새로고침 시 수동 조정된 조 배정·조 이름·제외 상태가 D1에서 그대로 복원됨 (FR-8) — *`PUT /api/groupings/:id` HTTP 200 후 새로고침 복원 확인(`docs/screenshots/03_manual_tuned.png`)*
- [x] 인라인 `인원 추가` 및 `포함·제외 인원` 모달(일괄 포함/0% 제외/해제/검색/신규 추가·삭제)이 동작하고 D1에 반영됨 (FR-9) — *`tests/api.test.ts` 및 `tests/db.test.ts` CRUD 통과*
- [x] `성별·나이 입력 / 엑셀` 모달(개별 토글/입력, 양식 다운로드, 일괄 업로드)이 동작하고 D1에 반영됨 (FR-10) — *라이브 모달 44/44명 렌더링(`docs/screenshots/04_modal_view.png`) 및 배치 API 테스트 통과*
- [x] `편성 복사`(클립보드), `엑셀 저장`(`.xlsx`), 저장된 편성 이력 조회/불러오기/삭제 동작 (FR-11) — *라이브 이력 2건 선택기 및 API CRUD 확인*

---

## B. 비정상·예외 입력 및 API 접근 방어 (Edge & Negative Cases)
- [x] 허용되지 않은 확장자(`.pdf`, `.exe`, `.png` 등) 업로드 시 저장 전 HTTP `400` + 명확한 한국어 안내 반환 — *라이브 `POST /api/upload` `.pdf` → HTTP 400 `UnsupportedFileError` 및 `tests/parsing.test.ts` 확인*
- [x] 구형 `.xls`(OLE2 매직바이트) 업로드 시 저장 전 HTTP `400` 안내 반환 — *`tests/parsing.test.ts` 및 `tests/api.test.ts` 통과*
- [x] 0바이트 빈 파일, 깨진 `.xlsx`, 필수 컬럼(`이름`/`성별`/`나이_또는_출생연도`) 누락 시 저장 전 HTTP `400` 안내 반환 (기존 D1 데이터 미손상) — *`tests/parsing.test.ts` 및 `tests/api.test.ts` 통과*
- [x] 5MB 초과 파일 업로드 시 HTTP `413` 또는 `400` 선제 차단 — *`functions/api/upload.ts` `MAX_UPLOAD_BYTES` 검사 구현*
- [x] 조 개수 `0`, 음수, 비정수, 공백, 인원수 초과(`k > n`) 입력 시 크래시 없이 HTTP `400` 안내 반환 — *라이브 `POST /api/groupings/auto` `num_groups: 0` → HTTP 400 `INVALID_NUM_GROUPS` 및 `tests/grouping.test.ts` 통과*
- [x] 존재하지 않는 `grouping_id` / `member_id`로 `GET`/`PATCH`/`PUT`/`DELETE` 요청 시 HTTP `404` 안전 응답 반환 (500 아님) — *라이브 `GET /api/groupings/nonexistent-id-check` → HTTP 404 `NOT_FOUND` 및 `tests/api.test.ts` 통과*
- [x] 손상된 JSON 본문, 빈 이름 신규 추가, 중복 이름 추가 요청 시 HTTP `400`/`409` 안전 응답 반환 — *라이브 `POST /api/members` `{"name":""}` → HTTP 400 `VALIDATION_ERROR` 및 `tests/api.test.ts` 통과*
- [x] `gender=null` 또는 `age=null` 또는 `attendance_rate=0` 멤버가 포함되어도 엔진·요약표·모달이 죽지 않고 `-` 또는 `미`로 안전 표시 — *`tests/grouping.test.ts` null 방어 테스트 통과*

---

## C. 보안 필수 점검 (MVP 비인증 기준선)
- [x] **로그인 미구현 사유 준수**: Cloudflare 단독 환경에서 `security-checklist.md` §2의 검증된 이메일/비밀번호 인증 및 RLS 기준 미충족으로 요구사항 1에 따라 로그인 미구현 확인 — *`final-verifier` 감사 통과*
- [x] 비밀 키·API 토큰·`.dev.vars`·개인정보가 프론트엔드(`public/`), Git 저장소(`git ls-files`), `docs/DEBUG_LOG.md`, 루트 `DEBUG_LOG.md`에 노출되지 않음 — *`final-verifier` 감사 통과*
- [x] 모든 D1 SQL 쿼리가 `prepare(...).bind(...)` 파라미터 바인딩을 사용함 (문자열 보간 SQL 0건) — *`src/core/db.ts`, `functions/api/` 전수 점검 통과*
- [x] 업로드 파일 확장자·매직바이트·용량(5MB)·스키마 검증이 DB 저장 전에 수행됨 — *`functions/api/upload.ts`, `src/core/parsing.ts` 확인*
- [x] 개인정보(이름·성별·나이)가 URL 쿼리스트링이나 서버 콘솔 로그에 남지 않음 — *`console.*` 0건 및 API 쿼리 점검 통과*
- [x] `_middleware.ts` 보안 응답 헤더(`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) 적용 및 배포 환경 HTTPS 동작 — *라이브 HTTPS 응답 헤더 3종 실측 확인*
- [x] 처리되지 않은 예외 스택트레이스가 클라이언트 응답에 노출되지 않음 — *`tests/health.test.ts` 및 `_middleware.ts` 검증 통과*

---

## D. 디자인 및 범위 준수 (요구사항 2, 3, 7)
- [x] Tab 6(`조 편성 스튜디오`) 컬러(`#2F618C`, `#254E73`, `#F4F7FA`, `#ECF4FA`, `GROUP_PALETTE`), 카드/보드 레이아웃, 모달 스타일이 참고 HTML과 일관됨 — *`docs/screenshots/01`~`04` 시각 점검 확인*
- [x] **미구현 대상 준수**: `편성 조별 균형 지표` Chart.js 막대 차트 미포함 (요약표 전체 폭 배치) — *`canvasCount: 0` 및 정적 코드 점검 확인*
- [x] **미구현 대상 준수**: 참고 HTML의 Tab 1~5, 개인 상세 모달, Apps Script(`Code.gs`) 모달, 요약 CSV, JSON 백업/복원 미구현 — *`final-verifier` 정적 코드 점검 통과*
- [x] **더미데이터 보호**: 참고 HTML 내 `INITIAL_DATASET` 실명 데이터가 아닌 `DB/sample_data/` 더미 44명 구조만 사용 — *정적 코드 및 D1 44명 확인*

---

## E. Cloudflare Pages + 원격 D1 배포 검증
- [x] `DB/schema.sql`이 로컬(`node:sqlite` Mock D1, `[DBG-002]` 사유)과 원격 D1(`mq1-antigravity-db`, `c929702c-755e-49a4-b0bc-3889edc9132c`) 모두에 오류 없이 적용됨
- [x] Cloudflare Pages 공개 URL(`https://mq1-antigravity-7gj.pages.dev`)에서 `/api/health` HTTP 200 확인 (`{"ok":true,"db":"connected","memberCount":44}`)
- [x] 공개 URL에서 더미 `.xlsx` 업로드 → 자동 편성 → 수동 조정 저장 → 새로고침 복원 → 재편성 E2E 완주 및 원격 D1(`members: 44`, `groupings: 2`, `grouping_assignments: 88`) 확인

---

## F. 운영 전환 전 보류 항목 확인 (Post-MVP 메모 — 의도적 보류)
- [ ] 실사용자 다중 교회/팀 공개 전환 시: 검증된 외부 인증 서비스(Supabase Auth 또는 Cloudflare Access) + 사용자/조직별 데이터 격리 정책 도입
- [ ] 실사용 전환 시: Cloudflare Turnstile(봇 방어) + Rate Limiting 적용
- [ ] 실사용 전환 시: D1 백업/복구(Time Travel) 절차, 에러 모니터링, 개인정보 보관·파기 정책 수립
- [ ] 무료 티어 한계(Cloudflare D1 일일 읽기/쓰기 한도, Pages Functions 일일 10만 요청 한도) 검토 및 유료 전환 기준 기록

---

## G. 문서 · 디버깅 로그 · 마무리 산출물
- [x] `docs/` 5종 문서 + `GEMINI.md` + `docs/handoffs/M1_summary.md`~`M6_summary.md` 최신화
- [x] 오류 발생 시마다 `docs/DEBUG_LOG.md`에 `발견 - 원인 파악 - 해결` 기록 완료 (`[DBG-001]`~`[DBG-004]`)
- [x] 프로젝트 마무리 시 루트 `DEBUG_LOG.md` 별도 저장 완료 (요구사항 6)
- [x] 루트 `README.md` 작성 (1. 배포 URL / 2. APP 소개 / 3. APP 사용 방법 + 캡처 / 4. 폴더 구조)
- [x] 루트 `retrospective.md` 회고 질문 템플릿 생성
