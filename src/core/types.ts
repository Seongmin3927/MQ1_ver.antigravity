import type { D1Database } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
}

export type Gender = "M" | "F" | null;

export type AttendanceCriteria = "overall" | "sunday";

/**
 * 인적사항·출석부 파일 파싱 후 정규화된 단일 레코드 (M2 출력 / M4 입력)
 */
export interface ParsedMemberRecord {
  name: string;
  gender: Gender;
  birth_year: number | null;
  age: number | null;
  grade: string | null;
  attendance_rate: number | null;
  sunday_rate: number | null;
  prev_group: string | null;
}

/**
 * D1 `members` 테이블 원본 행 타입 (SQLite INTEGER boolean은 0 | 1)
 */
export interface MemberRow {
  id: string;
  name: string;
  gender: Gender;
  birth_year: number | null;
  age: number | null;
  grade: string | null;
  attendance_rate: number | null;
  sunday_rate: number | null;
  prev_group: string | null;
  is_custom: number;
  active: number;
  can_lead?: number;
  created_at: string;
  updated_at: string;
}

/**
 * API 응답 및 프론트엔드에서 사용하는 멤버 DTO
 */
export interface MemberRecord {
  id: string;
  name: string;
  gender: Gender;
  birth_year: number | null;
  age: number | null;
  grade: string | null;
  attendance_rate: number | null;
  sunday_rate: number | null;
  prev_group: string | null;
  is_custom: boolean;
  active: boolean;
  can_lead: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * 조편성 엔진(M3)이 요구하는 최소 멤버 필드 집합
 */
export interface GroupingMember {
  id: string;
  name: string;
  gender: Gender;
  age: number | null;
  attendance_rate: number | null;
  sunday_rate?: number | null;
  prev_group?: string | null;
  active?: boolean | number;
}

export interface GroupingWeights {
  size: number;
  gender: number;
  att: number;
  tier?: number;
  age: number;
  prev: number;
}

export type Weights = GroupingWeights;

export interface CostBreakdown {
  size: number;
  gender: number;
  att: number;
  tier?: number;
  age: number;
  prev: number;
}

export interface LockedGroupInput {
  group_no: number;
  member_ids: string[];
}

export interface GroupingOptions {
  weights?: Partial<GroupingWeights>;
  criteria?: AttendanceCriteria;
  seed?: number;
  prevPairs?: ReadonlySet<string>;
  lockedGroups?: ReadonlyArray<LockedGroupInput>;
}

export interface GroupingParams {
  weights: GroupingWeights;
  seed: number;
  cost_breakdown: CostBreakdown;
  criteria: AttendanceCriteria;
  prev_pairs_total: number;
  prev_pairs_together: number;
  locked_groups?: number[];
  leaders?: Record<string, string>;
}

export interface GroupStats {
  group_no: number;
  group_name?: string;
  size: number;
  male_count: number;
  female_count: number;
  unknown_gender_count: number;
  avg_attendance: number | null;
  avg_score?: number;
  avg_age: number | null;
  prev_pairs_together: number;
}

export interface GroupingAssignment {
  member_id: string;
  group_no: number; // 1..num_groups: 배정 조, 0: 해당 편성에서 제외된 인원
}

export interface ManualAssignmentInput {
  member_id: string;
  group_no: number;
}

export interface GroupingResult {
  num_groups: number;
  assignments: GroupingAssignment[];
  stats: GroupStats[];
  score: number;
  cost_breakdown: CostBreakdown;
  seed: number;
  weights: GroupingWeights;
  prev_pairs_total: number;
  prev_pairs_together: number;
}

export interface GroupingRow {
  id: string;
  title: string | null;
  num_groups: number;
  group_names: string;
  params: string | null;
  score: number | null;
  created_at: string;
  updated_at: string;
}

export interface GroupingAssignmentRow {
  id: string;
  grouping_id: string;
  member_id: string;
  group_no: number;
}

export interface GroupingSummary {
  id: string;
  title: string | null;
  num_groups: number;
  group_names: string[];
  score: number | null;
  criteria?: AttendanceCriteria;
  created_at: string;
  updated_at: string;
}

export interface GroupingAssignmentDetail extends GroupingAssignment {
  member?: MemberRecord;
}

export interface GroupingDetail extends GroupingSummary {
  params: GroupingParams | null;
  assignments: GroupingAssignmentDetail[];
  excluded_members?: MemberRecord[];
  stats: GroupStats[];
}

export interface CreateMemberInput {
  name: string;
  gender?: Gender;
  age_or_birth_year?: number | string | null;
  prev_group?: string | null;
}

export interface UpdateMemberInput {
  name?: string;
  gender?: Gender;
  age_or_birth_year?: number | string | null;
  prev_group?: string | null;
  active?: boolean;
  can_lead?: boolean;
}

export interface DemographicsBatchItem {
  name: string;
  gender?: Gender;
  age_or_birth_year?: number | string | null;
  can_lead?: boolean;
}

export interface ActiveUpdateItem {
  id: string;
  active: boolean;
}

export interface DemographicsBatchInput {
  items: DemographicsBatchItem[];
  activeUpdates?: ActiveUpdateItem[];
}

export interface AutoGroupingRequest {
  num_groups: number;
  criteria?: AttendanceCriteria;
  excluded_ids?: string[];
  group_names?: string[];
  weights?: Partial<GroupingWeights>;
  seed?: number;
  title?: string;
  locked_groups?: LockedGroupInput[];
}

export interface UpdateGroupingRequest {
  group_names: string[];
  assignments: ManualAssignmentInput[];
  title?: string;
  locked_groups?: number[];
}

export interface SaveGroupingInput {
  title?: string | null;
  num_groups: number;
  group_names: string[];
  params: GroupingParams;
  score: number;
  assignments: GroupingAssignment[];
}

export interface UpdateGroupingAssignmentsInput {
  title?: string | null;
  group_names: string[];
  params: GroupingParams;
  score: number;
  assignments: ManualAssignmentInput[];
}

export interface HealthResponse {
  ok: true;
  db: "connected";
  memberCount: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}
