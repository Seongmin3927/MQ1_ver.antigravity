import type {
  AttendanceCriteria,
  Gender,
  GroupStats,
  GroupingAssignment,
  GroupingAssignmentDetail,
  GroupingDetail,
  GroupingMember,
  GroupingParams,
  GroupingSummary,
  GroupingWeights,
  LockedGroupInput,
  ManualAssignmentInput,
  MemberRecord,
  ParsedMemberRecord,
} from "../core/types.ts";
import {
  MAX_UPLOAD_BYTES,
  mapGender,
  normalizeName,
  parseDemographicsSheet,
  parseAndMerge,
  splitAgeBirth,
} from "../core/parsing.ts";
import {
  DEFAULT_WEIGHTS,
  assignGroups,
  buildPrevPairs,
  normalizePrevPairs,
  scoreAssignment,
} from "../core/grouping.ts";
import {
  computeNextGroupingVersion,
  formatDefaultGroupingTitle,
} from "../core/versioning.ts";
import {
  buildAppsScriptFetchUrl,
  parseAppsScriptAttendancePayload,
  parseAppsScriptDemographicsPayload,
  validateAppsScriptUrl,
} from "../core/apps-script.ts";

interface StoredGrouping {
  id: string;
  title: string | null;
  num_groups: number;
  group_names: string[];
  params: GroupingParams | null;
  score: number | null;
  assignments: GroupingAssignment[];
  created_at: string;
  updated_at: string;
}

interface StandaloneDbState {
  version: 1;
  members: MemberRecord[];
  groupings: StoredGrouping[]; // chronological order: oldest -> newest
}

const DB_STORAGE_KEY = "mq1_standalone_db_v1";
let memoryFallbackDb: StandaloneDbState | null = null;

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    try {
      return crypto.randomUUID();
    } catch {
      // Fallback for non-secure file:// contexts
    }
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function nowIso(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function emptyDb(): StandaloneDbState {
  return { version: 1, members: [], groupings: [] };
}

function loadDb(): StandaloneDbState {
  try {
    const raw = window.localStorage.getItem(DB_STORAGE_KEY);
    if (!raw) return memoryFallbackDb ? structuredClone(memoryFallbackDb) : emptyDb();
    const parsed = JSON.parse(raw) as Partial<StandaloneDbState>;
    return {
      version: 1,
      members: Array.isArray(parsed.members) ? parsed.members : [],
      groupings: Array.isArray(parsed.groupings) ? parsed.groupings : [],
    };
  } catch {
    return memoryFallbackDb ? structuredClone(memoryFallbackDb) : emptyDb();
  }
}

function saveDb(db: StandaloneDbState): void {
  memoryFallbackDb = structuredClone(db);
  try {
    window.localStorage.setItem(DB_STORAGE_KEY, JSON.stringify(db));
  } catch {
    // Ignore quota or file:// storage restriction; memoryFallbackDb retains state
  }
}

function sortMembers(members: MemberRecord[]): MemberRecord[] {
  return [...members].sort((a, b) => {
    const ga = a.prev_group ?? "zzzz";
    const gb = b.prev_group ?? "zzzz";
    if (ga !== gb) return ga.localeCompare(gb, "ko");
    return a.name.localeCompare(b.name, "ko");
  });
}

function makeError(status: number, message: string, code = "VALIDATION_ERROR"): Error & { status: number; code: string } {
  const err = new Error(message) as Error & { status: number; code: string };
  err.status = status;
  err.code = code;
  return err;
}

function buildPrevPairsFromDbState(
  db: StandaloneDbState,
  members: GroupingMember[],
  excludeGroupingId?: string
): Set<string> {
  const candidates = excludeGroupingId
    ? db.groupings.filter((g) => g.id !== excludeGroupingId)
    : db.groupings;
  const latest = candidates.length > 0 ? candidates[candidates.length - 1] : null;
  if (latest) {
    const memberById = new Map(db.members.map((m) => [m.id, m]));
    const byGroup = new Map<number, string[]>();
    for (const a of latest.assignments) {
      if (a.group_no < 1) continue;
      const m = memberById.get(a.member_id);
      if (!m) continue;
      const list = byGroup.get(a.group_no);
      if (list) list.push(m.name);
      else byGroup.set(a.group_no, [m.name]);
    }
    const pairs: Array<[string, string]> = [];
    for (const names of byGroup.values()) {
      for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
          pairs.push([names[i], names[j]]);
        }
      }
    }
    if (pairs.length > 0) {
      return normalizePrevPairs(pairs);
    }
  }
  return buildPrevPairs(members);
}

function hydrateGroupingDetail(
  db: StandaloneDbState,
  stored: StoredGrouping
): GroupingDetail {
  const memberById = new Map(db.members.map((m) => [m.id, m]));
  const assignments: GroupingAssignmentDetail[] = [];
  const excludedMembers: MemberRecord[] = [];
  const assignedMembers: GroupingMember[] = [];
  const assign0Based: number[] = [];

  for (const a of stored.assignments) {
    const member = memberById.get(a.member_id);
    if (!member) continue;
    if (a.group_no === 0) {
      excludedMembers.push(member);
    } else if (a.group_no >= 1 && a.group_no <= stored.num_groups) {
      assignments.push({
        member_id: a.member_id,
        group_no: a.group_no,
        member,
      });
      assignedMembers.push(member);
      assign0Based.push(a.group_no - 1);
    }
  }

  assignments.sort((a, b) => {
    if (a.group_no !== b.group_no) return a.group_no - b.group_no;
    return (a.member?.name ?? "").localeCompare(b.member?.name ?? "", "ko");
  });

  const criteria: AttendanceCriteria = stored.params?.criteria ?? "overall";
  const prevPairs = buildPrevPairsFromDbState(db, assignedMembers, stored.id);
  const scored = scoreAssignment(assignedMembers, assign0Based, stored.num_groups, {
    criteria,
    prevPairs,
    weights: stored.params?.weights,
    groupNames: stored.group_names,
  });

  const stats: GroupStats[] = scored.stats;

  return {
    id: stored.id,
    title: stored.title,
    num_groups: stored.num_groups,
    group_names: [...stored.group_names],
    score: stored.score,
    criteria,
    created_at: stored.created_at,
    updated_at: stored.updated_at,
    params: stored.params,
    assignments,
    excluded_members: excludedMembers,
    stats,
  };
}

function toGroupingSummary(stored: StoredGrouping): GroupingSummary {
  return {
    id: stored.id,
    title: stored.title,
    num_groups: stored.num_groups,
    group_names: [...stored.group_names],
    score: stored.score,
    criteria: stored.params?.criteria,
    created_at: stored.created_at,
    updated_at: stored.updated_at,
  };
}

function nextDefaultTitle(db: StandaloneDbState, numGroups: number): string {
  const historyNumGroups = db.groupings.map((g) => g.num_groups);
  const version = computeNextGroupingVersion(historyNumGroups, numGroups);
  return formatDefaultGroupingTitle(version, numGroups);
}

function upsertParsedMembers(db: StandaloneDbState, records: ParsedMemberRecord[]): MemberRecord[] {
  const byName = new Map(db.members.map((m) => [normalizeName(m.name), m]));
  const seen = new Set<string>();
  const ts = nowIso();

  for (const r of records) {
    const name = normalizeName(r.name ?? "");
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const existing = byName.get(name);
    if (existing) {
      existing.gender = r.gender ?? null;
      existing.birth_year = r.birth_year ?? null;
      existing.age = r.age ?? null;
      existing.grade = r.grade ?? null;
      existing.attendance_rate = r.attendance_rate ?? null;
      existing.sunday_rate = r.sunday_rate ?? null;
      existing.prev_group = r.prev_group ?? null;
      existing.is_custom = false;
      existing.active = true;
      existing.updated_at = ts;
    } else {
      const created: MemberRecord = {
        id: generateUuid(),
        name,
        gender: r.gender ?? null,
        birth_year: r.birth_year ?? null,
        age: r.age ?? null,
        grade: r.grade ?? null,
        attendance_rate: r.attendance_rate ?? null,
        sunday_rate: r.sunday_rate ?? null,
        prev_group: r.prev_group ?? null,
        is_custom: false,
        active: true,
        can_lead: false,
        created_at: ts,
        updated_at: ts,
      };
      db.members.push(created);
      byName.set(name, created);
    }
  }
  return sortMembers(db.members);
}

function parseJsonOption(options: RequestInit): Record<string, unknown> {
  if (!options.body || typeof options.body !== "string") return {};
  try {
    const parsed = JSON.parse(options.body) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw makeError(400, "JSON 요청 본문이 올바르지 않습니다.");
  }
}

export async function standaloneApiFetch(url: string, options: RequestInit = {}): Promise<unknown> {
  const method = (options.method || "GET").toUpperCase();
  const parsedUrl = new URL(url, "http://standalone.local");
  const pathname = parsedUrl.pathname;

  const db = loadDb();

  // 1. GET /api/health
  if (pathname === "/api/health" && method === "GET") {
    return {
      ok: true,
      db: "local",
      memberCount: db.members.length,
    };
  }

  // 2. POST /api/reset
  if (pathname === "/api/reset" && method === "POST") {
    const deletedMembers = db.members.length;
    const deletedGroupings = db.groupings.length;
    saveDb(emptyDb());
    return { ok: true, deletedMembers, deletedGroupings };
  }

  // 3. POST /api/upload
  if (pathname === "/api/upload" && method === "POST") {
    const formData = options.body as FormData;
    if (!(formData instanceof FormData)) {
      throw makeError(400, "multipart/form-data 형식으로 파일을 업로드해 주세요.");
    }
    const membersFile = formData.get("members_file");
    const attendanceFile = formData.get("attendance_file");
    if (!(membersFile instanceof File) || !(attendanceFile instanceof File)) {
      throw makeError(400, "인적사항 파일과 출석부 파일을 모두 선택해 주세요.");
    }
    if (membersFile.size > MAX_UPLOAD_BYTES || attendanceFile.size > MAX_UPLOAD_BYTES) {
      throw makeError(413, "파일 크기가 5MB 제한을 초과했습니다.");
    }
    const [memBuf, attBuf] = await Promise.all([
      membersFile.arrayBuffer(),
      attendanceFile.arrayBuffer(),
    ]);
    const parsed = await parseAndMerge(new Uint8Array(memBuf), new Uint8Array(attBuf), {
      membersFilename: membersFile.name,
      attendanceFilename: attendanceFile.name,
    });
    const members = upsertParsedMembers(db, parsed);
    saveDb(db);
    return { count: parsed.length, members };
  }

  // 4. GET /api/members
  if (pathname === "/api/members" && method === "GET") {
    const includeInactive = parsedUrl.searchParams.get("includeInactive") === "true";
    const list = includeInactive ? db.members : db.members.filter((m) => m.active);
    return { members: sortMembers(list) };
  }

  // 5. POST /api/members
  if (pathname === "/api/members" && method === "POST") {
    const body = parseJsonOption(options);
    const name = normalizeName(String(body.name ?? ""));
    if (!name) throw makeError(400, "이름을 입력해 주세요.");
    if (db.members.some((m) => normalizeName(m.name) === name)) {
      throw makeError(409, `이미 등록된 이름입니다: ${name}`, "CONFLICT");
    }
    const gender = mapGender(body.gender);
    const { age, birth_year } = splitAgeBirth(body.age_or_birth_year);
    const prevGroup =
      typeof body.prev_group === "string" && body.prev_group.trim().length > 0
        ? body.prev_group.trim()
        : "신규";
    const ts = nowIso();
    const member: MemberRecord = {
      id: generateUuid(),
      name,
      gender,
      birth_year,
      age,
      grade: null,
      attendance_rate: null,
      sunday_rate: null,
      prev_group: prevGroup,
      is_custom: true,
      active: true,
      can_lead: false,
      created_at: ts,
      updated_at: ts,
    };
    db.members.push(member);
    saveDb(db);
    return { member };
  }

  // 6. POST /api/members/demographics-batch
  if (pathname === "/api/members/demographics-batch" && method === "POST") {
    const byName = new Map(db.members.map((m) => [normalizeName(m.name), m]));
    const byId = new Map(db.members.map((m) => [m.id, m]));
    const ts = nowIso();
    const updatedIds = new Set<string>();

    if (options.body instanceof FormData) {
      const file = options.body.get("file");
      if (!(file instanceof File)) {
        throw makeError(400, "업로드할 파일이 필요합니다.");
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      const rows = await parseDemographicsSheet(buf, file.name);
      for (const item of rows) {
        const target = byName.get(normalizeName(item.name));
        if (!target) continue;
        if (item.gender !== null) target.gender = item.gender;
        if (item.age_or_birth_year !== null) {
          const { age, birth_year } = splitAgeBirth(item.age_or_birth_year);
          target.age = age;
          target.birth_year = birth_year;
        }
        target.updated_at = ts;
        updatedIds.add(target.id);
      }
    } else {
      const body = parseJsonOption(options);
      const items = Array.isArray(body.items) ? body.items : [];
      const activeUpdates = Array.isArray(body.activeUpdates) ? body.activeUpdates : [];

      for (const raw of items) {
        const item = raw as Record<string, unknown>;
        const name = normalizeName(String(item.name ?? ""));
        const target = byName.get(name);
        if (!target) continue;
        if ("gender" in item) {
          target.gender = item.gender === null ? null : mapGender(item.gender);
        }
        if ("age_or_birth_year" in item) {
          const { age, birth_year } = splitAgeBirth(item.age_or_birth_year);
          target.age = age;
          target.birth_year = birth_year;
        }
        if ("can_lead" in item && typeof item.can_lead === "boolean") {
          target.can_lead = item.can_lead;
        }
        target.updated_at = ts;
        updatedIds.add(target.id);
      }

      for (const rawAct of activeUpdates) {
        const act = rawAct as Record<string, unknown>;
        const target = byId.get(String(act.id ?? ""));
        if (!target) continue;
        target.active = Boolean(act.active);
        target.updated_at = ts;
        updatedIds.add(target.id);
      }
    }

    saveDb(db);
    return { updated: updatedIds.size, members: sortMembers(db.members) };
  }

  // 7. PATCH / DELETE /api/members/:id
  if (pathname.startsWith("/api/members/")) {
    const id = decodeURIComponent(pathname.slice("/api/members/".length));
    const idx = db.members.findIndex((m) => m.id === id);
    if (idx === -1) throw makeError(404, `멤버를 찾을 수 없습니다: ${id}`, "NOT_FOUND");

    if (method === "DELETE") {
      db.members.splice(idx, 1);
      for (const g of db.groupings) {
        g.assignments = g.assignments.filter((a) => a.member_id !== id);
      }
      saveDb(db);
      return { ok: true };
    }

    if (method === "PATCH") {
      const body = parseJsonOption(options);
      const target = db.members[idx];
      if (typeof body.name === "string") {
        const nextName = normalizeName(body.name);
        if (!nextName) throw makeError(400, "이름은 비어 있을 수 없습니다.");
        if (db.members.some((m) => m.id !== id && normalizeName(m.name) === nextName)) {
          throw makeError(409, `이미 등록된 이름입니다: ${nextName}`, "CONFLICT");
        }
        target.name = nextName;
      }
      if ("gender" in body) target.gender = body.gender === null ? null : mapGender(body.gender);
      if ("age_or_birth_year" in body) {
        const { age, birth_year } = splitAgeBirth(body.age_or_birth_year);
        target.age = age;
        target.birth_year = birth_year;
      }
      if ("prev_group" in body) {
        target.prev_group =
          typeof body.prev_group === "string" && body.prev_group.trim().length > 0
            ? body.prev_group.trim()
            : null;
      }
      if (typeof body.active === "boolean") target.active = body.active;
      if (typeof body.can_lead === "boolean") target.can_lead = body.can_lead;
      target.updated_at = nowIso();
      saveDb(db);
      return { member: target };
    }
  }

  // 8. GET /api/groupings
  if (pathname === "/api/groupings" && method === "GET") {
    return {
      groupings: [...db.groupings].reverse().map(toGroupingSummary),
    };
  }

  // 9. GET /api/groupings/latest
  if (pathname === "/api/groupings/latest" && method === "GET") {
    const latest = db.groupings.length > 0 ? db.groupings[db.groupings.length - 1] : null;
    return {
      grouping: latest ? hydrateGroupingDetail(db, latest) : null,
    };
  }

  // 10. POST /api/groupings/auto
  if (pathname === "/api/groupings/auto" && method === "POST") {
    const body = parseJsonOption(options);
    const k = body.num_groups;
    if (typeof k !== "number" || !Number.isInteger(k) || k < 1) {
      throw makeError(400, "조 개수는 1 이상의 정수여야 합니다.");
    }
    const criteria: AttendanceCriteria = body.criteria === "sunday" ? "sunday" : "overall";
    const seed = typeof body.seed === "number" && Number.isFinite(body.seed) ? body.seed : undefined;
    const weights =
      body.weights && typeof body.weights === "object"
        ? (body.weights as Partial<GroupingWeights>)
        : undefined;

    if (db.members.length === 0) {
      throw makeError(400, "먼저 명단을 업로드해 주세요.");
    }

    let eligible: MemberRecord[];
    let excluded: MemberRecord[];
    if (Array.isArray(body.excluded_ids)) {
      const excludedSet = new Set(body.excluded_ids.map((v) => String(v)));
      eligible = db.members.filter((m) => !excludedSet.has(m.id));
      excluded = db.members.filter((m) => excludedSet.has(m.id));
    } else {
      eligible = db.members.filter((m) => m.active);
      excluded = db.members.filter((m) => !m.active);
    }

    if (eligible.length === 0) {
      throw makeError(400, "편성 대상 인원이 없습니다. 인원 추가·제외를 확인해 주세요.");
    }
    if (k > eligible.length) {
      throw makeError(400, "조 개수가 편성 대상 인원수보다 많을 수 없습니다.");
    }

    let lockedGroups: LockedGroupInput[] | undefined;
    let lockedGroupNos: number[] = [];
    if (Array.isArray(body.locked_groups) && body.locked_groups.length > 0) {
      lockedGroups = body.locked_groups as LockedGroupInput[];
      lockedGroupNos = lockedGroups.map((lg) => lg.group_no).sort((a, b) => a - b);
      if (lockedGroupNos.length >= k) {
        throw makeError(
          400,
          "모든 조가 잠겨 있어 자동 조 편성을 실행할 수 없습니다. 최소 1개 조의 잠금을 해제해 주세요."
        );
      }
    }

    const groupNames =
      Array.isArray(body.group_names) &&
      body.group_names.length === k &&
      body.group_names.every((n) => typeof n === "string" && n.trim().length > 0)
        ? body.group_names.map((n) => String(n).trim())
        : Array.from({ length: k }, (_, idx) => `${idx + 1}조`);

    const prevPairs = buildPrevPairsFromDbState(db, eligible);
    const result = assignGroups(eligible, k, {
      prevPairs,
      criteria,
      weights,
      seed,
      groupNames,
      lockedGroups,
    });

    const assignments: GroupingAssignment[] = [
      ...result.assignments,
      ...excluded.map((m) => ({ member_id: m.id, group_no: 0 })),
    ];

    let preservedLeaders: Record<string, string> | undefined;
    if (lockedGroups && lockedGroups.length > 0 && body.leaders && typeof body.leaders === "object") {
      const lockedMembersByGroup = new Map(
        lockedGroups.map((lg) => [lg.group_no, new Set(lg.member_ids)])
      );
      const nextLeaders: Record<string, string> = {};
      for (const [key, memberId] of Object.entries(body.leaders as Record<string, unknown>)) {
        const gNo = Number(key);
        const set = lockedMembersByGroup.get(gNo);
        if (set && typeof memberId === "string" && set.has(memberId)) {
          nextLeaders[String(gNo)] = memberId;
        }
      }
      if (Object.keys(nextLeaders).length > 0) preservedLeaders = nextLeaders;
    }

    const title =
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : nextDefaultTitle(db, k);

    const ts = nowIso();
    const stored: StoredGrouping = {
      id: generateUuid(),
      title,
      num_groups: k,
      group_names: groupNames,
      params: {
        weights: result.weights,
        seed: result.seed,
        cost_breakdown: result.cost_breakdown,
        criteria,
        prev_pairs_total: result.prev_pairs_total,
        prev_pairs_together: result.prev_pairs_together,
        ...(lockedGroupNos.length > 0 ? { locked_groups: lockedGroupNos } : {}),
        ...(preservedLeaders ? { leaders: preservedLeaders } : {}),
      },
      score: result.score,
      assignments,
      created_at: ts,
      updated_at: ts,
    };

    db.groupings.push(stored);
    saveDb(db);
    return { grouping: hydrateGroupingDetail(db, stored) };
  }

  // 11. POST /api/groupings (manual snapshot save)
  if (pathname === "/api/groupings" && method === "POST") {
    const body = parseJsonOption(options);
    const numGroups = body.num_groups;
    if (typeof numGroups !== "number" || !Number.isInteger(numGroups) || numGroups < 1) {
      throw makeError(400, "조 개수는 1 이상의 정수여야 합니다.");
    }
    if (!Array.isArray(body.group_names) || body.group_names.length !== numGroups) {
      throw makeError(400, `조 이름은 ${numGroups}개여야 합니다.`);
    }
    const groupNames = body.group_names.map((n) => String(n ?? "").trim());
    if (groupNames.some((n) => !n)) throw makeError(400, "조 이름은 비어 있을 수 없습니다.");

    const rawAssignments = Array.isArray(body.assignments)
      ? (body.assignments as ManualAssignmentInput[])
      : [];
    const memberById = new Map(db.members.map((m) => [m.id, m]));
    const assignedMembers: GroupingMember[] = [];
    const assign0Based: number[] = [];
    const assignments: GroupingAssignment[] = [];

    for (const a of rawAssignments) {
      const m = memberById.get(a.member_id);
      if (!m) continue;
      assignments.push({ member_id: a.member_id, group_no: a.group_no });
      if (a.group_no >= 1 && a.group_no <= numGroups) {
        assignedMembers.push(m);
        assign0Based.push(a.group_no - 1);
      }
    }

    const sourceId = typeof body.source_grouping_id === "string" ? body.source_grouping_id : null;
    const source = sourceId ? db.groupings.find((g) => g.id === sourceId) : null;
    const criteria: AttendanceCriteria =
      body.criteria === "sunday" || body.criteria === "overall"
        ? body.criteria
        : (source?.params?.criteria ?? "overall");
    const weights = source?.params?.weights ?? { ...DEFAULT_WEIGHTS };
    const prevPairs = buildPrevPairsFromDbState(db, assignedMembers);

    const scored =
      assignedMembers.length > 0
        ? scoreAssignment(assignedMembers, assign0Based, numGroups, {
            weights,
            criteria,
            prevPairs,
            groupNames,
          })
        : {
            cost: 0,
            cost_breakdown: { size: 0, gender: 0, att: 0, tier: 0, age: 0, prev: 0 },
            prev_pairs_together: 0,
            prev_pairs_total: 0,
          };

    const lockedGroups = Array.isArray(body.locked_groups)
      ? (body.locked_groups as number[]).filter((n) => Number.isInteger(n) && n >= 1 && n <= numGroups)
      : undefined;

    const leaders =
      body.leaders && typeof body.leaders === "object" && !Array.isArray(body.leaders)
        ? (body.leaders as Record<string, string>)
        : undefined;

    const title =
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : nextDefaultTitle(db, numGroups);

    const ts = nowIso();
    const stored: StoredGrouping = {
      id: generateUuid(),
      title,
      num_groups: numGroups,
      group_names: groupNames,
      params: {
        weights,
        seed: source?.params?.seed ?? 0,
        cost_breakdown: scored.cost_breakdown,
        criteria,
        prev_pairs_total: scored.prev_pairs_total,
        prev_pairs_together: scored.prev_pairs_together,
        ...(lockedGroups && lockedGroups.length > 0 ? { locked_groups: lockedGroups } : {}),
        ...(leaders && Object.keys(leaders).length > 0 ? { leaders } : {}),
      },
      score: scored.cost,
      assignments,
      created_at: ts,
      updated_at: ts,
    };

    db.groupings.push(stored);
    saveDb(db);
    return { grouping: hydrateGroupingDetail(db, stored) };
  }

  // 12. GET / PUT / DELETE /api/groupings/:id
  if (pathname.startsWith("/api/groupings/")) {
    const id = decodeURIComponent(pathname.slice("/api/groupings/".length));
    const idx = db.groupings.findIndex((g) => g.id === id);
    if (idx === -1) throw makeError(404, `조편성을 찾을 수 없습니다: ${id}`, "NOT_FOUND");

    if (method === "GET") {
      return { grouping: hydrateGroupingDetail(db, db.groupings[idx]) };
    }

    if (method === "DELETE") {
      db.groupings.splice(idx, 1);
      saveDb(db);
      return { ok: true };
    }

    if (method === "PUT") {
      const body = parseJsonOption(options);
      const target = db.groupings[idx];
      if (Array.isArray(body.group_names) && body.group_names.length === target.num_groups) {
        target.group_names = body.group_names.map((n) => String(n).trim());
      }
      if (Array.isArray(body.assignments)) {
        target.assignments = body.assignments as GroupingAssignment[];
      }
      if (typeof body.title === "string") {
        target.title = body.title.trim() || null;
      }
      target.updated_at = nowIso();
      saveDb(db);
      return { grouping: hydrateGroupingDetail(db, target) };
    }
  }

  // 13. POST /api/integrations/apps-script (Direct browser fetch with CORS)
  if (pathname === "/api/integrations/apps-script" && method === "POST") {
    const body = parseJsonOption(options);
    const rawUrl = typeof body.url === "string" ? body.url : "";
    const importType = body.importType === "demographics" ? "demographics" : "attendance";

    const validatedUrl = validateAppsScriptUrl(rawUrl);
    const fetchUrl = buildAppsScriptFetchUrl(validatedUrl, importType);

    let res: Response;
    try {
      res = await fetch(fetchUrl, {
        method: "GET",
        redirect: "follow",
        headers: { Accept: "application/json, text/plain, */*" },
      });
    } catch {
      throw makeError(
        502,
        "Apps Script 웹 앱에 직접 연결하지 못했습니다. 웹 앱 액세스 권한이 '모든 사용자'로 배포되었는지 확인하거나, 파일 업로드(.xlsx/.csv)를 이용해 주세요.",
        "APPS_SCRIPT_FETCH_ERROR"
      );
    }

    const text = await res.text();
    if (!res.ok) {
      throw makeError(502, `Apps Script 호출 실패 (HTTP ${res.status})`, "APPS_SCRIPT_HTTP_ERROR");
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw makeError(
        502,
        "Apps Script 응답이 JSON 형식이 아닙니다. 액세스 권한이 '모든 사용자'로 설정되어 있는지 확인해 주세요.",
        "APPS_SCRIPT_INVALID_JSON"
      );
    }

    const ts = nowIso();
    const byName = new Map(db.members.map((m) => [normalizeName(m.name), m]));
    let inserted = 0;
    let updated = 0;

    if (importType === "attendance") {
      const parsed = parseAppsScriptAttendancePayload(payload);
      for (const rec of parsed.records) {
        const name = normalizeName(rec.name);
        if (!name) continue;
        const existing = byName.get(name);
        if (existing) {
          existing.prev_group = rec.prev_group ?? existing.prev_group;
          existing.attendance_rate = rec.attendance_rate ?? null;
          existing.sunday_rate = rec.sunday_rate ?? null;
          existing.is_custom = false;
          existing.updated_at = ts;
          updated += 1;
        } else {
          const created: MemberRecord = {
            id: generateUuid(),
            name,
            gender: null,
            birth_year: null,
            age: null,
            grade: null,
            attendance_rate: rec.attendance_rate ?? null,
            sunday_rate: rec.sunday_rate ?? null,
            prev_group: rec.prev_group ?? null,
            is_custom: false,
            active: true,
            can_lead: false,
            created_at: ts,
            updated_at: ts,
          };
          db.members.push(created);
          byName.set(name, created);
          inserted += 1;
        }
      }
      saveDb(db);
      return {
        importType: "attendance",
        spreadsheetTitle: parsed.spreadsheetTitle,
        syncedAt: parsed.syncedAt,
        inserted,
        updated,
        total: parsed.records.length,
        members: sortMembers(db.members),
      };
    }

    const parsed = parseAppsScriptDemographicsPayload(payload);
    for (const rec of parsed.records) {
      const name = normalizeName(rec.name);
      if (!name) continue;
      const existing = byName.get(name);
      if (existing) {
        if (rec.gender !== null) existing.gender = rec.gender;
        if (rec.age !== null || rec.birth_year !== null) {
          existing.age = rec.age;
          existing.birth_year = rec.birth_year;
        }
        if (rec.prev_group && (!existing.prev_group || existing.prev_group === "신규")) {
          existing.prev_group = rec.prev_group;
        }
        existing.updated_at = ts;
        updated += 1;
      } else {
        const created: MemberRecord = {
          id: generateUuid(),
          name,
          gender: rec.gender ?? null,
          birth_year: rec.birth_year ?? null,
          age: rec.age ?? null,
          grade: null,
          attendance_rate: null,
          sunday_rate: null,
          prev_group: rec.prev_group ?? null,
          is_custom: false,
          active: true,
          can_lead: false,
          created_at: ts,
          updated_at: ts,
        };
        db.members.push(created);
        byName.set(name, created);
        inserted += 1;
      }
    }
    saveDb(db);
    return {
      importType: "demographics",
      spreadsheetTitle: parsed.spreadsheetTitle,
      sheetName: parsed.sheetName,
      syncedAt: parsed.syncedAt,
      inserted,
      updated,
      total: parsed.records.length,
      members: sortMembers(db.members),
    };
  }

  throw makeError(404, `지원하지 않는 로컬 API 경로입니다: ${method} ${pathname}`, "NOT_FOUND");
}

// Attach to global window for standalone HTML runtime
if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__STANDALONE_API_FETCH__ = standaloneApiFetch;
}
