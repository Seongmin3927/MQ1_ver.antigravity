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
  can_lead        INTEGER NOT NULL DEFAULT 0, -- 1: 조장 가능, 0: 일반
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
