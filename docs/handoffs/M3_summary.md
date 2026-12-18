# M3 인수인계 요약 (`M3: 조편성 엔진 — 다기준 균형 + 이전 조 중복 최소화`)

- **상태**: 완료
- **작성일**: 2026-12-18

---

## 1. 변경 및 생성 파일 목록
| 파일 경로 | 용도 |
| :--- | :--- |
| `src/core/grouping.ts` | 다기준 균형 조편성 엔진 및 수동 조정 재평가 순수 TypeScript 모듈 |
| `tests/grouping.test.ts` | `node --test` 기반 조편성 엔진 독립 단위 테스트 (7개 케이스) |
| `docs/handoffs/M3_summary.md` | M3 모듈 인수인계 요약서 |

---

## 2. 공개 API 및 구현 상세 (`src/core/grouping.ts`)
1. **상수 및 유틸리티**:
   - `DEFAULT_WEIGHTS`: `{ size: 1.0, gender: 1.0, att: 1.0, age: 1.0, prev: 1.0 }`
   - `attendanceTier(rate, isCustom = false)`: `isCustom && rate == null` → `"중"(70)`, `>= 0.7` → `"상"(100)`, `>= 0.3` → `"중"(70)`, `> 0` → `"하"(30)`, 그 외 → `"0%"(0)`.
   - `pairKey(a, b)`: 정렬된 키 `${min}\0${max}` 반환.
   - `buildPrevPairs(members)`: `prev_group`이 `null`/빈 문자열/`"신규"`가 아닌 멤버들끼리 모든 쌍의 `Set<string>` 생성.
   - `normalizePrevPairs(pairs)`: `Iterable<[string, string]>`을 `Set<string>`으로 정규화.
   - `createRng(seed)`: Mulberry32 결정적 PRNG.
2. **비용 평가 및 최적화 엔진 (`Problem`, `MeanVar`, `Searcher`)**:
   - `AIFFEL_project4/back/grouping.py` 알고리즘 1:1 이식: 5개 정규화 비용항(`size`, `gender`, `att`, `age`, `prev`, `+ 1e-9`), `prevPairs`에 유효 쌍이 0개이면 `w.prev = 0`.
   - `criteria`: `"overall"`(전체 `attendance_rate`) 및 `"sunday"`(`sunday_rate ?? attendance_rate`) 분기 지원.
   - 적응형 재시작(`n <= 80` → 8회, `<= 160` → 4회, 초과 → 2회) + `MeanVar` O(1) 증분 평균 모분산 swap 로컬 탐색(최대 12패스).
3. **공개 함수**:
   - `computeGroupStats(members, assign0Based, k, prevPairs, criteria?, groupNames?)`: 조별 `group_no`(1-based), `group_name`(기본 `새 {g+1}조`), `size`, `male_count`, `female_count`, `unknown_gender_count`, `avg_attendance`(4자리 반올림 or `null`), `avg_score`(출석점수 평균 1자리 반올림), `avg_age`(2자리 반올림 or `null`), `prev_pairs_together` 산출.
   - `scoreAssignment(members, assign0Based, k, opts?)`: 길이/범위(`0 <= g < k`) 검증 후 `{ cost, cost_breakdown, prev_pairs_together, prev_pairs_total, stats }` 반환.
   - `assignGroups(members, k, opts?)`: 입력 검증(`members.length === 0`, `!Number.isInteger(k) || k < 1`, `k > members.length`) 후 1-기반 `assignments` 및 `GroupingResult` 반환.

---

## 3. M4/M5 주의사항
1. **0-기반 vs 1-기반 인덱스 구분**:
   - `assignGroups()`의 반환값 `assignments[].group_no`는 DB 스키마(`grouping_assignments.group_no`)와 일치하는 **1-기반**(`1..k`)이며, 제외 인원은 `0`으로 표현된다.
   - 반면 `scoreAssignment()`와 `computeGroupStats()`의 `assign0Based` 인자는 **0-기반**(`0..k-1`)을 받으므로, M5 API(`PUT /api/groupings/:id`)에서 수동 조정 재평가 시 제외 인원(`group_no === 0`)을 분리한 뒤 `group_no - 1`로 변환해 전달해야 한다.
2. **이전 조 쌍 집합(`prevPairs`) 구성**:
   - M5 `POST /api/groupings/auto`에서는 M4 `buildPrevPairsFromDb(db)`가 반환하는 `Set<string>`(같은 `pairKey` 형식)을 `opts.prevPairs`에 전달하면 된다. 저장된 편성 이력이 없어 빈 집합이 넘어오거나, `opts.prevPairs`를 생략하고 `members.prev_group`을 사용하는 경우 모두 안전하게 동작한다(단, 기존 편성 이력이 있을 때 빈 `Set`을 넘기면 `w.prev = 0` 처리됨에 유의).
3. **Node 26 네이티브 TS 호환 유지**:
   - `.ts` 확장자 상대 임포트, `import type` 사용, `enum`/`namespace`/생성자 파라미터 프로퍼티 미사용 규약을 준수했다.

---

## 4. 독립 테스트 및 검증 결과
- `node --test tests/grouping.test.ts`: **PASS** (7/7 통과, `317.7973ms`)
  1. 상수·`attendanceTier`·`pairKey`·`buildPrevPairs`·`normalizePrevPairs` 검증
  2. 동일 `seed`(42, 0) 결정적 재현성 및 `seed` 생략 시 정수 시드 생성 검증
  3. 조 크기 균등(`max - min <= 1`) 및 무작위 초기 배정 대비 비용 감소 검증
  4. 44명 합성 데이터 Run 1 → Run 2(`prevPairs` 전달) 시 이전 조 중복 쌍 수(`prev_pairs_together`) 50% 이상 감소 및 합계 일치 검증
  5. `gender`/`age`/`attendance_rate` 다수 `null` 및 전부 `null`일 때 `NaN`/크래시 없음, 빈 `prevPairs` 시 `weights.prev === 0` 검증
  6. 빈 배열, `k`=`0`/`-1`/`1.5`/`k > n`, `scoreAssignment` 길이/범위 오류 예외 검증
  7. `scoreAssignment`와 `assignGroups` 비용 일치, 수동 swap 재계산, `criteria: "sunday"`, `groupNames` 적용 검증
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)

---

## 5. 관련 디버깅 로그
- 없음 (구현 및 테스트 중 오류 없이 1회 통과).
