# M4 인수인계 요약 (`M4: D1 DB 계층 (파라미터 바인딩 리포지토리)`)

- **상태**: 완료
- **작성일**: 2026-12-18

---

## 1. 변경 및 생성 파일 목록
| 파일 경로 | 용도 |
| :--- | :--- |
| `src/core/db.ts` | `D1Database` 기반 파라미터 바인딩 CRUD 리포지토리 (`DbConflictError`, `DbNotFoundError`, `DbValidationError`, 멤버 CRUD/업서트/일괄 반영, 조편성 저장·조회·수동 조정·삭제·이전쌍 추출) |
| `tests/db.test.ts` | `createMockD1()` 기반 독립 단위 테스트 5개 스위트(업서트 멱등성, 커스텀 멤버 CRUD/409/400/404/일괄 갱신, 조편성 저장·조회·이력·`hydrateStatsFn`, 수동 조정 원자 교체·검증, `buildPrevPairsFromDb` 제외 인원 배제·`excludeGroupingId`·cascade 삭제) |
| `docs/handoffs/M4_summary.md` | M4 구현 결과, 공개 API, 테스트 결과 및 M5 주의사항 요약 |

---

## 2. 공개 인터페이스 및 주요 설계 결정
1. **오류 클래스 (`src/core/db.ts`)**:
   - `DbValidationError` (400 / `VALIDATION_ERROR`): 빈 이름, 잘못된 성별, `group_names.length !== num_groups`, 범위 밖 `group_no`, 존재하지 않는 `member_id`, 중복 `member_id`
   - `DbNotFoundError` (404 / `NOT_FOUND`): 존재하지 않는 멤버/조편성 ID 조회·수정·삭제
   - `DbConflictError` (409 / `CONFLICT`): 커스텀 멤버 생성 또는 이름 변경 시 중복 이름
2. **100% 정적 SQL + `prepare(...).bind(...)` 파라미터 바인딩**:
   - 모든 쿼리는 문자열 보간 없이 정적 SQL 리터럴과 `.bind(...)`만 사용한다.
   - 다건 변경(`upsertMembers`, `batchUpdateDemographics`, `saveGrouping`, `updateGroupingManual`)은 `db.batch(...)`로 원자 처리한다.
3. **멤버 리포지토리**:
   - `rowToMemberRecord(row)`
   - `listMembers(db, { includeInactive? })`: `ORDER BY COALESCE(prev_group, 'zzzz'), name`
   - `getMemberById(db, id)`
   - `upsertMembers(db, records)`: `name` 공백 정규화 매칭 후 기존 ID 유지 갱신(`is_custom=0, active=1`) 또는 `crypto.randomUUID()` 신규 삽입
   - `createCustomMember(db, input)`: `is_custom=1`, `prev_group = input.prev_group || "신규"`
   - `updateMember(db, id, patch)`, `deleteMember(db, id)`
   - `batchUpdateDemographics(db, { items?, activeUpdates? })`: `items`는 정규화 이름 매칭 갱신, `activeUpdates`는 ID 매칭 활성/제외 일괄 갱신 후 `{ updated, members }` 반환
4. **조편성 리포지토리 & M5 연동 규약**:
   - `saveGrouping(db, input, hydrateStatsFn?)`, `listGroupings(db)` (`ORDER BY created_at DESC, rowid DESC`), `getGrouping(db, id, hydrateStatsFn?)`, `getLatestGrouping(db, hydrateStatsFn?)`, `updateGroupingManual(db, id, input, hydrateStatsFn?)` (별칭 `updateGroupingAssignments` 포함), `deleteGrouping(db, id)`, `buildPrevPairsFromDb(db, { excludeGroupingId? })`
   - `getGrouping`은 `group_no >= 1`을 `assignments`로, `group_no = 0`을 `excluded_members`로 분리해 반환한다.
   - `stats`는 기본적으로 내장 `computeBasicGroupStats`로 집계하되(`prev_pairs_together: 0`), M5에서 M3의 `scoreAssignment`/`buildPrevPairs`를 연결할 수 있도록 선택적 `hydrateStatsFn` 콜백을 지원한다.

---

## 3. 독립 테스트 및 검증 결과
- `node --test tests/db.test.ts`: **PASS** (5/5 통과)
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)

---

## 4. 관련 디버깅 로그
- 신규 디버깅 이슈 없음 (M1 `DBG-002` 규약에 따라 `node --test` + `tests/helpers/mock-d1.ts` 기반으로 검증 완료)
