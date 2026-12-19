import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import type {
  Gender,
  GroupStats,
  GroupingAssignmentDetail,
  GroupingDetail,
  GroupingParams,
  GroupingRow,
  GroupingSummary,
  MemberRecord,
  MemberRow,
  ParsedMemberRecord,
  SaveGroupingInput,
  UpdateGroupingAssignmentsInput,
} from "./types.ts";
import type { AttendanceSyncRecord, DemographicsSyncRecord } from "./apps-script.ts";
import { computeNextGroupingVersion, formatDefaultGroupingTitle } from "./versioning.ts";

export class DbConflictError extends Error {
  readonly status = 409;
  readonly code = "CONFLICT";

  constructor(message: string) {
    super(message);
    this.name = "DbConflictError";
  }
}

export class DbNotFoundError extends Error {
  readonly status = 404;
  readonly code = "NOT_FOUND";

  constructor(message: string) {
    super(message);
    this.name = "DbNotFoundError";
  }
}

export class DbValidationError extends Error {
  readonly status = 400;
  readonly code = "VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "DbValidationError";
  }
}

export type HydrateStatsFn = (ctx: {
  grouping: GroupingSummary;
  params: GroupingParams | null;
  assignments: GroupingAssignmentDetail[];
  excluded_members: MemberRecord[];
}) => GroupStats[] | Promise<GroupStats[]>;

interface GroupingAssignmentJoinRow {
  assignment_id: string;
  assignment_grouping_id: string;
  assignment_member_id: string;
  assignment_group_no: number;
  m_id: string;
  m_name: string;
  m_gender: Gender;
  m_birth_year: number | null;
  m_age: number | null;
  m_grade: string | null;
  m_attendance_rate: number | null;
  m_sunday_rate: number | null;
  m_prev_group: string | null;
  m_is_custom: number;
  m_active: number;
  m_can_lead?: number;
  m_created_at: string;
  m_updated_at: string;
}

function normalizeName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function assertValidGender(gender: unknown): void {
  if (gender !== undefined && gender !== null && gender !== "M" && gender !== "F") {
    throw new DbValidationError("성별은 'M', 'F' 또는 null이어야 합니다.");
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /UNIQUE constraint failed/i.test(err.message);
}

function parseGroupNames(raw: string, numGroups: number): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
      return parsed;
    }
  } catch {
    // Fallback below if stored JSON is malformed
  }
  return Array.from({ length: numGroups }, (_, idx) => `${idx + 1}조`);
}

function parseGroupingParams(raw: string | null): GroupingParams | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GroupingParams;
  } catch {
    return null;
  }
}

function computeBasicGroupStats(
  numGroups: number,
  groupNames: string[],
  params: GroupingParams | null,
  assignments: GroupingAssignmentDetail[]
): GroupStats[] {
  const criteria = params?.criteria ?? "overall";
  const byGroup = new Map<number, GroupingAssignmentDetail[]>();
  for (let g = 1; g <= numGroups; g++) {
    byGroup.set(g, []);
  }
  for (const a of assignments) {
    if (a.group_no >= 1 && a.group_no <= numGroups) {
      byGroup.get(a.group_no)?.push(a);
    }
  }

  const stats: GroupStats[] = [];
  for (let g = 1; g <= numGroups; g++) {
    const items = byGroup.get(g) ?? [];
    let maleCount = 0;
    let femaleCount = 0;
    let unknownGenderCount = 0;
    let attSum = 0;
    let attCount = 0;
    let ageSum = 0;
    let ageCount = 0;

    for (const item of items) {
      const m = item.member;
      if (!m) continue;
      if (m.gender === "M") maleCount++;
      else if (m.gender === "F") femaleCount++;
      else unknownGenderCount++;

      const rate = criteria === "sunday" ? m.sunday_rate : m.attendance_rate;
      if (typeof rate === "number" && Number.isFinite(rate)) {
        attSum += rate;
        attCount++;
      }
      if (typeof m.age === "number" && Number.isFinite(m.age)) {
        ageSum += m.age;
        ageCount++;
      }
    }

    const avgAttendance = attCount > 0 ? Math.round((attSum / attCount) * 10000) / 10000 : null;
    const avgAge = ageCount > 0 ? Math.round((ageSum / ageCount) * 10) / 10 : null;

    stats.push({
      group_no: g,
      group_name: groupNames[g - 1] ?? `${g}조`,
      size: items.length,
      male_count: maleCount,
      female_count: femaleCount,
      unknown_gender_count: unknownGenderCount,
      avg_attendance: avgAttendance,
      avg_score: avgAttendance !== null ? Math.round(avgAttendance * 1000) / 10 : undefined,
      avg_age: avgAge,
      prev_pairs_together: 0,
    });
  }

  return stats;
}

function rowToGroupingSummary(row: GroupingRow): GroupingSummary {
  const groupNames = parseGroupNames(row.group_names, row.num_groups);
  const params = parseGroupingParams(row.params);
  return {
    id: row.id,
    title: row.title ?? null,
    num_groups: row.num_groups,
    group_names: groupNames,
    score: row.score ?? null,
    criteria: params?.criteria,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function rowToMemberRecord(row: MemberRow): MemberRecord {
  return {
    id: row.id,
    name: row.name,
    gender: row.gender ?? null,
    birth_year: row.birth_year ?? null,
    age: row.age ?? null,
    grade: row.grade ?? null,
    attendance_rate: row.attendance_rate ?? null,
    sunday_rate: row.sunday_rate ?? null,
    prev_group: row.prev_group ?? null,
    is_custom: Boolean(row.is_custom),
    active: Boolean(row.active),
    can_lead: Boolean(row.can_lead),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listMembers(
  db: D1Database,
  opts?: { includeInactive?: boolean }
): Promise<MemberRecord[]> {
  const includeInactive = opts?.includeInactive === true;
  const stmt = includeInactive
    ? db.prepare("SELECT * FROM members ORDER BY COALESCE(prev_group, 'zzzz'), name").bind()
    : db
        .prepare("SELECT * FROM members WHERE active = 1 ORDER BY COALESCE(prev_group, 'zzzz'), name")
        .bind();
  const result = await stmt.all<MemberRow>();
  return (result.results ?? []).map(rowToMemberRecord);
}

export async function getMemberById(db: D1Database, id: string): Promise<MemberRecord | null> {
  const row = await db.prepare("SELECT * FROM members WHERE id = ?").bind(id).first<MemberRow>();
  return row ? rowToMemberRecord(row) : null;
}

export async function upsertMembers(
  db: D1Database,
  records: ParsedMemberRecord[]
): Promise<MemberRecord[]> {
  const existingRes = await db.prepare("SELECT * FROM members").bind().all<MemberRow>();
  const existingByName = new Map<string, MemberRow>();
  for (const row of existingRes.results ?? []) {
    existingByName.set(normalizeName(row.name), row);
  }

  const statements: D1PreparedStatement[] = [];
  const seenNames = new Set<string>();

  for (const record of records) {
    const name = normalizeName(record.name ?? "");
    if (!name) {
      throw new DbValidationError("멤버 이름은 비어 있을 수 없습니다.");
    }
    assertValidGender(record.gender);
    if (seenNames.has(name)) {
      continue;
    }
    seenNames.add(name);

    const existing = existingByName.get(name);
    if (existing) {
      statements.push(
        db
          .prepare(
            "UPDATE members SET gender = ?, birth_year = ?, age = ?, grade = ?, attendance_rate = ?, sunday_rate = ?, prev_group = ?, is_custom = 0, active = 1, updated_at = datetime('now') WHERE id = ?"
          )
          .bind(
            record.gender ?? null,
            record.birth_year ?? null,
            record.age ?? null,
            record.grade ?? null,
            record.attendance_rate ?? null,
            record.sunday_rate ?? null,
            record.prev_group ?? null,
            existing.id
          )
      );
    } else {
      const id = crypto.randomUUID();
      statements.push(
        db
          .prepare(
            "INSERT INTO members (id, name, gender, birth_year, age, grade, attendance_rate, sunday_rate, prev_group, is_custom, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)"
          )
          .bind(
            id,
            name,
            record.gender ?? null,
            record.birth_year ?? null,
            record.age ?? null,
            record.grade ?? null,
            record.attendance_rate ?? null,
            record.sunday_rate ?? null,
            record.prev_group ?? null
          )
      );
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  return listMembers(db);
}

export async function createCustomMember(
  db: D1Database,
  input: {
    name: string;
    gender?: Gender;
    age?: number | null;
    birth_year?: number | null;
    prev_group?: string | null;
  }
): Promise<MemberRecord> {
  const name = normalizeName(input.name ?? "");
  if (!name) {
    throw new DbValidationError("이름을 입력해 주세요.");
  }
  assertValidGender(input.gender);

  const duplicate = await db
    .prepare("SELECT id FROM members WHERE name = ?")
    .bind(name)
    .first<{ id: string }>();
  if (duplicate) {
    throw new DbConflictError(`이미 등록된 이름입니다: ${name}`);
  }

  const id = crypto.randomUUID();
  const prevGroup =
    typeof input.prev_group === "string" && input.prev_group.trim().length > 0
      ? input.prev_group.trim()
      : "신규";

  try {
    await db
      .prepare(
        "INSERT INTO members (id, name, gender, birth_year, age, prev_group, is_custom, active) VALUES (?, ?, ?, ?, ?, ?, 1, 1)"
      )
      .bind(
        id,
        name,
        input.gender ?? null,
        input.birth_year ?? null,
        input.age ?? null,
        prevGroup
      )
      .run();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new DbConflictError(`이미 등록된 이름입니다: ${name}`);
    }
    throw err;
  }

  const created = await getMemberById(db, id);
  if (!created) {
    throw new Error("생성된 멤버를 조회하지 못했습니다.");
  }
  return created;
}

export async function updateMember(
  db: D1Database,
  id: string,
  patch: {
    name?: string;
    gender?: Gender;
    age?: number | null;
    birth_year?: number | null;
    prev_group?: string | null;
    active?: boolean;
    can_lead?: boolean;
  }
): Promise<MemberRecord> {
  const existing = await db.prepare("SELECT * FROM members WHERE id = ?").bind(id).first<MemberRow>();
  if (!existing) {
    throw new DbNotFoundError(`멤버를 찾을 수 없습니다: ${id}`);
  }

  let nextName = existing.name;
  if (patch.name !== undefined) {
    const normalized = normalizeName(patch.name);
    if (!normalized) {
      throw new DbValidationError("이름은 비어 있을 수 없습니다.");
    }
    if (normalized !== existing.name) {
      const duplicate = await db
        .prepare("SELECT id FROM members WHERE name = ? AND id != ?")
        .bind(normalized, id)
        .first<{ id: string }>();
      if (duplicate) {
        throw new DbConflictError(`이미 등록된 이름입니다: ${normalized}`);
      }
    }
    nextName = normalized;
  }

  assertValidGender(patch.gender);

  const nextGender = patch.gender !== undefined ? patch.gender : existing.gender;
  const nextBirthYear = patch.birth_year !== undefined ? patch.birth_year : existing.birth_year;
  const nextAge = patch.age !== undefined ? patch.age : existing.age;
  const nextPrevGroup =
    patch.prev_group !== undefined
      ? typeof patch.prev_group === "string" && patch.prev_group.trim().length > 0
        ? patch.prev_group.trim()
        : null
      : existing.prev_group;
  const nextActive = patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active;
  const nextCanLead = patch.can_lead !== undefined ? (patch.can_lead ? 1 : 0) : (existing.can_lead ?? 0);

  try {
    await db
      .prepare(
        "UPDATE members SET name = ?, gender = ?, birth_year = ?, age = ?, prev_group = ?, active = ?, can_lead = ?, updated_at = datetime('now') WHERE id = ?"
      )
      .bind(nextName, nextGender, nextBirthYear, nextAge, nextPrevGroup, nextActive, nextCanLead, id)
      .run();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new DbConflictError(`이미 등록된 이름입니다: ${nextName}`);
    }
    throw err;
  }

  const updated = await getMemberById(db, id);
  if (!updated) {
    throw new DbNotFoundError(`멤버를 찾을 수 없습니다: ${id}`);
  }
  return updated;
}

export async function deleteMember(db: D1Database, id: string): Promise<void> {
  const res = await db.prepare("DELETE FROM members WHERE id = ?").bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) {
    throw new DbNotFoundError(`멤버를 찾을 수 없습니다: ${id}`);
  }
}

export async function batchUpdateDemographics(
  db: D1Database,
  payload: {
    items?: Array<{
      name: string;
      gender?: Gender;
      age?: number | null;
      birth_year?: number | null;
      can_lead?: boolean;
    }>;
    activeUpdates?: Array<{ id: string; active: boolean }>;
  }
): Promise<{ updated: number; members: MemberRecord[] }> {
  const existingRes = await db.prepare("SELECT * FROM members").bind().all<MemberRow>();
  const byName = new Map<string, MemberRow>();
  const byId = new Map<string, MemberRow>();
  for (const row of existingRes.results ?? []) {
    byName.set(normalizeName(row.name), row);
    byId.set(row.id, row);
  }

  const statements: D1PreparedStatement[] = [];
  const updatedMemberIds = new Set<string>();

  for (const item of payload.items ?? []) {
    const name = normalizeName(item.name ?? "");
    if (!name) {
      throw new DbValidationError("이름은 비어 있을 수 없습니다.");
    }
    assertValidGender(item.gender);

    const existing = byName.get(name);
    if (!existing) {
      continue;
    }

    const nextGender = item.gender !== undefined ? item.gender : existing.gender;
    const nextBirthYear = item.birth_year !== undefined ? item.birth_year : existing.birth_year;
    const nextAge = item.age !== undefined ? item.age : existing.age;
    const nextCanLead =
      item.can_lead !== undefined ? (item.can_lead ? 1 : 0) : (existing.can_lead ?? 0);

    statements.push(
      db
        .prepare(
          "UPDATE members SET gender = ?, birth_year = ?, age = ?, can_lead = ?, updated_at = datetime('now') WHERE id = ?"
        )
        .bind(nextGender, nextBirthYear, nextAge, nextCanLead, existing.id)
    );
    updatedMemberIds.add(existing.id);
  }

  for (const activeItem of payload.activeUpdates ?? []) {
    const existing = byId.get(activeItem.id);
    if (!existing) {
      continue;
    }
    statements.push(
      db
        .prepare("UPDATE members SET active = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(activeItem.active ? 1 : 0, existing.id)
    );
    updatedMemberIds.add(existing.id);
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  const members = await listMembers(db, { includeInactive: true });
  return {
    updated: updatedMemberIds.size,
    members,
  };
}

export async function mergeAttendanceMembers(
  db: D1Database,
  records: AttendanceSyncRecord[]
): Promise<{ inserted: number; updated: number; total: number; members: MemberRecord[] }> {
  const existingRes = await db.prepare("SELECT * FROM members").bind().all<MemberRow>();
  const existingByName = new Map<string, MemberRow>();
  for (const row of existingRes.results ?? []) {
    existingByName.set(normalizeName(row.name), row);
  }

  const statements: D1PreparedStatement[] = [];
  const seenNames = new Set<string>();
  let inserted = 0;
  let updated = 0;

  for (const record of records) {
    const name = normalizeName(record.name ?? "");
    if (!name) {
      throw new DbValidationError("멤버 이름은 비어 있을 수 없습니다.");
    }
    if (seenNames.has(name)) continue;
    seenNames.add(name);

    const existing = existingByName.get(name);
    if (existing) {
      const nextPrevGroup = record.prev_group ?? existing.prev_group;
      statements.push(
        db
          .prepare(
            "UPDATE members SET prev_group = ?, attendance_rate = ?, sunday_rate = ?, is_custom = 0, updated_at = datetime('now') WHERE id = ?"
          )
          .bind(
            nextPrevGroup ?? null,
            record.attendance_rate ?? null,
            record.sunday_rate ?? null,
            existing.id
          )
      );
      updated += 1;
    } else {
      const id = crypto.randomUUID();
      statements.push(
        db
          .prepare(
            "INSERT INTO members (id, name, gender, birth_year, age, grade, attendance_rate, sunday_rate, prev_group, is_custom, active) VALUES (?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, 0, 1)"
          )
          .bind(
            id,
            name,
            record.attendance_rate ?? null,
            record.sunday_rate ?? null,
            record.prev_group ?? null
          )
      );
      inserted += 1;
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  const members = await listMembers(db, { includeInactive: true });
  return { inserted, updated, total: seenNames.size, members };
}

export async function mergeDemographicsMembers(
  db: D1Database,
  records: DemographicsSyncRecord[]
): Promise<{ inserted: number; updated: number; total: number; members: MemberRecord[] }> {
  const existingRes = await db.prepare("SELECT * FROM members").bind().all<MemberRow>();
  const existingByName = new Map<string, MemberRow>();
  for (const row of existingRes.results ?? []) {
    existingByName.set(normalizeName(row.name), row);
  }

  const statements: D1PreparedStatement[] = [];
  const seenNames = new Set<string>();
  let inserted = 0;
  let updated = 0;

  for (const record of records) {
    const name = normalizeName(record.name ?? "");
    if (!name) {
      throw new DbValidationError("멤버 이름은 비어 있을 수 없습니다.");
    }
    assertValidGender(record.gender);
    if (seenNames.has(name)) continue;
    seenNames.add(name);

    const existing = existingByName.get(name);
    if (existing) {
      const nextGender = record.gender !== null ? record.gender : existing.gender;
      const hasAgeUpdate = record.age !== null || record.birth_year !== null;
      const nextBirthYear = hasAgeUpdate ? record.birth_year : existing.birth_year;
      const nextAge = hasAgeUpdate ? record.age : existing.age;
      const nextPrevGroup =
        record.prev_group && (!existing.prev_group || existing.prev_group === "신규")
          ? record.prev_group
          : existing.prev_group;

      statements.push(
        db
          .prepare(
            "UPDATE members SET gender = ?, birth_year = ?, age = ?, prev_group = ?, updated_at = datetime('now') WHERE id = ?"
          )
          .bind(nextGender ?? null, nextBirthYear ?? null, nextAge ?? null, nextPrevGroup ?? null, existing.id)
      );
      updated += 1;
    } else {
      const id = crypto.randomUUID();
      statements.push(
        db
          .prepare(
            "INSERT INTO members (id, name, gender, birth_year, age, grade, attendance_rate, sunday_rate, prev_group, is_custom, active) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, 0, 1)"
          )
          .bind(
            id,
            name,
            record.gender ?? null,
            record.birth_year ?? null,
            record.age ?? null,
            record.prev_group ?? null
          )
      );
      inserted += 1;
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  const members = await listMembers(db, { includeInactive: true });
  return { inserted, updated, total: seenNames.size, members };
}

async function validateGroupingAssignments(
  db: D1Database,
  numGroups: number,
  groupNames: string[],
  assignments: Array<{ member_id: string; group_no: number }>
): Promise<void> {
  if (!Number.isInteger(numGroups) || numGroups < 1) {
    throw new DbValidationError("조 개수는 1 이상의 정수여야 합니다.");
  }
  if (!Array.isArray(groupNames) || groupNames.length !== numGroups) {
    throw new DbValidationError(`조 이름은 ${numGroups}개여야 합니다.`);
  }
  for (const gName of groupNames) {
    if (typeof gName !== "string" || gName.trim().length === 0) {
      throw new DbValidationError("조 이름은 비어 있을 수 없습니다.");
    }
  }
  if (!Array.isArray(assignments)) {
    throw new DbValidationError("배정 목록이 올바르지 않습니다.");
  }

  const seenMemberIds = new Set<string>();
  for (const a of assignments) {
    if (!a.member_id || typeof a.member_id !== "string") {
      throw new DbValidationError("유효하지 않은 member_id 입니다.");
    }
    if (seenMemberIds.has(a.member_id)) {
      throw new DbValidationError(`중복된 member_id 입니다: ${a.member_id}`);
    }
    seenMemberIds.add(a.member_id);

    if (!Number.isInteger(a.group_no) || a.group_no < 0 || a.group_no > numGroups) {
      throw new DbValidationError(
        `group_no는 0 이상 ${numGroups} 이하의 정수여야 합니다: ${a.group_no}`
      );
    }
  }

  if (assignments.length > 0) {
    const memberRows = await db.prepare("SELECT id FROM members").bind().all<{ id: string }>();
    const validIds = new Set((memberRows.results ?? []).map((r) => r.id));
    for (const a of assignments) {
      if (!validIds.has(a.member_id)) {
        throw new DbValidationError(`존재하지 않는 member_id 입니다: ${a.member_id}`);
      }
    }
  }
}

export async function saveGrouping(
  db: D1Database,
  input: SaveGroupingInput,
  hydrateStatsFn?: HydrateStatsFn
): Promise<GroupingDetail> {
  await validateGroupingAssignments(db, input.num_groups, input.group_names, input.assignments);

  const id = crypto.randomUUID();
  const title = input.title ?? null;
  const groupNamesJson = JSON.stringify(input.group_names.map((n) => n.trim()));
  const paramsJson = JSON.stringify(input.params);

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        "INSERT INTO groupings (id, title, num_groups, group_names, params, score) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .bind(id, title, input.num_groups, groupNamesJson, paramsJson, input.score),
  ];

  for (const a of input.assignments) {
    statements.push(
      db
        .prepare(
          "INSERT INTO grouping_assignments (id, grouping_id, member_id, group_no) VALUES (?, ?, ?, ?)"
        )
        .bind(crypto.randomUUID(), id, a.member_id, a.group_no)
    );
  }

  await db.batch(statements);

  const saved = await getGrouping(db, id, hydrateStatsFn);
  if (!saved) {
    throw new Error("저장된 조편성을 조회하지 못했습니다.");
  }
  return saved;
}

export async function listGroupings(db: D1Database): Promise<GroupingSummary[]> {
  const res = await db
    .prepare("SELECT * FROM groupings ORDER BY created_at DESC, rowid DESC")
    .bind()
    .all<GroupingRow>();
  return (res.results ?? []).map(rowToGroupingSummary);
}

export async function listGroupingNumGroupsChronological(db: D1Database): Promise<number[]> {
  const res = await db
    .prepare("SELECT num_groups FROM groupings ORDER BY created_at ASC, rowid ASC")
    .bind()
    .all<{ num_groups: number }>();
  return (res.results ?? []).map((row) => row.num_groups);
}

export async function buildNextDefaultGroupingTitle(
  db: D1Database,
  numGroups: number,
  date: Date = new Date()
): Promise<string> {
  const historyNumGroups = await listGroupingNumGroupsChronological(db);
  const version = computeNextGroupingVersion(historyNumGroups, numGroups);
  return formatDefaultGroupingTitle(version, numGroups, date);
}

export async function getGrouping(
  db: D1Database,
  id: string,
  hydrateStatsFn?: HydrateStatsFn
): Promise<GroupingDetail | null> {
  const groupingRow = await db
    .prepare("SELECT * FROM groupings WHERE id = ?")
    .bind(id)
    .first<GroupingRow>();
  if (!groupingRow) {
    return null;
  }

  const summary = rowToGroupingSummary(groupingRow);
  const params = parseGroupingParams(groupingRow.params);

  const joined = await db
    .prepare(
      "SELECT ga.id AS assignment_id, ga.grouping_id AS assignment_grouping_id, ga.member_id AS assignment_member_id, ga.group_no AS assignment_group_no, m.id AS m_id, m.name AS m_name, m.gender AS m_gender, m.birth_year AS m_birth_year, m.age AS m_age, m.grade AS m_grade, m.attendance_rate AS m_attendance_rate, m.sunday_rate AS m_sunday_rate, m.prev_group AS m_prev_group, m.is_custom AS m_is_custom, m.active AS m_active, m.can_lead AS m_can_lead, m.created_at AS m_created_at, m.updated_at AS m_updated_at FROM grouping_assignments ga INNER JOIN members m ON m.id = ga.member_id WHERE ga.grouping_id = ? ORDER BY ga.group_no ASC, m.name ASC"
    )
    .bind(id)
    .all<GroupingAssignmentJoinRow>();

  const assignments: GroupingAssignmentDetail[] = [];
  const excludedMembers: MemberRecord[] = [];

  for (const row of joined.results ?? []) {
    const member = rowToMemberRecord({
      id: row.m_id,
      name: row.m_name,
      gender: row.m_gender,
      birth_year: row.m_birth_year,
      age: row.m_age,
      grade: row.m_grade,
      attendance_rate: row.m_attendance_rate,
      sunday_rate: row.m_sunday_rate,
      prev_group: row.m_prev_group,
      is_custom: row.m_is_custom,
      active: row.m_active,
      can_lead: row.m_can_lead,
      created_at: row.m_created_at,
      updated_at: row.m_updated_at,
    });

    if (row.assignment_group_no === 0) {
      excludedMembers.push(member);
    } else {
      assignments.push({
        member_id: row.assignment_member_id,
        group_no: row.assignment_group_no,
        member,
      });
    }
  }

  const stats = hydrateStatsFn
    ? await hydrateStatsFn({
        grouping: summary,
        params,
        assignments,
        excluded_members: excludedMembers,
      })
    : computeBasicGroupStats(summary.num_groups, summary.group_names, params, assignments);

  return {
    ...summary,
    params,
    assignments,
    excluded_members: excludedMembers,
    stats,
  };
}

export async function getLatestGrouping(
  db: D1Database,
  hydrateStatsFn?: HydrateStatsFn
): Promise<GroupingDetail | null> {
  const row = await db
    .prepare("SELECT id FROM groupings ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind()
    .first<{ id: string }>();
  if (!row) {
    return null;
  }
  return getGrouping(db, row.id, hydrateStatsFn);
}

export async function updateGroupingManual(
  db: D1Database,
  id: string,
  input: UpdateGroupingAssignmentsInput,
  hydrateStatsFn?: HydrateStatsFn
): Promise<GroupingDetail> {
  const existing = await db
    .prepare("SELECT * FROM groupings WHERE id = ?")
    .bind(id)
    .first<GroupingRow>();
  if (!existing) {
    throw new DbNotFoundError(`조편성을 찾을 수 없습니다: ${id}`);
  }

  await validateGroupingAssignments(db, existing.num_groups, input.group_names, input.assignments);

  const nextTitle = input.title !== undefined ? input.title : existing.title;
  const groupNamesJson = JSON.stringify(input.group_names.map((n) => n.trim()));
  const paramsJson = JSON.stringify(input.params);

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        "UPDATE groupings SET title = ?, group_names = ?, params = ?, score = ?, updated_at = datetime('now') WHERE id = ?"
      )
      .bind(nextTitle, groupNamesJson, paramsJson, input.score, id),
    db.prepare("DELETE FROM grouping_assignments WHERE grouping_id = ?").bind(id),
  ];

  for (const a of input.assignments) {
    statements.push(
      db
        .prepare(
          "INSERT INTO grouping_assignments (id, grouping_id, member_id, group_no) VALUES (?, ?, ?, ?)"
        )
        .bind(crypto.randomUUID(), id, a.member_id, a.group_no)
    );
  }

  await db.batch(statements);

  const updated = await getGrouping(db, id, hydrateStatsFn);
  if (!updated) {
    throw new DbNotFoundError(`조편성을 찾을 수 없습니다: ${id}`);
  }
  return updated;
}

export const updateGroupingAssignments = updateGroupingManual;

export async function deleteGrouping(db: D1Database, id: string): Promise<void> {
  const res = await db.prepare("DELETE FROM groupings WHERE id = ?").bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) {
    throw new DbNotFoundError(`조편성을 찾을 수 없습니다: ${id}`);
  }
}

export async function buildPrevPairsFromDb(
  db: D1Database,
  opts?: { excludeGroupingId?: string }
): Promise<Array<[string, string]>> {
  const latest = opts?.excludeGroupingId
    ? await db
        .prepare(
          "SELECT id FROM groupings WHERE id != ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
        )
        .bind(opts.excludeGroupingId)
        .first<{ id: string }>()
    : await db
        .prepare("SELECT id FROM groupings ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .bind()
        .first<{ id: string }>();

  if (!latest) {
    return [];
  }

  const rows = await db
    .prepare(
      "SELECT ga.group_no, m.name FROM grouping_assignments ga INNER JOIN members m ON m.id = ga.member_id WHERE ga.grouping_id = ? AND ga.group_no >= 1 ORDER BY ga.group_no ASC, m.name ASC"
    )
    .bind(latest.id)
    .all<{ group_no: number; name: string }>();

  const byGroup = new Map<number, string[]>();
  for (const r of rows.results ?? []) {
    const list = byGroup.get(r.group_no);
    if (list) {
      list.push(r.name);
    } else {
      byGroup.set(r.group_no, [r.name]);
    }
  }

  const pairs: Array<[string, string]> = [];
  for (const names of byGroup.values()) {
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        pairs.push([names[i], names[j]]);
      }
    }
  }

  return pairs;
}

export async function resetAllData(
  db: D1Database
): Promise<{ deletedMembers: number; deletedGroupings: number }> {
  const [memCountRow, grpCountRow] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS cnt FROM members").bind().first<{ cnt: number }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM groupings").bind().first<{ cnt: number }>(),
  ]);

  await db.batch([
    db.prepare("DELETE FROM grouping_assignments").bind(),
    db.prepare("DELETE FROM groupings").bind(),
    db.prepare("DELETE FROM members").bind(),
  ]);

  return {
    deletedMembers: memCountRow?.cnt ?? 0,
    deletedGroupings: grpCountRow?.cnt ?? 0,
  };
}
