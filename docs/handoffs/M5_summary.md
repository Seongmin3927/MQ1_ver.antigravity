# M5 인수인계 요약 (`M5: Pages Functions API + Tab 6 스튜디오 UI 통합`)

- **상태**: 완료
- **작성일**: 2026-12-18

---

## 1. 변경 및 생성 파일 목록
| 파일 경로 | 용도 |
| :--- | :--- |
| `functions/api/_utils.ts` | JSON/오류 응답 헬퍼, `InvalidJsonError`, `parseJsonBody`, `normalizeAgeInput`, `resolvePrevPairs`, `makeHydrateStats`, `handleApiError` |
| `functions/api/upload.ts` | `POST /api/upload` — 5MB 상한·빈 파일·2파일 검증 후 `parseAndMerge` → `upsertMembers` |
| `functions/api/members.ts` | `GET /api/members`, `POST /api/members` — 멤버 목록 조회 및 커스텀 인원 추가(201/400/409) |
| `functions/api/members/[id].ts` | `PATCH /api/members/:id`, `DELETE /api/members/:id` — 부분 수정·활성 전환·삭제(200/400/404/409) |
| `functions/api/members/demographics-batch.ts` | `POST /api/members/demographics-batch` — JSON(`items`, `activeUpdates`) 및 `multipart/form-data`(`file`) 일괄 반영 |
| `functions/api/groupings.ts` | `GET /api/groupings` — 저장된 편성 이력 목록 조회 |
| `functions/api/groupings/latest.ts` | `GET /api/groupings/latest` — 최신 편성 상세 조회(`makeHydrateStats` 적용) |
| `functions/api/groupings/auto.ts` | `POST /api/groupings/auto` — `k`·`criteria`·`excluded_ids` 검증, `resolvePrevPairs`, `assignGroups`, `saveGrouping` |
| `functions/api/groupings/[id].ts` | `GET`/`PUT`/`DELETE /api/groupings/:id` — 수동 미세 조정 저장 시 `scoreAssignment` 서버측 재계산 + `updateGroupingManual` |
| `public/index.html` | Tab 6 조 편성 스튜디오 단일 화면 UI, 전체 너비 `새 조별 균형 요약표`, 드래그 앤 드롭 보드, 모달 3종(업로드·포함/제외·성별/나이) |
| `public/styles.css` | 참고 HTML 팔레트/타이포/테이블/드래그-드롭 스타일 및 커스텀 스크롤바 |
| `public/app.js` | Vanilla ES Module 클라이언트 — D1 초기 복원, 0ms 클라이언트 재계산, 드래그/셀렉트 이동·이름 수정·제외 트레이, `PUT` 저장, 복사·`.xlsx` 내보내기 |
| `scripts/local-dev.ts` | Node `http` + `createMockD1` 기반 정적 자산 + Pages Functions 로컬 E2E 개발 서버 |
| `tests/api.test.ts` | `node --test` 기반 Pages Functions API 전체 통합 테스트 5개 스위트 |
| `docs/DEBUG_LOG.md` | `[DBG-003]` 기록 추가 |
| `docs/handoffs/M5_summary.md` | M5 인수인계 요약 |

---

## 2. 주요 설계 결정 및 Won't 가드 준수 내역
1. **Won't 항목 100% 제외 확인**:
   - `chart.js` CDN 및 `groupingBalanceChart` `<canvas>` 미포함 (요약표 전체 폭 배치).
   - Tab 1~5, `memberModal`, Google Apps Script(`Code.gs`/`gasModal`), 요약 CSV 내보내기, JSON 백업/복원, 로그인/회원가입 UI·엔드포인트 미포함.
   - 참고 HTML `INITIAL_DATASET` 실명 하드코딩 미포함.
2. **이전 조 쌍(`resolvePrevPairs`) 정합성**:
   - `groupings` 테이블에 다른 편성 이력(`excludeGroupingId` 제외)이 1건 이상 존재하면 `buildPrevPairsFromDb` 기반 `normalizePrevPairs`를 사용하고, 0건(최초 편성)이면 `members.prev_group` 기반 `buildPrevPairs`로 폴백한다.
   - `public/app.js` 역시 서버와 동일한 기준으로 직전 이력(또는 `prev_group`)의 쌍 집합을 구성해 드래그 이동 시 `기존 조 겹침` 수치를 서버 저장값과 1:1 일치시킨다.
3. **수동 미세 조정 서버 재계산(`PUT /api/groupings/:id`)**:
   - 배정 인원(`group_no >= 1`)만 추출해 `scoreAssignment`로 `score`, `cost_breakdown`, `prev_pairs_together`, `stats`를 서버에서 재계산해 D1에 원자적으로 반영한다.

---

## 3. 독립 테스트 및 M5 검증 게이트 결과
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)
- `npm test` (`node --test tests/*.test.ts`): **PASS** — **24/24 통과** (4 suites: M1 `health.test.ts` 2, M2 `parsing.test.ts` 5, M3 `grouping.test.ts` 7, M4 `db.test.ts` 5, M5 `api.test.ts` 5)
- `npm run build:functions` (`.wrangler/build/_worker.js` 선제 정리 후 실행): **PASS** (`✨ Compiled Worker successfully`, `.wrangler/build/_worker.js` `59,334` bytes)
- `scripts/local-dev.ts` HTTP E2E 점검 (`PORT=8791`): **PASS**
  - `GET /`, `GET /styles.css`, `GET /app.js` (200) 및 금지 문자열(`chart.js`, `groupingBalanceChart`, `Apps Script`, `gasModal`, `tab-btn-overview`, `memberModal`, `btnExportCsv`, `INITIAL_DATASET`, `박민재`) 미포함 확인
  - `GET /api/health` (200 + 보안 헤더) → `POST /api/upload` 더미 2종(44명) → `POST /api/groupings/auto` (201) → `PUT /api/groupings/:id` 수동 조정(200) → `GET /api/groupings/latest` 복원 확인 → `num_groups: 0` 400 방어 확인 후 서버 정상 종료

---

## 4. 관련 디버깅 로그 및 M6 주의사항
- `[DBG-003]`: `npm run build:functions` 재실행 전 `.wrangler/build/_worker.js`를 삭제해야 esbuild의 `multipart/form-data` 입력 충돌을 방지할 수 있다.
- `M6` 배포 시 `wrangler.jsonc`의 `database_id`를 실제 원격 D1 ID로 교체하고 `DB/schema.sql` 적용 후 `public/` + `.wrangler/build/_worker.js`를 배포하면 된다.
