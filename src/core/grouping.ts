import type {
  AttendanceCriteria,
  CostBreakdown,
  Gender,
  GroupStats,
  GroupingAssignment,
  GroupingMember,
  GroupingOptions,
  GroupingResult,
  GroupingWeights,
} from "./types.ts";

export const DEFAULT_WEIGHTS: GroupingWeights = {
  size: 100.0,
  att: 0.25,
  tier: 18.0,
  gender: 28.0,
  age: 4.5,
  prev: 1.4,
};

export function attendanceTier(
  rate: number | null | undefined,
  isCustom = false
): { tier: "상" | "중" | "하" | "0%"; score: number } {
  const validRate = typeof rate === "number" && Number.isFinite(rate) ? rate : null;
  if (isCustom && validRate === null) {
    return { tier: "중", score: 70 };
  }
  if (validRate !== null) {
    if (validRate >= 0.7) {
      return { tier: "상", score: 100 };
    }
    if (validRate >= 0.3) {
      return { tier: "중", score: 70 };
    }
    if (validRate > 0) {
      return { tier: "하", score: 30 };
    }
  }
  return { tier: "0%", score: 0 };
}

export function pairKey(a: string, b: string): string {
  return a <= b ? `${a}\0${b}` : `${b}\0${a}`;
}

export function buildPrevPairs(
  members: ReadonlyArray<{ name: string; prev_group?: string | null }>
): Set<string> {
  const groups = new Map<string, string[]>();
  for (const r of members) {
    const pg = r.prev_group;
    if (pg === null || pg === undefined) {
      continue;
    }
    const key = String(pg).trim();
    if (!key || key === "신규") {
      continue;
    }
    let roster = groups.get(key);
    if (!roster) {
      roster = [];
      groups.set(key, roster);
    }
    roster.push(String(r.name));
  }

  const pairs = new Set<string>();
  for (const roster of groups.values()) {
    for (let i = 0; i < roster.length; i++) {
      for (let j = i + 1; j < roster.length; j++) {
        if (roster[i] !== roster[j]) {
          pairs.add(pairKey(roster[i], roster[j]));
        }
      }
    }
  }
  return pairs;
}

export function normalizePrevPairs(pairs: Iterable<[string, string]>): Set<string> {
  const norm = new Set<string>();
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      continue;
    }
    const a = String(pair[0]);
    const b = String(pair[1]);
    if (a !== b) {
      norm.add(pairKey(a, b));
    }
  }
  return norm;
}

/**
 * Mulberry32 결정적 시드 PRNG ([0, 1) 부동소수 반환)
 */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function popVar(values: number[]): number {
  const n = values.length;
  if (n === 0) {
    return 0.0;
  }
  let sum = 0.0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
  }
  const mean = sum / n;
  let sq = 0.0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    sq += d * d;
  }
  return sq / n;
}

function selectAttendanceRate(
  member: GroupingMember,
  criteria: AttendanceCriteria
): number | null {
  const raw =
    criteria === "sunday"
      ? (member.sunday_rate ?? member.attendance_rate)
      : member.attendance_rate;
  return asNumber(raw);
}

class Problem {
  readonly n: number;
  readonly k: number;
  readonly names: string[];
  readonly genders: Gender[];
  readonly ages: Array<number | null>;
  readonly atts: Array<number | null>;
  readonly scores: number[];
  readonly tiers: number[]; // 0: 상, 1: 중, 2: 하, 3: 0%
  readonly adj: Array<Set<number>>;
  readonly numPrevPairs: number;
  readonly w: Required<GroupingWeights>;

  constructor(
    members: GroupingMember[],
    k: number,
    weights: Partial<GroupingWeights> | undefined,
    prevPairs: ReadonlySet<string>,
    criteria: AttendanceCriteria
  ) {
    this.n = members.length;
    this.k = k;
    this.names = new Array<string>(this.n);
    this.genders = new Array<Gender>(this.n);
    this.ages = new Array<number | null>(this.n);
    this.atts = new Array<number | null>(this.n);
    this.scores = new Array<number>(this.n);
    this.tiers = new Array<number>(this.n);

    const tierIndexMap: Record<"상" | "중" | "하" | "0%", number> = {
      상: 0,
      중: 1,
      하: 2,
      "0%": 3,
    };

    const nameToIdx = new Map<string, number>();
    for (let i = 0; i < this.n; i++) {
      const m = members[i];
      const nm = String(m.name);
      this.names[i] = nm;
      this.genders[i] = m.gender === "M" || m.gender === "F" ? m.gender : null;
      this.ages[i] = asNumber(m.age);
      const rate = selectAttendanceRate(m, criteria);
      this.atts[i] = rate;
      const isCustom = Boolean((m as { is_custom?: boolean | number }).is_custom);
      const tierInfo = attendanceTier(rate, isCustom);
      this.scores[i] = tierInfo.score;
      this.tiers[i] = tierIndexMap[tierInfo.tier];
      if (!nameToIdx.has(nm)) {
        nameToIdx.set(nm, i);
      }
    }

    this.adj = Array.from({ length: this.n }, () => new Set<number>());
    let numPairs = 0;
    for (const key of prevPairs) {
      const sep = key.indexOf("\0");
      if (sep === -1) {
        continue;
      }
      const a = key.slice(0, sep);
      const b = key.slice(sep + 1);
      const ia = nameToIdx.get(a);
      const ib = nameToIdx.get(b);
      if (ia === undefined || ib === undefined || ia === ib) {
        continue;
      }
      if (this.adj[ia].has(ib)) {
        continue;
      }
      this.adj[ia].add(ib);
      this.adj[ib].add(ia);
      numPairs += 1;
    }
    this.numPrevPairs = numPairs;

    this.w = {
      size: DEFAULT_WEIGHTS.size,
      gender: DEFAULT_WEIGHTS.gender,
      att: DEFAULT_WEIGHTS.att,
      tier: DEFAULT_WEIGHTS.tier ?? 18.0,
      age: DEFAULT_WEIGHTS.age,
      prev: DEFAULT_WEIGHTS.prev,
    };
    if (weights) {
      if (weights.size !== undefined && Number.isFinite(weights.size)) {
        this.w.size = Number(weights.size);
      }
      if (weights.gender !== undefined && Number.isFinite(weights.gender)) {
        this.w.gender = Number(weights.gender);
      }
      if (weights.att !== undefined && Number.isFinite(weights.att)) {
        this.w.att = Number(weights.att);
      }
      if (weights.tier !== undefined && Number.isFinite(weights.tier)) {
        this.w.tier = Number(weights.tier);
      }
      if (weights.age !== undefined && Number.isFinite(weights.age)) {
        this.w.age = Number(weights.age);
      }
      if (weights.prev !== undefined && Number.isFinite(weights.prev)) {
        this.w.prev = Number(weights.prev);
      }
    }
    if (this.numPrevPairs === 0) {
      this.w.prev = 0.0;
    }
  }

  countPrevTogether(assign: number[]): number {
    let total = 0;
    for (let i = 0; i < this.n; i++) {
      const gi = assign[i];
      for (const j of this.adj[i]) {
        if (j > i && assign[j] === gi) {
          total += 1;
        }
      }
    }
    return total;
  }

  score(assign: number[]): {
    cost: number;
    breakdown: CostBreakdown;
    prevTogether: number;
  } {
    const k = this.k;
    const gsize = new Array<number>(k).fill(0);
    const scoreSum = new Array<number>(k).fill(0.0);
    const ageSum = new Array<number>(k).fill(0.0);
    const ageCnt = new Array<number>(k).fill(0);
    const maleCounts = new Array<number>(k).fill(0);
    const femaleCounts = new Array<number>(k).fill(0);
    const tierCounts = [
      new Array<number>(k).fill(0),
      new Array<number>(k).fill(0),
      new Array<number>(k).fill(0),
      new Array<number>(k).fill(0),
    ];

    for (let i = 0; i < this.n; i++) {
      const g = assign[i];
      gsize[g] += 1;
      scoreSum[g] += this.scores[i];
      tierCounts[this.tiers[i]][g] += 1;
      const ag = this.ages[i];
      if (ag !== null) {
        ageSum[g] += ag;
        ageCnt[g] += 1;
      }
      const gd = this.genders[i];
      if (gd === "M") {
        maleCounts[g] += 1;
      } else if (gd === "F") {
        femaleCounts[g] += 1;
      }
    }

    const sizeTerm = k > 1 ? popVar(gsize) : 0.0;

    const scoreMeans: number[] = [];
    const ageMeans: number[] = [];
    for (let g = 0; g < k; g++) {
      if (gsize[g] > 0) {
        scoreMeans.push(scoreSum[g] / gsize[g]);
      }
      if (ageCnt[g] > 0) {
        ageMeans.push(ageSum[g] / ageCnt[g]);
      }
    }

    const attTerm = scoreMeans.length > 1 ? popVar(scoreMeans) : 0.0;
    const tierTerm =
      k > 1
        ? popVar(tierCounts[0]) +
          popVar(tierCounts[1]) +
          popVar(tierCounts[2]) +
          popVar(tierCounts[3])
        : 0.0;
    const genderTerm = k > 1 ? popVar(maleCounts) + popVar(femaleCounts) : 0.0;
    const ageTerm = ageMeans.length > 1 ? popVar(ageMeans) : 0.0;
    const prevTogether = this.countPrevTogether(assign);
    const prevTerm = prevTogether;

    const breakdown: CostBreakdown = {
      size: sizeTerm,
      gender: genderTerm,
      att: attTerm,
      tier: tierTerm,
      age: ageTerm,
      prev: prevTerm,
    };
    const w = this.w;
    const cost =
      w.size * sizeTerm +
      w.att * attTerm +
      w.tier * tierTerm +
      w.gender * genderTerm +
      w.age * ageTerm +
      w.prev * prevTerm;

    return { cost, breakdown, prevTogether };
  }
}

class MeanVar {
  readonly sum: number[];
  readonly cnt: number[];
  S1 = 0.0;
  S2 = 0.0;
  G = 0;

  constructor(k: number) {
    this.sum = new Array<number>(k).fill(0.0);
    this.cnt = new Array<number>(k).fill(0);
  }

  update(g: number, dsum: number, dcnt: number): void {
    if (dcnt === 0 && dsum === 0.0) {
      return;
    }
    const oldCnt = this.cnt[g];
    if (oldCnt > 0) {
      const oldMean = this.sum[g] / oldCnt;
      this.S1 -= oldMean;
      this.S2 -= oldMean * oldMean;
      this.G -= 1;
    }
    this.sum[g] += dsum;
    this.cnt[g] += dcnt;
    const newCnt = this.cnt[g];
    if (newCnt > 0) {
      const newMean = this.sum[g] / newCnt;
      this.S1 += newMean;
      this.S2 += newMean * newMean;
      this.G += 1;
    } else {
      this.sum[g] = 0.0;
    }
  }

  term(): number {
    if (this.G <= 1) {
      return 0.0;
    }
    const mean = this.S1 / this.G;
    let varVal = this.S2 / this.G - mean * mean;
    if (varVal < 0.0) {
      varVal = 0.0;
    }
    return varVal;
  }
}

class Searcher {
  readonly p: Problem;
  readonly assign: number[];
  readonly att: MeanVar;
  readonly age: MeanVar;
  readonly maleCounts: number[];
  readonly femaleCounts: number[];
  readonly tierCounts: number[][];
  readonly sizeTerm: number;
  prevTogether: number;

  constructor(problem: Problem, assign: number[]) {
    this.p = problem;
    this.assign = [...assign];
    const k = problem.k;
    this.att = new MeanVar(k);
    this.age = new MeanVar(k);
    this.maleCounts = new Array<number>(k).fill(0);
    this.femaleCounts = new Array<number>(k).fill(0);
    this.tierCounts = [
      new Array<number>(k).fill(0),
      new Array<number>(k).fill(0),
      new Array<number>(k).fill(0),
      new Array<number>(k).fill(0),
    ];
    const gsize = new Array<number>(k).fill(0);
    for (let i = 0; i < this.assign.length; i++) {
      const g = this.assign[i];
      gsize[g] += 1;
      this.apply(i, g, 1);
    }
    this.sizeTerm = k > 1 ? popVar(gsize) : 0.0;
    this.prevTogether = problem.countPrevTogether(this.assign);
  }

  private apply(i: number, g: number, s: number): void {
    const gd = this.p.genders[i];
    if (gd === "M") {
      this.maleCounts[g] += s;
    } else if (gd === "F") {
      this.femaleCounts[g] += s;
    }
    this.att.update(g, s * this.p.scores[i], s);
    this.tierCounts[this.p.tiers[i]][g] += s;
    const ag = this.p.ages[i];
    if (ag !== null) {
      this.age.update(g, s * ag, s);
    }
  }

  cost(): number {
    const p = this.p;
    const w = p.w;
    const k = p.k;
    const genderTerm = k > 1 ? popVar(this.maleCounts) + popVar(this.femaleCounts) : 0.0;
    const tierTerm =
      k > 1
        ? popVar(this.tierCounts[0]) +
          popVar(this.tierCounts[1]) +
          popVar(this.tierCounts[2]) +
          popVar(this.tierCounts[3])
        : 0.0;
    return (
      w.size * this.sizeTerm +
      w.att * this.att.term() +
      w.tier * tierTerm +
      w.gender * genderTerm +
      w.age * this.age.term() +
      w.prev * this.prevTogether
    );
  }

  private remove(m: number): void {
    const g = this.assign[m];
    for (const j of this.p.adj[m]) {
      if (this.assign[j] === g) {
        this.prevTogether -= 1;
      }
    }
    this.apply(m, g, -1);
    this.assign[m] = -1;
  }

  private add(m: number, g: number): void {
    for (const j of this.p.adj[m]) {
      if (this.assign[j] === g) {
        this.prevTogether += 1;
      }
    }
    this.apply(m, g, 1);
    this.assign[m] = g;
  }

  swap(a: number, b: number): void {
    const ga = this.assign[a];
    const gb = this.assign[b];
    if (ga === gb) {
      return;
    }
    this.remove(a);
    this.remove(b);
    this.add(a, gb);
    this.add(b, ga);
  }

  localSearch(maxPasses: number, movableIndices?: number[]): number {
    let cur = this.cost();
    let improved = true;
    let passes = 0;
    const indices = movableIndices;
    while (improved && passes < maxPasses) {
      improved = false;
      passes += 1;
      if (indices) {
        for (let ia = 0; ia < indices.length; ia++) {
          const a = indices[ia];
          let ga = this.assign[a];
          for (let ib = ia + 1; ib < indices.length; ib++) {
            const b = indices[ib];
            if (this.assign[b] === ga) {
              continue;
            }
            this.swap(a, b);
            const next = this.cost();
            if (next < cur - 1e-12) {
              cur = next;
              improved = true;
              ga = this.assign[a];
            } else {
              this.swap(a, b);
            }
          }
        }
      } else {
        for (let a = 0; a < this.p.n; a++) {
          let ga = this.assign[a];
          for (let b = a + 1; b < this.p.n; b++) {
            if (this.assign[b] === ga) {
              continue;
            }
            this.swap(a, b);
            const next = this.cost();
            if (next < cur - 1e-12) {
              cur = next;
              improved = true;
              ga = this.assign[a];
            } else {
              this.swap(a, b);
            }
          }
        }
      }
    }
    return cur;
  }
}

function adaptiveRestarts(n: number): number {
  if (n <= 80) {
    return 8;
  }
  if (n <= 160) {
    return 4;
  }
  return 2;
}

function initialAssignment(n: number, k: number, rng: () => number): number[] {
  const idx = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    idx[i] = i;
  }
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = idx[i];
    idx[i] = idx[j];
    idx[j] = tmp;
  }
  const assign = new Array<number>(n).fill(0);
  for (let pos = 0; pos < n; pos++) {
    assign[idx[pos]] = pos % k;
  }
  return assign;
}

function initialAssignmentWithLocks(
  n: number,
  rng: () => number,
  pinnedByIdx: ReadonlyMap<number, number>,
  unlockedGroups: ReadonlyArray<number>,
  freeIndices: ReadonlyArray<number>
): number[] {
  const assign = new Array<number>(n).fill(0);
  for (const [idx, g] of pinnedByIdx.entries()) {
    assign[idx] = g;
  }
  if (freeIndices.length === 0) {
    return assign;
  }
  const shuffled = [...freeIndices];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  const uLen = unlockedGroups.length;
  for (let pos = 0; pos < shuffled.length; pos++) {
    assign[shuffled[pos]] = unlockedGroups[pos % uLen];
  }
  return assign;
}

export function computeGroupStats(
  members: GroupingMember[],
  assign0Based: number[],
  k: number,
  prevPairs: ReadonlySet<string>,
  criteria: AttendanceCriteria = "overall",
  groupNames?: string[]
): GroupStats[] {
  const groupIndices: number[][] = Array.from({ length: k }, () => []);
  for (let i = 0; i < members.length; i++) {
    const g = assign0Based[i];
    if (g >= 0 && g < k) {
      groupIndices[g].push(i);
    }
  }

  const stats: GroupStats[] = new Array<GroupStats>(k);
  for (let g = 0; g < k; g++) {
    const idxs = groupIndices[g];
    let maleCount = 0;
    let femaleCount = 0;
    let unknownGenderCount = 0;
    let attSum = 0.0;
    let attCnt = 0;
    let scoreSum = 0;
    let ageSum = 0.0;
    let ageCnt = 0;

    for (let p = 0; p < idxs.length; p++) {
      const m = members[idxs[p]];
      if (m.gender === "M") {
        maleCount += 1;
      } else if (m.gender === "F") {
        femaleCount += 1;
      } else {
        unknownGenderCount += 1;
      }

      const rate = selectAttendanceRate(m, criteria);
      if (rate !== null) {
        attSum += rate;
        attCnt += 1;
      }
      const isCustom = Boolean((m as { is_custom?: boolean | number }).is_custom);
      scoreSum += attendanceTier(rate, isCustom).score;

      const age = asNumber(m.age);
      if (age !== null) {
        ageSum += age;
        ageCnt += 1;
      }
    }

    let prevPairsTogether = 0;
    for (let p = 0; p < idxs.length; p++) {
      const nameA = String(members[idxs[p]].name);
      for (let q = p + 1; q < idxs.length; q++) {
        const nameB = String(members[idxs[q]].name);
        if (nameA !== nameB && prevPairs.has(pairKey(nameA, nameB))) {
          prevPairsTogether += 1;
        }
      }
    }

    stats[g] = {
      group_no: g + 1,
      group_name: groupNames?.[g] ?? `새 ${g + 1}조`,
      size: idxs.length,
      male_count: maleCount,
      female_count: femaleCount,
      unknown_gender_count: unknownGenderCount,
      avg_attendance: attCnt > 0 ? Math.round((attSum / attCnt) * 10000) / 10000 : null,
      avg_score: idxs.length > 0 ? Math.round((scoreSum / idxs.length) * 10) / 10 : 0,
      avg_age: ageCnt > 0 ? Math.round((ageSum / ageCnt) * 100) / 100 : null,
      prev_pairs_together: prevPairsTogether,
    };
  }

  return stats;
}

export function scoreAssignment(
  members: GroupingMember[],
  assign0Based: number[],
  k: number,
  opts?: GroupingOptions & { groupNames?: string[] }
): {
  cost: number;
  cost_breakdown: CostBreakdown;
  prev_pairs_together: number;
  prev_pairs_total: number;
  stats: GroupStats[];
} {
  if (!Number.isInteger(k) || k < 1) {
    throw new Error("조 개수(k)는 1 이상의 정수여야 합니다.");
  }
  if (assign0Based.length !== members.length) {
    throw new Error("배정 길이가 멤버 수와 다릅니다.");
  }
  for (let i = 0; i < assign0Based.length; i++) {
    const g = assign0Based[i];
    if (!Number.isInteger(g) || g < 0 || g >= k) {
      throw new Error("배정에 범위를 벗어난 조 번호가 있습니다.");
    }
  }

  const criteria: AttendanceCriteria = opts?.criteria ?? "overall";
  const pairs = opts?.prevPairs !== undefined ? opts.prevPairs : buildPrevPairs(members);
  const problem = new Problem(members, k, opts?.weights, pairs, criteria);
  const { cost, breakdown, prevTogether } = problem.score(assign0Based);
  const stats = computeGroupStats(
    members,
    assign0Based,
    k,
    pairs,
    criteria,
    opts?.groupNames
  );

  return {
    cost,
    cost_breakdown: breakdown,
    prev_pairs_together: prevTogether,
    prev_pairs_total: problem.numPrevPairs,
    stats,
  };
}

export function assignGroups(
  members: GroupingMember[],
  k: number,
  opts?: GroupingOptions & {
    restarts?: number;
    maxSwapPasses?: number;
    groupNames?: string[];
  }
): GroupingResult {
  const n = members.length;
  if (n === 0) {
    throw new Error("멤버가 없습니다.");
  }
  if (!Number.isInteger(k) || k < 1) {
    throw new Error("조 개수(k)는 1 이상의 정수여야 합니다.");
  }
  if (k > n) {
    throw new Error(`조 개수(${k})가 인원수(${n})보다 많을 수 없습니다.`);
  }

  const criteria: AttendanceCriteria = opts?.criteria ?? "overall";
  const pairs = opts?.prevPairs !== undefined ? opts.prevPairs : buildPrevPairs(members);
  const problem = new Problem(members, k, opts?.weights, pairs, criteria);

  const usedSeed =
    opts?.seed !== undefined && opts?.seed !== null && Number.isFinite(opts.seed)
      ? Math.trunc(opts.seed)
      : Math.floor(Math.random() * 0x7fffffff);
  const rng = createRng(usedSeed);

  const nRestarts =
    opts?.restarts !== undefined && Number.isFinite(opts.restarts)
      ? Math.max(1, Math.trunc(opts.restarts))
      : adaptiveRestarts(n);
  const maxSwapPasses =
    opts?.maxSwapPasses !== undefined && Number.isFinite(opts.maxSwapPasses)
      ? Math.max(0, Math.trunc(opts.maxSwapPasses))
      : 12;

  const hasLockedGroups = Array.isArray(opts?.lockedGroups) && opts.lockedGroups.length > 0;
  let finalAssign: number[];

  if (hasLockedGroups) {
    const lockedGroupSet = new Set<number>();
    const idToIdx = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      idToIdx.set(members[i].id, i);
    }
    const pinnedByIdx = new Map<number, number>();

    for (const lg of opts!.lockedGroups!) {
      if (!Number.isInteger(lg.group_no) || lg.group_no < 1 || lg.group_no > k) {
        throw new Error(`잠긴 조 번호(${lg.group_no})는 1 이상 ${k} 이하의 정수여야 합니다.`);
      }
      if (lockedGroupSet.has(lg.group_no)) {
        throw new Error(`중복된 잠긴 조 번호입니다: ${lg.group_no}`);
      }
      lockedGroupSet.add(lg.group_no);
      const g0 = lg.group_no - 1;
      for (const memberId of lg.member_ids) {
        const idx = idToIdx.get(memberId);
        if (idx === undefined) continue;
        if (pinnedByIdx.has(idx)) {
          throw new Error(`동일한 멤버가 여러 잠긴 조에 중복 지정되었습니다: ${memberId}`);
        }
        pinnedByIdx.set(idx, g0);
      }
    }

    const unlockedGroups: number[] = [];
    for (let g = 0; g < k; g++) {
      if (!lockedGroupSet.has(g + 1)) {
        unlockedGroups.push(g);
      }
    }
    const freeIndices: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!pinnedByIdx.has(i)) {
        freeIndices.push(i);
      }
    }

    if (unlockedGroups.length === 0 && freeIndices.length > 0) {
      throw new Error(
        "모든 조가 잠겨 있어 나머지 인원을 재편성할 수 없습니다. 최소 1개 조의 잠금을 해제해 주세요."
      );
    }

    if (freeIndices.length === 0) {
      finalAssign = initialAssignmentWithLocks(n, rng, pinnedByIdx, unlockedGroups, freeIndices);
    } else {
      let bestAssign: number[] | null = null;
      let bestCost = Infinity;
      for (let r = 0; r < nRestarts; r++) {
        const init = initialAssignmentWithLocks(n, rng, pinnedByIdx, unlockedGroups, freeIndices);
        const searcher = new Searcher(problem, init);
        const c = searcher.localSearch(maxSwapPasses, freeIndices);
        if (c < bestCost) {
          bestCost = c;
          bestAssign = [...searcher.assign];
        }
      }
      finalAssign =
        bestAssign ?? initialAssignmentWithLocks(n, rng, pinnedByIdx, unlockedGroups, freeIndices);
    }
  } else {
    let bestAssign: number[] | null = null;
    let bestCost = Infinity;
    for (let r = 0; r < nRestarts; r++) {
      const init = initialAssignment(n, k, rng);
      const searcher = new Searcher(problem, init);
      const c = searcher.localSearch(maxSwapPasses);
      if (c < bestCost) {
        bestCost = c;
        bestAssign = [...searcher.assign];
      }
    }

    finalAssign = bestAssign ?? initialAssignment(n, k, rng);
  }
  const { cost, breakdown, prevTogether } = problem.score(finalAssign);
  const stats = computeGroupStats(
    members,
    finalAssign,
    k,
    pairs,
    criteria,
    opts?.groupNames
  );
  const assignments: GroupingAssignment[] = finalAssign.map((g, i) => ({
    member_id: members[i].id,
    group_no: g + 1,
  }));

  return {
    num_groups: k,
    assignments,
    stats,
    score: cost,
    cost_breakdown: breakdown,
    seed: usedSeed,
    weights: { ...problem.w },
    prev_pairs_total: problem.numPrevPairs,
    prev_pairs_together: prevTogether,
  };
}
