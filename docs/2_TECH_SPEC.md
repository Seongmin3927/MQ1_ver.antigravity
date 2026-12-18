# 2. 기술 명세서 (Tech Spec)

> 청년부 조편성 스튜디오 (Antigravity Edition · MVP)
> 최종 수정: 2026-12-18 · 관련: [1_PRD.md](1_PRD.md)

---

## 2.1 시스템 아키텍처 및 단계별 전략

### 1단계: 로컬 개발 및 독립 테스트
- **순수 코어 & 단위/통합 테스트**: Node.js v26 네이티브 TypeScript 실행 및 내장 `node --test` (`tests/`)로 `src/core/parsing.ts`, `src/core/grouping.ts`, `src/core/db.ts`(`node:sqlite` 기반 D1 에뮬레이터 `tests/helpers/mock-d1.ts`) 및 `functions/api/**`를 독립 실행 검증한다.
- **로컬 통합 서버**: 로컬 HTTP E2E 러너(`scripts/local-dev.ts`, `public/` 정적 서빙 + `functions/` 핸들러 + `node:sqlite` D1) 또는 `npx wrangler pages dev public`을 통해 실제 바인딩(`context.env.DB`)과 동일한 계약으로 E2E 동작한다.

### 2단계: 클라우드 배포 / 이식 (Cloudflare Pages + 원격 D1)
- **호스팅 & API**: `npx wrangler pages deploy public` (또는 Cloudflare MCP/Git 연동)로 정적 자산(`public/`)과 Pages Functions(`functions/`)를 배포한다.
- **데이터베이스**: Cloudflare MCP(`cloudflare_cloudflare` `execute`) 또는 `npx wrangler d1 create`로 원격 D1 데이터베이스를 생성하고, `DB/schema.sql`을 적용한 뒤 `wrangler.jsonc`의 `d1_databases[0].database_id`에 바인딩한다.
- **이식 최소화**: 애플리케이션 코드는 오직 `context.env.DB` (`D1Database` 인터페이스)만 참조하므로 로컬 ↔ 클라우드 전환 시 코드 수정 없이 `wrangler.jsonc` 및 D1 스키마 적용만으로 동작한다.

```
[브라우저 (public/index.html + app.js)]
   │  fetch('/api/...') JSON / multipart/form-data
   ▼
[Cloudflare Pages Functions (functions/)]
   ├─ _middleware.ts   (보안 헤더, JSON 오류 안전 변환, 요청 크기 방어)
   ├─ api/health.ts    (헬스체크 + D1 연결 확인)
   ├─ api/upload.ts    (parsing.ts 파싱·병합 → db.ts D1 upsert)
   ├─ api/members*     (명단 조회·추가·수정·삭제·일괄 성별/나이 반영)
   ├─ api/groupings*   (grouping.ts 자동 편성 · 수동 조정 저장 · 이력 조회)
   └─ D1 Binding (context.env.DB) ──► [Cloudflare D1 (SQLite)]
```

---

## 2.2 기술 스택 및 외부 도구 (MCP / CLI)
| 영역 | 기술 / 서비스 | 연동 방식 (MCP 우선, 불가 시 CLI) |
| :--- | :--- | :--- |
| Frontend | HTML5, Tailwind CSS (CDN 3.4.17), Lucide Icons (`0.460.0`), SheetJS (`xlsx` `0.18.5` 클라이언트 내보내기), Vanilla ES Module JS | 정적 자산 (`public/`) |
| Backend | Cloudflare Pages Functions (TypeScript) + 공용 코어 (`src/core/`) | Wrangler Pages Functions (`functions/`) |
| Parser | 무의존성 순수 TypeScript OOXML(`.xlsx` deflate-raw) + RFC-4180 CSV 파서 | `src/core/parsing.ts` (Workers 번들 경량화) |
| Database | Cloudflare D1 (SQLite) — **로그인 미구현** (요구사항 1 보안 기준선 판정) | `cloudflare_cloudflare` MCP (`execute`, `d1_studio`) 우선 + `npx wrangler d1` 보조 |
| Deploy | Cloudflare Pages (`public/` + `.wrangler/build/_worker.js`) | `cloudflare_cloudflare` MCP Direct Upload / `npx wrangler pages deploy` |
| Test | Node 26 `node --test` + `node:sqlite` Mock D1 + `scripts/local-dev.ts` | `npm test` (`node --test tests/*.test.ts`) + 로컬 HTTP E2E |

---

## 2.3 디렉터리 구조
```
AIFFEL_MQ1_ver.antigravity/
├─ GEMINI.md                     # 프로젝트 상시 규칙 (오케스트레이터·서브에이전트 필독)
├─ README.md                     # 최종 프로젝트 소개서 (Phase IV 완성)
├─ DEBUG_LOG.md                  # 최종 디버깅 로그 별도 사본 (요구사항 6, Phase IV 생성)
├─ retrospective.md              # 사용자 회고록 템플릿 (Phase IV)
├─ package.json                  # 스크립트, xlsx, typescript, vitest, wrangler, @cloudflare/workers-types
├─ tsconfig.json
├─ vitest.config.ts
├─ wrangler.jsonc                # Pages build output("public"), D1 binding("DB"), compatibility_date
├─ .gitignore
├─ DB/
│  ├─ schema.sql                 # Cloudflare D1 (SQLite) 정본 DDL
│  └─ sample_data/               # 더미데이터 2종 + README.md (원본 구조 100% 유지)
│     ├─ members_sample.xlsx
│     ├─ attendance_sample.xlsx
│     └─ README.md
├─ src/
│  └─ core/                      # 순수 TypeScript 코어 (런타임 독립 테스트 가능)
│     ├─ types.ts                # 도메인 인터페이스 및 DTO
│     ├─ parsing.ts              # xlsx/csv 파싱·매직바이트·병합·출석률 산출
│     ├─ grouping.ts             # 다기준 균형 조편성 엔진 (random-restart + swap)
│     └─ db.ts                   # D1Database 추상화 리포지토리 (파라미터 바인딩)
├─ functions/                    # Cloudflare Pages Functions API 라우트
│  ├─ _middleware.ts
│  └─ api/
│     ├─ health.ts               # GET /api/health
│     ├─ upload.ts               # POST /api/upload
│     ├─ members.ts              # GET/POST /api/members
│     ├─ members/
│     │  ├─ [id].ts              # PATCH/DELETE /api/members/:id
│     │  └─ demographics-batch.ts # POST /api/members/demographics-batch
│     └─ groupings.ts            # GET /api/groupings
│     └─ groupings/
│        ├─ auto.ts              # POST /api/groupings/auto
│        ├─ latest.ts            # GET /api/groupings/latest
│        └─ [id].ts              # GET/PUT/DELETE /api/groupings/:id
├─ public/                       # Cloudflare Pages 정적 프론트엔드 (Tab 6 스튜디오 UI)
│  ├─ index.html
│  ├─ styles.css
│  └─ app.js
├─ tests/                        # 독립/통합 테스트 (Vitest)
│  ├─ parsing.test.ts
│  ├─ grouping.test.ts
│  ├─ db.test.ts
│  └─ api.test.ts
└─ docs/
   ├─ README.md                  # 에이전트용 문서 목록 및 작업 인덱스
   ├─ 1_PRD.md
   ├─ 2_TECH_SPEC.md
   ├─ 3_WORK_UNITS.md
   ├─ 4_FINAL_CHECKLIST.md
   ├─ DEBUG_LOG.md               # 실시간 누적 디버깅 로그
   └─ handoffs/                  # 모듈별 인수인계 요약 (M1_summary.md ~ M6_summary.md)
```

---

## 2.4 데이터 모델 (`DB/schema.sql` — Cloudflare D1 / SQLite)

> 로그인 미구현에 따라 `owner_id`와 `auth.users` FK를 제거하고, 단일 운영 워크스페이스 스키마로 단순화하되 수동 미세 조정(`group_names`, `excluded` 상태 `group_no = 0`, `sunday_rate`)을 영속화하도록 확장한다.

```sql
PRAGMA foreign_keys = ON;

-- 1. members: 인적사항 + 산출된 출석률 (업로드 및 수동 추가 인원 통합 관리)
CREATE TABLE IF NOT EXISTS members (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  gender          TEXT CHECK (gender IN ('M', 'F') OR gender IS NULL),
  birth_year      INTEGER,
  age             INTEGER,
  grade           TEXT,
  attendance_rate REAL,          -- 전체 4모임 평균 출석률 (0.0 ~ 1.0)
  sunday_rate     REAL,          -- 주일예배 기준 출석률 (0.0 ~ 1.0, 선택 기준용)
  prev_group      TEXT,          -- 기존(작년) 조 ('1조' 등, 신규는 '신규' 또는 NULL)
  is_custom       INTEGER NOT NULL DEFAULT 0, -- 0: 파일 업로드, 1: UI 인원 추가
  active          INTEGER NOT NULL DEFAULT 1, -- 1: 편성 포함, 0: 제외
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_members_active ON members (active);

-- 2. groupings: 조편성 실행 및 수동 조정 스냅샷 메타
CREATE TABLE IF NOT EXISTS groupings (
  id          TEXT PRIMARY KEY,
  title       TEXT,
  num_groups  INTEGER NOT NULL,
  group_names TEXT NOT NULL,     -- JSON 배열 문자열 예: ["새 1조","새 2조","새 3조"]
  params      TEXT,              -- JSON: { weights, seed, cost_breakdown, criteria, prev_pairs_total, prev_pairs_together }
  score       REAL,              -- 최종 비용 (낮을수록 균형 좋음)
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_groupings_created_at ON groupings (created_at DESC);

-- 3. grouping_assignments: 편성 결과의 멤버 ↔ 조 배정
CREATE TABLE IF NOT EXISTS grouping_assignments (
  id          TEXT PRIMARY KEY,
  grouping_id TEXT NOT NULL REFERENCES groupings(id) ON DELETE CASCADE,
  member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  group_no    INTEGER NOT NULL,  -- 1..num_groups: 배정 조, 0: 해당 편성에서 제외된 인원
  UNIQUE (grouping_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_assignments_grouping_id ON grouping_assignments (grouping_id);
```

---

## 2.5 API 명세

모든 API는 JSON(`Content-Type: application/json; charset=utf-8`)으로 응답하며(`POST /api/upload` 요청만 `multipart/form-data`), 오류 시 `{ error: string, code?: string }` 형식을 반환한다.

| Method | Path | Request | Response (200/201) | 오류 코드 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | - | `{ ok: true, db: "connected", memberCount: number }` | `500` |
| `POST` | `/api/upload` | `multipart/form-data`: `members_file`, `attendance_file` (각 ≤ 5MB) | `{ ok: true, count: number, members: MemberRecord[] }` | `400`, `413` |
| `GET` | `/api/members` | query `?includeInactive=true\|false` | `{ members: MemberRecord[] }` | `500` |
| `POST` | `/api/members` | `{ name, gender?, age_or_birth_year?, prev_group? }` | `201 { member: MemberRecord }` | `400`, `409` |
| `PATCH` | `/api/members/:id` | `{ gender?, age_or_birth_year?, active?, prev_group?, name? }` | `{ member: MemberRecord }` | `400`, `404` |
| `DELETE` | `/api/members/:id` | - | `{ ok: true }` (신규/커스텀 인원 삭제 또는 비활성화) | `404` |
| `POST` | `/api/members/demographics-batch` | `{ items: [{ name, gender?, age_or_birth_year? }], activeUpdates?: [{ id, active }] }` | `{ updated: number, members: MemberRecord[] }` | `400` |
| `GET` | `/api/groupings` | - | `{ groupings: GroupingSummary[] }` (최신순) | `500` |
| `GET` | `/api/groupings/latest` | - | `{ grouping: GroupingDetail \| null }` | `500` |
| `POST` | `/api/groupings/auto` | `{ num_groups: number, criteria?: "overall"\|"sunday", excluded_ids?: string[], group_names?: string[], weights?: Weights, seed?: number }` | `201 { grouping: GroupingDetail }` | `400` |
| `GET` | `/api/groupings/:id` | - | `{ grouping: GroupingDetail }` | `404` |
| `PUT` | `/api/groupings/:id` | `{ group_names: string[], assignments: { member_id: string, group_no: number }[], title?: string }` | `{ grouping: GroupingDetail }` (수동 조정 저장 + 서버측 비용/통계 재계산) | `400`, `404` |
| `DELETE` | `/api/groupings/:id` | - | `{ ok: true }` | `404` |

---

## 2.6 파싱 & 조편성 알고리즘 상세

### A. 파싱 모듈 (`src/core/parsing.ts`)
기존 `AIFFEL_project4/back/parsing.py`의 계약과 회귀 기준값을 100% 계승한다:
1. **입력 검증 & 포맷 판별**:
   - `ArrayBuffer` / `Uint8Array` 입력: 0바이트이면 `EmptyFileError`, 앞 4바이트가 `PK\x03\x04`면 `xlsx`, `\xd0\xcf\x11\xe0`면 `UnsupportedFileError`("구형 .xls(OLE2) 포맷은 지원하지 않습니다"), 그 외는 `csv`로 처리하되 확장자가 허용 외(`.pdf`, `.png` 등)이면 `UnsupportedFileError`로 즉시 거부.
2. **인적사항 파싱 (`parseMembers`)**:
   - 첫 시트 헤더 행(`header=0`)에서 별칭 매칭:
     - 이름: `이름`, `성명`, `name`
     - 성별: `성별`, `gender` (`남`/`남자`/`m`/`male` → `'M'`, `여`/`여자`/`f`/`female` → `'F'`, 그 외 `null`)
     - 나이/출생연도: `나이_또는_출생연도`, `나이또는출생연도`, `나이`, `출생연도`, `생년`, `age` (`≥ 1900`이면 `birth_year` 및 `age = refYear - birth_year`, `< 1900`이면 `age`, `birth_year = null`)
     - 기존조(선택): `기존조`, `이전조`, `작년조`, `조`
   - 필수 컬럼(`이름`, `성별`, `나이_또는_출생연도`) 누락 시 `MissingColumnError`. 이름 공백 정규화(`split(/\s+/).join(' ')`), 동명이인은 첫 레코드 유지.
3. **출석부 파싱 (`parseAttendance`)**:
   - `xlsx`는 전 시트(`header: 1` 2차원 배열) 순회. 행0=날짜, 행1=모임종류 라벨(`주일예배`/`오후모임`/`청년모임`/`조별모임`), 행2~=데이터(열0=조, 열1=이름, 열2~=출석여부).
   - `meetingLabel = null`(기본 전체 모임) 및 `meetingLabel = "주일예배"`(주일예배 기준) 모두 산출 가능.
   - **분모 산출**: 해당 인물이 행을 가진 분기 시트들의 대상 열 개수 합 `possible`, 출석 truthy(`true`, `1`, `'true'`, `'1'`, `'o'`, `'y'`, `'yes'`, `'출석'`, `'참석'`, `'v'`, `'✓'`) 개수 `present` → `round(present / possible, 4)` (4자리 반올림, `0.0~1.0` 클램프).
   - 더미데이터 회귀 검증값(`refYear = 2026`): 총 44명, 남 22/여 22, 나이 27~40, 김도윤 `0.4744`, 서연우 `0.4183`, 조지호 `0.1683`, 전수빈 `0.0321`, 남유진 `0.1635`, 임현우 `0.0`.

### B. 조편성 엔진 (`src/core/grouping.ts`)
기존 `AIFFEL_project4/back/grouping.py`의 다기준 균형 알고리즘을 TypeScript로 동일하게 이식한다:
1. **비용 함수**: `cost = w_size * size_term + w_gender * gender_term + w_att * att_term + w_age * age_term + w_prev * prev_term`
   - 각 항은 전체 모분산/스케일(`+ 1e-9`)로 정규화되며, 기본 가중치 `DEFAULT_WEIGHTS`는 모두 `1.0`.
   - `prev_pairs`가 비어 있으면 `w_prev`는 자동으로 `0.0`.
   - `gender=null`, `age=null`, `attendance_rate=null`에 대한 안전한 방어(집계 제외, 크래시 금지).
2. **탐색 절차**:
   - 결정적 시드 PRNG(Mulberry32) 지원으로 `seed` 고정 시 동일 결과 재현.
   - 적응형 재시작 횟수(`n <= 80` → 8회, `n <= 160` → 4회, 초과 → 2회)로 균등 랜덤 분배 후, O(1) 증분 평균-분산 추적기(`MeanVar`)로 모든 교차 조 쌍 swap 로컬 탐색(최대 12패스) 수행 후 최저 비용 배정 선택.
3. **수동 조정 후 재평가 (`scoreAssignment`)**:
   - 사용자가 드래그 앤 드롭 또는 `<select>`로 조를 옮길 때도 동일한 비용·통계 산출식으로 실시간 및 저장 시 서버 재계산한다.
4. **이전 조 쌍 집합(`P`) 구성 규칙**:
   - 직전 저장된 `groupings`가 있으면 그 배정(`group_no >= 1`)에서 같은 조 쌍 집합 `P`를 구성.
   - 저장된 이력이 전혀 없으면(첫 편성) `members.prev_group` 값으로 `P`를 구성(없으면 빈 집합).

---

## 2.7 프론트엔드 디자인 & 수동 미세 조정 스펙 (`public/`)
- **참고 디자인**: `청년부_출석_조편성_대시보드.html`의 상단 네이비 헤더(`#2F618C`), 배경(`#F4F7FA`), 보더(`#D8E2EC`), 강조 네이비(`#254E73`), 연한 블루(`#ECF4FA`), 조 파스텔 팔레트(`#ECF4FA`, `#EEF8F0`, `#FCF6EA`, `#F5EFF9`, `#FDF0ED`, `#EFF3F6`), 등급 도트 컬러(상 `#127333`, 중 `#D97706`, 하 `#C4211F`, 0% `#64748B`) 그대로 적용.
- **포함 영역**:
  1. 상단 헤더: 타이틀(`청년부 조편성 스튜디오`), D1 연동 상태 배지, 인원 요약 배지, `파일 업로드` 버튼(모달 또는 상단 업로드 패널 토글), `저장된 편성 이력` 드롭다운/모달.
  2. Tab 6 컨트롤 바: `새 조 개수`(2~8개 조), `출석 기준`(전체 모임 평균 / 주일예배 기준), `인원 추가` 토글 바, `포함·제외 인원` 모달 버튼, `성별·나이 입력 / 엑셀` 모달 버튼, `자동 조 편성` 버튼, `현재 조정 저장` 버튼(D1 `PUT`), `편성 복사`, `엑셀 저장`.
  3. **전체 너비 `새 조별 균형 요약표`** (`tableGroupingSummary`) — **Chart.js 차트는 제외**하고 요약표가 전체 폭을 사용하도록 배치.
  4. **`조 편성 보드`** (`groupingBoard`): 조별 헤더(인라인 조 이름 수정 `<input>`, 인원수 배지, 평균 출석률/점수, 남/여 수, 평균 나이, 이전 조 겹침 쌍 수), 드래그 가능한 인물 카드(`drag-card`: 등급 도트, 이름, 성별/나이 배지, 기존 조·등급·출석률, 우측 빠른 이동 `<select>`, 즉시 제외 `×` 버튼).
  5. **`편성 제외 인원` 드롭존 & 복원 트레이** (`excludedDropZone`): 카드 드래그로 제외 또는 `+ 포함` / 드래그로 즉시 복원.

---

## 2.8 보안 및 운영 기준 (MVP vs 운영 전환)
| 항목 | MVP (이번 구현) | 운영 전환 시 (Post-MVP 메모) |
| :--- | :--- | :--- |
| 인증/접근 제어 | **로그인 미구현** (요구사항 1 보안 기준선 판정: Cloudflare 네이티브 이메일/비번 Auth·RLS 부재) | 외부 검증 인증(Supabase Auth 또는 Cloudflare Access) + 사용자/테넌트 격리 |
| 키·시크릿 보관 | `.dev.vars`/`.env` 미커밋, API 토큰 코드/로그 비노출 | 정기 키 로테이션 |
| DB 접근 안전성 | D1 `prepare().bind(...)` 전 쿼리 파라미터 바인딩 | 동일 + 주기적 백업(D1 Time Travel) |
| 입력·업로드 검증 | 확장자·매직바이트·5MB 상한·스키마 선제 검증, `k` 범위 검증 | Turnstile CAPTCHA + Rate Limit |
| 전송·헤더 보안 | Cloudflare Pages HTTPS 기본, 보안 응답 헤더 미들웨어 | 자체 도메인 + CSP 세분화 |
| 무료 티어 한계 | D1 무료 티어(저장 5GB, 일일 읽기 500만 행, 쓰기 10만 행), Pages Functions 일일 10만 요청 인지 | 트래픽 증가 시 Paid 플랜 전환 |
