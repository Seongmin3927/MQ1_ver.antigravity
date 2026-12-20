const GROUP_PALETTE = [
  "#ECF4FA",
  "#EEF8F0",
  "#FCF6EA",
  "#F5EFF9",
  "#FDF0ED",
  "#EFF3F6",
];

const GROUP_HEADER_THEMES = [
  { bg: "#254E73", lockedBg: "#1E3F5E", border: "#BFD4E6" },
  { bg: "#266D3C", lockedBg: "#1D572F", border: "#BFE0C9" },
  { bg: "#7A5425", lockedBg: "#61421C", border: "#E8D5B7" },
  { bg: "#5A2F7A", lockedBg: "#462460", border: "#D7C4E8" },
  { bg: "#7A3227", lockedBg: "#61261D", border: "#EAC7C0" },
  { bg: "#3E5163", lockedBg: "#303F4E", border: "#CBD5E1" },
];

const TIER_DOT = {
  상: "#127333",
  중: "#D97706",
  하: "#C4211F",
  "0%": "#64748B",
};

const state = {
  members: [],
  groupings: [],
  currentGrouping: null,
  board: {
    numGroups: 4,
    groupNames: ["1조", "2조", "3조", "4조"],
    groups: [[], [], [], []],
    excludedIds: new Set(),
    lockedGroups: new Set(),
    leaders: new Map(),
    criteria: "overall",
  },
  prevPairsSet: new Set(),
  hasUnsavedChanges: false,
  rosterDraftExcluded: new Set(),
  demoDraftMap: new Map(),
  settingsDrawerOpen: false,
  highlightCanLead: false,
  fontScales: {
    global: 100,
    title: 100,
    groupName: 100,
    memberName: 100,
    metrics: 100,
    boardMeta: 100,
  },
  boardLayout: {
    compactChip: false,
    customLayout: false,
    sideMargin: 64,
    cardWidth: 180,
    singleRow: false,
  },
};

let dragState = {
  memberId: null,
  fromGroupIdx: -1, // 0..k-1 for group column, -2 for excluded tray
};

let toastTimer = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message) {
  const toast = document.getElementById("toast");
  const textEl = document.getElementById("toastText");
  if (!toast || !textEl) return;
  textEl.textContent = message;
  toast.classList.remove("hidden");
  toast.classList.add("flex");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
    toast.classList.remove("flex");
  }, 3000);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || "서버 응답을 해석할 수 없습니다." };
  }
  if (!res.ok) {
    const err = new Error(data?.error || `요청 실패 (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

function fmtPct(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "-";
  return `${(rate * 100).toFixed(1)}%`;
}

function selectRate(member, criteria) {
  const raw =
    criteria === "sunday"
      ? (member.sunday_rate ?? member.attendance_rate)
      : member.attendance_rate;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

function attendanceTier(rate, isCustom = false) {
  if (isCustom && rate === null) {
    return { tier: "중", score: 70 };
  }
  if (rate !== null) {
    if (rate >= 0.7) return { tier: "상", score: 100 };
    if (rate >= 0.3) return { tier: "중", score: 70 };
    if (rate > 0) return { tier: "하", score: 30 };
  }
  return { tier: "0%", score: 0 };
}

function pairKey(a, b) {
  return a <= b ? `${a}\0${b}` : `${b}\0${a}`;
}

function buildPrevPairsFromMembers(members) {
  const byPrev = new Map();
  for (const m of members) {
    const pg = (m.prev_group || "").trim();
    if (!pg || pg === "신규") continue;
    if (!byPrev.has(pg)) byPrev.set(pg, []);
    byPrev.get(pg).push(m.name);
  }
  const pairs = new Set();
  for (const names of byPrev.values()) {
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        if (names[i] !== names[j]) {
          pairs.add(pairKey(names[i], names[j]));
        }
      }
    }
  }
  return pairs;
}

function buildPrevPairsFromGroupingDetail(grouping) {
  const byGroup = new Map();
  for (const a of grouping?.assignments || []) {
    if (!a.member || a.group_no < 1) continue;
    if (!byGroup.has(a.group_no)) byGroup.set(a.group_no, []);
    byGroup.get(a.group_no).push(a.member.name);
  }
  const pairs = new Set();
  for (const names of byGroup.values()) {
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        if (names[i] !== names[j]) {
          pairs.add(pairKey(names[i], names[j]));
        }
      }
    }
  }
  return pairs;
}

function parseAgeInputClient(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  const match = /^(-?\d+(?:\.\d+)?)\s*(?:세|년생|년)?$/.exec(trimmed);
  const num = Number(match ? match[1] : trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  const intNum = Math.trunc(num);
  if (intNum <= 0) return null;
  if (intNum >= 1900) {
    const calc = new Date().getFullYear() - intNum;
    return calc >= 0 ? calc : null;
  }
  return intNum;
}

function normalizeGenderClient(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim().toLowerCase();
  if (!s) return null;
  if (["남", "남자", "남성", "m", "male", "형제"].includes(s)) return "M";
  if (["여", "여자", "여성", "f", "female", "자매"].includes(s)) return "F";
  return null;
}

function getMemberMap() {
  return new Map(state.members.map((m) => [m.id, m]));
}

async function refreshPrevPairsSet() {
  const currentId = state.currentGrouping?.id ?? null;
  const prevSummary = currentId
    ? state.groupings.find((g) => g.id !== currentId)
    : state.groupings[0];

  if (prevSummary) {
    try {
      const res = await apiFetch(`/api/groupings/${encodeURIComponent(prevSummary.id)}`);
      state.prevPairsSet = buildPrevPairsFromGroupingDetail(res.grouping);
      return;
    } catch {
      // Fallback below
    }
  }
  state.prevPairsSet = buildPrevPairsFromMembers(state.members);
}

function parseCssColorToRgba(colorStr) {
  if (!colorStr || typeof colorStr !== "string") return null;
  const s = colorStr.trim().toLowerCase();
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    };
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
  if (rgbMatch) {
    let alpha = 1;
    if (rgbMatch[4] !== undefined) {
      alpha = rgbMatch[4].endsWith("%")
        ? parseFloat(rgbMatch[4]) / 100
        : parseFloat(rgbMatch[4]);
    }
    return {
      r: Math.min(255, Math.max(0, Number(rgbMatch[1]))),
      g: Math.min(255, Math.max(0, Number(rgbMatch[2]))),
      b: Math.min(255, Math.max(0, Number(rgbMatch[3]))),
      a: Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1,
    };
  }
  return null;
}

function compositeOver(fg, bg) {
  const a = fg.a ?? 1;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relativeLuminance({ r, g, b }) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function getContrastIconColor(bgColorStr, overlayColorStr = null) {
  const baseBg = parseCssColorToRgba(bgColorStr) || { r: 37, g: 78, b: 115, a: 1 };
  const opaqueBase = baseBg.a < 1 ? compositeOver(baseBg, { r: 255, g: 255, b: 255, a: 1 }) : baseBg;
  const overlay = overlayColorStr ? parseCssColorToRgba(overlayColorStr) : null;
  const effective = overlay && overlay.a > 0 ? compositeOver(overlay, opaqueBase) : opaqueBase;

  const lum = relativeLuminance(effective);
  const whiteContrast = (1.0 + 0.05) / (lum + 0.05);
  const blackLum = relativeLuminance({ r: 17, g: 24, b: 39 });
  const blackContrast = (lum + 0.05) / (blackLum + 0.05);
  return whiteContrast >= blackContrast ? "#FFFFFF" : "#111827";
}

function renderLockIconSvg(isLocked, sizeClass = "w-4 h-4") {
  if (isLocked) {
    return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>`;
  }
  return `<svg class="${sizeClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 7.46-2"></path></svg>`;
}

function applyDynamicLockIconColors(container) {
  if (!container) return;
  container.querySelectorAll(".group-lock-btn").forEach((btn) => {
    const header = btn.closest(".group-col-header");
    const headerBg = header ? getComputedStyle(header).backgroundColor : "#254E73";
    const btnBg = getComputedStyle(btn).backgroundColor;
    btn.style.color = getContrastIconColor(headerBg, btnBg);
  });
}

function isGroupLocked(idx) {
  return state.board.lockedGroups.has(idx);
}

function findMemberGroupIdx(memberId) {
  for (let i = 0; i < state.board.groups.length; i++) {
    if (state.board.groups[i].includes(memberId)) {
      return i;
    }
  }
  return -1;
}

function toggleGroupLock(idx) {
  if (idx < 0 || idx >= state.board.numGroups) return;
  const gName = state.board.groupNames[idx] || `${idx + 1}조`;
  if (state.board.lockedGroups.has(idx)) {
    state.board.lockedGroups.delete(idx);
    showToast(`🔓 ${gName}의 잠금을 해제했습니다.`);
  } else {
    state.board.lockedGroups.add(idx);
    showToast(`🔒 ${gName}을(를) 잠갔습니다. 이동·이름 수정·자동 재편성에서 제외됩니다.`);
  }
  state.hasUnsavedChanges = true;
  renderGroupingStudio();
}

function isGroupLeader(groupIdx, memberId) {
  return state.board.leaders.get(groupIdx) === memberId;
}

function sortGroupWithLeaderFirst(groupIdx) {
  const arr = state.board.groups[groupIdx];
  if (!Array.isArray(arr) || arr.length <= 1) return;
  const leaderId = state.board.leaders.get(groupIdx);
  if (!leaderId) return;
  const pos = arr.indexOf(leaderId);
  if (pos > 0) {
    arr.splice(pos, 1);
    arr.unshift(leaderId);
  }
}

function pruneInvalidLeaders() {
  for (const [gIdx, leaderId] of Array.from(state.board.leaders.entries())) {
    if (
      !Number.isInteger(gIdx) ||
      gIdx < 0 ||
      gIdx >= state.board.numGroups ||
      !state.board.groups[gIdx]?.includes(leaderId)
    ) {
      state.board.leaders.delete(gIdx);
    }
  }
}

function setGroupLeader(groupIdx, memberId) {
  if (groupIdx < 0 || groupIdx >= state.board.numGroups) return;
  const gName = state.board.groupNames[groupIdx] || `${groupIdx + 1}조`;
  if (isGroupLocked(groupIdx)) {
    showToast("🔒 잠긴 조의 조장은 변경할 수 없습니다.");
    renderLeaderSettingsUI();
    return;
  }

  if (!memberId) {
    if (state.board.leaders.has(groupIdx)) {
      state.board.leaders.delete(groupIdx);
      state.hasUnsavedChanges = true;
      renderGroupingStudio();
      showToast(`${gName}의 조장 지정을 해제했습니다.`);
    }
    return;
  }

  if (!state.board.groups[groupIdx]?.includes(memberId)) {
    showToast("해당 인원이 속한 조에서만 조장으로 지정할 수 있습니다.");
    renderLeaderSettingsUI();
    return;
  }

  const prevLeaderId = state.board.leaders.get(groupIdx);
  if (prevLeaderId === memberId) return;

  state.board.leaders.set(groupIdx, memberId);
  sortGroupWithLeaderFirst(groupIdx);
  state.hasUnsavedChanges = true;
  renderGroupingStudio();

  const member = getMemberMap().get(memberId);
  if (member) {
    showToast(`👑 ${gName} 조장으로 ${member.name}님을 지정했습니다.`);
  }
}

function clearAllLeaders() {
  if (state.board.leaders.size === 0) return;
  let cleared = 0;
  let skippedLocked = 0;
  for (const gIdx of Array.from(state.board.leaders.keys())) {
    if (isGroupLocked(gIdx)) {
      skippedLocked += 1;
      continue;
    }
    state.board.leaders.delete(gIdx);
    cleared += 1;
  }
  if (cleared === 0) {
    showToast("🔒 조장이 지정된 조가 모두 잠겨 있어 해제할 수 없습니다.");
    return;
  }
  state.hasUnsavedChanges = true;
  renderGroupingStudio();
  showToast(
    skippedLocked > 0
      ? `잠기지 않은 ${cleared}개 조의 조장 지정을 해제했습니다 (잠긴 ${skippedLocked}개 조 유지).`
      : "모든 조의 조장 지정을 해제했습니다."
  );
}

function syncBoardFromGrouping(grouping) {
  if (!grouping) {
    const count = parseInt(document.getElementById("newGroupCountInput")?.value || "4", 10) || 4;
    state.board = {
      numGroups: count,
      groupNames: Array.from({ length: count }, (_, i) => `${i + 1}조`),
      groups: Array.from({ length: count }, () => []),
      excludedIds: new Set(state.members.filter((m) => !m.active).map((m) => m.id)),
      lockedGroups: new Set(),
      leaders: new Map(),
      criteria: document.getElementById("groupingCriteriaSelect")?.value || "overall",
    };
    state.hasUnsavedChanges = false;
    return;
  }

  const k = grouping.num_groups;
  const groups = Array.from({ length: k }, () => []);
  const assignedIds = new Set();

  for (const a of grouping.assignments || []) {
    if (a.group_no >= 1 && a.group_no <= k) {
      groups[a.group_no - 1].push(a.member_id);
      assignedIds.add(a.member_id);
    }
  }

  const excludedIds = new Set();
  for (const ex of grouping.excluded_members || []) {
    excludedIds.add(ex.id);
    assignedIds.add(ex.id);
  }
  for (const m of state.members) {
    if (!assignedIds.has(m.id) && !m.active) {
      excludedIds.add(m.id);
    }
  }

  const lockedGroups = new Set();
  const rawLocked = grouping.params?.locked_groups;
  if (Array.isArray(rawLocked)) {
    for (const gNo of rawLocked) {
      if (Number.isInteger(gNo) && gNo >= 1 && gNo <= k) {
        lockedGroups.add(gNo - 1);
      }
    }
  }

  const leaders = new Map();
  const rawLeaders = grouping.params?.leaders;
  if (rawLeaders && typeof rawLeaders === "object" && !Array.isArray(rawLeaders)) {
    for (const [rawNo, memberId] of Object.entries(rawLeaders)) {
      const gNo = Number(rawNo);
      if (
        Number.isInteger(gNo) &&
        gNo >= 1 &&
        gNo <= k &&
        typeof memberId === "string" &&
        groups[gNo - 1].includes(memberId)
      ) {
        leaders.set(gNo - 1, memberId);
      }
    }
  }

  const criteria = grouping.params?.criteria || grouping.criteria || "overall";
  state.board = {
    numGroups: k,
    groupNames:
      Array.isArray(grouping.group_names) && grouping.group_names.length === k
        ? [...grouping.group_names]
        : Array.from({ length: k }, (_, i) => `${i + 1}조`),
    groups,
    excludedIds,
    lockedGroups,
    leaders,
    criteria,
  };
  for (let i = 0; i < k; i++) {
    sortGroupWithLeaderFirst(i);
  }
  state.hasUnsavedChanges = false;

  const countInput = document.getElementById("newGroupCountInput");
  if (countInput) countInput.value = String(k);
  updatePresetButtons(k);

  const criteriaSel = document.getElementById("groupingCriteriaSelect");
  if (criteriaSel) criteriaSel.value = criteria;
}

function updatePresetButtons(val) {
  document.querySelectorAll(".group-preset-btn").forEach((btn) => {
    const preset = parseInt(btn.dataset.preset, 10);
    btn.classList.toggle("is-active", preset === val);
  });
}

function computeClientMetrics(memberIds, memberMap) {
  let scoreSum = 0;
  let attSum = 0;
  let attCnt = 0;
  let males = 0;
  let females = 0;
  let unknownGender = 0;
  let ageSum = 0;
  let ageCnt = 0;
  const membersInGroup = [];

  for (const id of memberIds) {
    const m = memberMap.get(id);
    if (!m) continue;
    membersInGroup.push(m);
    const rate = selectRate(m, state.board.criteria);
    const tierInfo = attendanceTier(rate, m.is_custom);
    scoreSum += tierInfo.score;
    if (rate !== null) {
      attSum += rate;
      attCnt += 1;
    }
    if (m.gender === "M") males += 1;
    else if (m.gender === "F") females += 1;
    else unknownGender += 1;

    if (typeof m.age === "number" && Number.isFinite(m.age)) {
      ageSum += m.age;
      ageCnt += 1;
    }
  }

  let overlapPairs = 0;
  for (let i = 0; i < membersInGroup.length; i++) {
    for (let j = i + 1; j < membersInGroup.length; j++) {
      const nameA = membersInGroup[i].name;
      const nameB = membersInGroup[j].name;
      if (nameA !== nameB && state.prevPairsSet.has(pairKey(nameA, nameB))) {
        overlapPairs += 1;
      }
    }
  }

  return {
    count: membersInGroup.length,
    avgScore: membersInGroup.length > 0 ? scoreSum / membersInGroup.length : 0,
    avgAtt: attCnt > 0 ? attSum / attCnt : null,
    males,
    females,
    unknownGender,
    avgAge: ageCnt > 0 ? ageSum / ageCnt : null,
    overlapPairs,
  };
}

function renderHeaderAndEmptyState() {
  const badge = document.getElementById("dataSourceBadge");
  const meta = document.getElementById("metaSummaryText");
  const emptyCard = document.getElementById("emptyStateCard");

  if (badge) {
    badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-300"></span> Cloudflare D1 연동됨 · ${state.members.length}명`;
  }
  if (meta) {
    meta.textContent = `저장된 이력 ${state.groupings.length}건`;
  }
  if (emptyCard) {
    emptyCard.classList.toggle("hidden", state.members.length > 0);
  }

  const historySelect = document.getElementById("historySelect");
  const btnDelete = document.getElementById("btnDeleteGrouping");
  if (historySelect) {
    if (state.groupings.length === 0) {
      historySelect.innerHTML = `<option value="" class="text-slate-800">저장된 편성 이력 없음</option>`;
    } else {
      historySelect.innerHTML = state.groupings
        .map((g) => {
          const label = g.title || `${g.num_groups}개 조 (${(g.created_at || "").slice(0, 10)})`;
          const selected = state.currentGrouping?.id === g.id ? "selected" : "";
          return `<option value="${escapeHtml(g.id)}" class="text-slate-800" ${selected}>${escapeHtml(label)}</option>`;
        })
        .join("");
    }
  }
  if (btnDelete) {
    btnDelete.classList.toggle("hidden", !state.currentGrouping);
  }
}

function renderSaveButtonState() {
  const btnSave = document.getElementById("btnSaveManualGrouping");
  const unsavedBadge = document.getElementById("unsavedBadge");
  if (unsavedBadge) {
    unsavedBadge.classList.toggle("hidden", !state.hasUnsavedChanges);
  }
  if (!btnSave) return;

  btnSave.disabled = !state.currentGrouping;
  if (state.currentGrouping && state.hasUnsavedChanges) {
    btnSave.className =
      "inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500 hover:bg-amber-600 text-xs font-bold text-white shadow-sm transition";
  } else {
    btnSave.className =
      "inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-white/15 hover:bg-white/25 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-bold text-white transition";
  }
}

function renderGroupingStudio() {
  renderHeaderAndEmptyState();
  renderSaveButtonState();

  const memberMap = getMemberMap();
  const totalCount = state.members.length;
  const excludedCount = state.members.filter((m) => state.board.excludedIds.has(m.id)).length;
  const eligibleCount = totalCount - excludedCount;

  const targetBadge = document.getElementById("groupingTargetBadge");
  if (targetBadge) {
    targetBadge.textContent = `대상 ${eligibleCount}명 (제외 ${excludedCount}명)`;
  }

  const rosterBtnCount = document.getElementById("rosterBtnCount");
  if (rosterBtnCount) {
    rosterBtnCount.textContent = String(eligibleCount);
  }

  const filledDemo = state.members.filter((m) => m.gender || m.age !== null).length;
  const demoBtnStatus = document.getElementById("demoBtnStatus");
  if (demoBtnStatus) {
    demoBtnStatus.textContent = `${filledDemo}/${totalCount}`;
  }

  const k = state.board.numGroups;
  pruneInvalidLeaders();
  for (let i = 0; i < k; i++) {
    sortGroupWithLeaderFirst(i);
  }
  const metrics = state.board.groups.map((ids, idx) => ({
    name: state.board.groupNames[idx] || `${idx + 1}조`,
    ...computeClientMetrics(ids, memberMap),
  }));

  const totalOverlap = metrics.reduce((s, m) => s + m.overlapPairs, 0);
  const overlapTotalEl = document.getElementById("groupingOverlapTotal");
  if (overlapTotalEl) {
    overlapTotalEl.textContent = `이전 조 겹침 쌍 합계: ${totalOverlap}쌍`;
  }

  // 1. Summary Table
  const summaryTable = document.getElementById("tableGroupingSummary");
  if (summaryTable) {
    if (!state.currentGrouping && state.board.groups.every((g) => g.length === 0)) {
      summaryTable.innerHTML = `
        <thead>
          <tr class="bg-[#2F618C] text-white font-bold">
            <th>새 조</th>
            <th>인원수</th>
            <th>평균 출석점수 (출석률)</th>
            <th>성비 (남 / 여)</th>
            <th>평균 나이</th>
            <th>이전 조 겹침</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colspan="6" class="py-6 text-slate-400 text-xs">아직 생성된 조편성이 없습니다. 상단 '✨ 자동 조 편성' 버튼을 눌러 편성을 생성해 주세요.</td>
          </tr>
        </tbody>
      `;
    } else {
      summaryTable.innerHTML = `
        <thead>
          <tr class="bg-[#2F618C] text-white font-bold">
            <th>새 조</th>
            <th>인원수</th>
            <th title="상=100, 중=70, 하=30, 0%=0 기준">평균 출석점수 (출석률)</th>
            <th>성비 (남 / 여)</th>
            <th>평균 나이</th>
            <th>이전 조 겹침</th>
          </tr>
        </thead>
        <tbody>
          ${metrics
            .map(
              (m, idx) => `
              <tr style="background-color:${GROUP_PALETTE[idx % GROUP_PALETTE.length]}">
                <td class="fs-group-name-cell font-bold text-[#254E73]">${escapeHtml(m.name)}${isGroupLocked(idx) ? `<span class="inline-flex align-middle ml-1" style="color:${getContrastIconColor(GROUP_PALETTE[idx % GROUP_PALETTE.length])}" title="잠긴 조">${renderLockIconSvg(true, "w-3.5 h-3.5")}</span>` : ""}</td>
                <td class="font-semibold">${m.count}명</td>
                <td class="font-bold text-[#171B1F]">
                  ${m.avgScore.toFixed(1)}점
                  <span class="fs-metrics-sub text-[11px] font-normal text-slate-600">(${m.avgAtt !== null ? fmtPct(m.avgAtt) : "-"})</span>
                </td>
                <td>
                  <span class="text-blue-700 font-semibold">남 ${m.males}</span> /
                  <span class="text-rose-600 font-semibold">여 ${m.females}</span>
                  ${m.unknownGender ? `<span class="fs-metrics-sub text-slate-400 text-[11px]"> (미 ${m.unknownGender})</span>` : ""}
                </td>
                <td>${m.avgAge !== null ? `${m.avgAge.toFixed(1)}세` : '<span class="text-slate-400">-</span>'}</td>
                <td class="${m.overlapPairs <= 3 ? "text-emerald-700 font-semibold" : "text-amber-700 font-semibold"}">${m.overlapPairs}쌍</td>
              </tr>
            `
            )
            .join("")}
        </tbody>
      `;
    }
  }

  // 2. Drag-and-Drop Board
  const board = document.getElementById("groupingBoard");
  if (board) {
    if (!state.currentGrouping && state.board.groups.every((g) => g.length === 0)) {
      board.dataset.hasGroups = "false";
      board.className = "p-8 bg-[#F8FBFD] text-center text-sm text-slate-500";
      board.innerHTML =
        totalCount === 0
          ? "먼저 인적사항 · 출석부 파일을 업로드해 주세요."
          : "명단이 준비되었습니다. 새 조 개수와 출석 기준을 확인한 뒤 <strong>✨ 자동 조 편성</strong> 버튼을 눌러 주세요.";
    } else {
      const gridCols =
        k === 2
          ? "md:grid-cols-2"
          : k === 3
            ? "md:grid-cols-3"
            : k === 4
              ? "md:grid-cols-2 xl:grid-cols-4"
              : "md:grid-cols-2 xl:grid-cols-3";
      board.dataset.hasGroups = "true";
      board.className = `p-4 grid grid-cols-1 ${gridCols} gap-4 bg-[#F8FBFD]`;
      syncBoardFontScaleClass();
      syncBoardLayoutClasses();

      const isCompactChip = Boolean(state.boardLayout?.compactChip);

      board.innerHTML = state.board.groups
        .map((memberIds, gIdx) => {
          const mInfo = metrics[gIdx];
          const pastel = GROUP_PALETTE[gIdx % GROUP_PALETTE.length];
          const isLocked = isGroupLocked(gIdx);

          const cardsHtml = memberIds
            .map((memberId) => {
              const m = memberMap.get(memberId);
              if (!m) return "";
              const rate = selectRate(m, state.board.criteria);
              const tierInfo = attendanceTier(rate, m.is_custom);
              const dotColor = TIER_DOT[tierInfo.tier] || "#64748B";

              const gBadge =
                m.gender === "M"
                  ? '<span class="fs-card-badge py-0.5 rounded-md bg-blue-100 text-blue-800 text-xs font-bold">남</span>'
                  : m.gender === "F"
                    ? '<span class="fs-card-badge py-0.5 rounded-md bg-rose-100 text-rose-700 text-xs font-bold">여</span>'
                    : '<span class="fs-card-badge py-0.5 rounded-md bg-slate-100 text-slate-400 text-xs">미</span>';

              const ageBadge =
                typeof m.age === "number" && Number.isFinite(m.age)
                  ? `<span class="fs-card-badge py-0.5 rounded-md bg-slate-100 text-slate-700 text-xs font-semibold">${m.age}세</span>`
                  : "";

              const prevLabel = m.is_custom
                ? `신규 · ${tierInfo.tier}(${tierInfo.score}점)`
                : `이전 ${escapeHtml(m.prev_group || "-")} · ${tierInfo.tier}(${tierInfo.score}점 · ${fmtPct(rate)})`;

              const isLeader = isGroupLeader(gIdx, m.id);
              const isCanLeadHighlight = !isLeader && state.highlightCanLead && Boolean(m.can_lead);
              const leaderCardClass = isLeader
                ? "is-group-leader"
                : isCanLeadHighlight
                  ? "is-can-lead-highlight"
                  : "";
              const leaderRoleBadge = isLeader
                ? '<span class="fs-card-badge leader-crown-badge py-0.5 rounded-md text-xs">조장</span>'
                : isCanLeadHighlight
                  ? '<span class="fs-card-badge leader-eligible-badge py-0.5 rounded-md text-xs">조장 가능</span>'
                  : "";

              const moveSelectOptionsHtml = metrics
                .map((gm, idx) => {
                  const targetLocked = idx !== gIdx && isGroupLocked(idx);
                  return `<option value="${idx}" ${idx === gIdx ? "selected" : ""} ${targetLocked ? "disabled" : ""}>${escapeHtml(gm.name)}${targetLocked ? " (잠금)" : ""}</option>`;
                })
                .join("");

              if (isCompactChip) {
                const ageShort =
                  typeof m.age === "number" && Number.isFinite(m.age)
                    ? `<span class="fs-card-badge py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">${m.age}</span>`
                    : "";
                const chipTooltip = `${escapeHtml(m.name)} · ${prevLabel}`;
                return `
                  <div class="drag-card board-member-card ${leaderCardClass} bg-white rounded-lg border border-[#D8E2EC] shadow-xs flex items-center justify-between gap-1 min-w-0" draggable="${isLocked ? "false" : "true"}" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}" title="${chipTooltip}">
                    <div class="board-member-card-info flex items-center gap-1 min-w-0">
                      <span class="fs-tier-dot w-2 h-2 rounded-full shrink-0" style="background-color:${dotColor}"></span>
                      <span class="fs-member-name font-extrabold text-[#171B1F] tracking-tight truncate">${escapeHtml(m.name)}</span>
                      ${leaderRoleBadge}
                      ${gBadge}
                      ${ageShort}
                    </div>
                    <div class="board-member-card-actions flex items-center gap-0.5 shrink-0">
                      <select class="quick-move-select font-medium border border-slate-300 rounded bg-slate-50 text-slate-700 disabled:opacity-60 disabled:cursor-not-allowed" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}" title="${isLocked ? "잠긴 조는 이동할 수 없습니다" : "조 이동"}" ${isLocked ? "disabled" : ""}>
                        ${moveSelectOptionsHtml}
                      </select>
                      <button type="button" class="quick-exclude-btn rounded hover:bg-rose-100 text-slate-400 hover:text-rose-600 disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center font-bold transition" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}" title="${isLocked ? "잠긴 조의 인원은 제외할 수 없습니다" : "조 편성에서 제외"}" ${isLocked ? "disabled" : ""}>×</button>
                    </div>
                  </div>
                `;
              }

              return `
                <div class="drag-card board-member-card ${leaderCardClass} bg-white rounded-xl border border-[#D8E2EC] px-3.5 py-3 shadow-sm flex items-center justify-between gap-2.5" draggable="${isLocked ? "false" : "true"}" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}">
                  <div class="board-member-card-info flex items-center gap-2 min-w-0">
                    <span class="fs-tier-dot w-3 h-3 rounded-full shrink-0" style="background-color:${dotColor}" title="${tierInfo.tier} (${tierInfo.score}점)"></span>
                    <div class="min-w-0">
                      <div class="flex items-center gap-1 flex-wrap">
                        <span class="fs-member-name text-base sm:text-lg font-extrabold text-[#171B1F] tracking-tight">${escapeHtml(m.name)}</span>
                        ${leaderRoleBadge}
                        ${gBadge}
                        ${ageBadge}
                      </div>
                      <div class="fs-card-prev text-xs text-slate-500 mt-0.5 font-medium">${prevLabel}</div>
                    </div>
                  </div>
                  <div class="board-member-card-actions flex items-center gap-1.5 shrink-0">
                    <select class="quick-move-select text-xs font-medium border border-slate-300 rounded-md px-1.5 py-1 bg-slate-50 text-slate-700 disabled:opacity-60 disabled:cursor-not-allowed" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}" title="${isLocked ? "잠긴 조는 이동할 수 없습니다" : "조 이동"}" ${isLocked ? "disabled" : ""}>
                      ${moveSelectOptionsHtml}
                    </select>
                    <button type="button" class="quick-exclude-btn w-7 h-7 rounded-md hover:bg-rose-100 text-slate-400 hover:text-rose-600 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-400 flex items-center justify-center text-base font-bold transition" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}" title="${isLocked ? "잠긴 조의 인원은 제외할 수 없습니다" : "조 편성에서 제외"}" ${isLocked ? "disabled" : ""}>×</button>
                  </div>
                </div>
              `;
            })
            .join("");

          const headerTheme = GROUP_HEADER_THEMES[gIdx % GROUP_HEADER_THEMES.length];
          const colClass = isLocked
            ? "drop-col is-locked rounded-xl border-2 border-amber-400 flex flex-col overflow-hidden"
            : "drop-col rounded-xl border-2 border-[#D8E2EC] flex flex-col overflow-hidden";
          const headerClass = isLocked
            ? "group-col-header border-b-2 border-amber-400 text-white px-4 py-3.5 space-y-1.5"
            : "group-col-header text-white px-4 py-3.5 space-y-1.5";
          const headerThemeHex = isLocked ? headerTheme.lockedBg : headerTheme.bg;
          const lockBtnClass = isLocked
            ? "group-lock-btn w-8 h-8 rounded-lg bg-white hover:bg-slate-100 border border-white shadow-sm transition shrink-0"
            : "group-lock-btn w-8 h-8 rounded-lg bg-transparent hover:bg-white/15 border border-white/25 transition shrink-0";
          const initialLockColor = getContrastIconColor(
            headerThemeHex,
            isLocked ? "#FFFFFF" : "rgba(0,0,0,0)"
          );

          return `
            <div class="${colClass}" style="background-color:${pastel}" data-group-index="${gIdx}">
              <div class="${headerClass}" style="background-color:${headerThemeHex}">
                <div class="flex items-center justify-between gap-2">
                  <input type="text" class="group-name-input bg-white/15 hover:bg-white/25 focus:bg-white focus:text-[#171B1F] disabled:opacity-80 disabled:cursor-not-allowed disabled:hover:bg-white/15 text-white font-extrabold text-lg sm:text-xl px-2.5 py-1 rounded-lg min-w-0 flex-1 w-full focus:outline-none transition" value="${escapeHtml(mInfo.name)}" data-group-index="${gIdx}" ${isLocked ? "disabled" : ""} />
                  <div class="flex items-center gap-1.5 shrink-0">
                    <button type="button" class="${lockBtnClass}" style="color:${initialLockColor}" data-group-index="${gIdx}" aria-pressed="${isLocked ? "true" : "false"}" title="${isLocked ? "조 잠금 해제" : "조 잠그기 (이동·이름 수정·자동편성 고정)"}">${renderLockIconSvg(isLocked, "w-4 h-4")}</button>
                    <span class="fs-group-count text-sm sm:text-base font-extrabold px-3 py-0.5 rounded-full bg-white/20">${mInfo.count}명</span>
                  </div>
                </div>
                <div class="fs-group-stats flex items-center justify-between text-xs sm:text-sm font-medium text-white/85">
                  <span>점수 ${mInfo.avgScore.toFixed(1)}점 · 남${mInfo.males}/여${mInfo.females}</span>
                  <span>${mInfo.avgAge !== null ? `${mInfo.avgAge.toFixed(1)}세` : "나이 -"} · 겹침 ${mInfo.overlapPairs}</span>
                </div>
              </div>
              <div class="group-members-container p-2.5 space-y-2 flex-1 min-h-[180px]">
                ${cardsHtml || '<div class="text-center text-xs text-slate-400 py-8">여기로 인원을 드래그하세요</div>'}
              </div>
            </div>
          `;
        })
        .join("");

      applyDynamicLockIconColors(board);
      wireBoardInteractions(board, metrics);
    }
  }

  // 3. Populate Quick Add Target Group Select
  const qaSel = document.getElementById("quickAddTargetGroup");
  if (qaSel) {
    qaSel.innerHTML =
      `<option value="auto">자동 배치 (최소 인원 조)</option>` +
      metrics
        .map(
          (gm, idx) =>
            `<option value="${idx}" ${isGroupLocked(idx) ? "disabled" : ""}>${escapeHtml(gm.name)}${isGroupLocked(idx) ? " (잠금)" : "에 바로 배치"}</option>`
        )
        .join("");
  }

  // 4. Excluded Members Tray
  renderExcludedTray(memberMap, metrics);

  // 5. Sync Leader Settings Drawer UI
  renderLeaderSettingsUI();

  if (typeof lucide !== "undefined") {
    lucide.createIcons();
  }
}

function wireBoardInteractions(board, metrics) {
  board.querySelectorAll(".group-lock-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.groupIndex, 10);
      toggleGroupLock(idx);
    });
  });

  board.querySelectorAll(".group-name-input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const idx = parseInt(inp.dataset.groupIndex, 10);
      if (isGroupLocked(idx)) {
        renderGroupingStudio();
        return;
      }
      state.board.groupNames[idx] = inp.value.trim() || `${idx + 1}조`;
      state.hasUnsavedChanges = true;
      renderGroupingStudio();
    });
  });

  board.querySelectorAll(".quick-move-select").forEach((sel) => {
    sel.addEventListener("change", () => {
      const memberId = sel.dataset.memberId;
      const fromIdx = parseInt(sel.dataset.fromGroup, 10);
      const toIdx = parseInt(sel.value, 10);
      moveMemberBetweenGroups(memberId, fromIdx, toIdx);
    });
  });

  board.querySelectorAll(".drag-card").forEach((card) => {
    card.addEventListener("dragstart", (e) => {
      const fromIdx = parseInt(card.dataset.fromGroup, 10);
      if (isGroupLocked(fromIdx)) {
        e.preventDefault();
        return;
      }
      dragState.memberId = card.dataset.memberId;
      dragState.fromGroupIdx = fromIdx;
      card.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", dragState.memberId);
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      board.querySelectorAll(".drop-col").forEach((col) => {
        col.classList.remove("drag-over");
        col.classList.remove("drag-blocked");
      });
      document.getElementById("excludedDropZone")?.classList.remove("drag-over");
    });
  });

  board.querySelectorAll(".drop-col").forEach((col) => {
    col.addEventListener("dragover", (e) => {
      e.preventDefault();
      const toIdx = parseInt(col.dataset.groupIndex, 10);
      if (isGroupLocked(toIdx)) {
        e.dataTransfer.dropEffect = "none";
        col.classList.add("drag-blocked");
        return;
      }
      e.dataTransfer.dropEffect = "move";
      col.classList.add("drag-over");
    });
    col.addEventListener("dragleave", (e) => {
      if (!col.contains(e.relatedTarget)) {
        col.classList.remove("drag-over");
        col.classList.remove("drag-blocked");
      }
    });
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("drag-over");
      col.classList.remove("drag-blocked");
      const toIdx = parseInt(col.dataset.groupIndex, 10);
      if (isGroupLocked(toIdx)) {
        showToast("🔒 잠긴 조는 변경할 수 없습니다.");
        dragState = { memberId: null, fromGroupIdx: -1 };
        return;
      }
      const memberId = dragState.memberId || e.dataTransfer.getData("text/plain");
      if (memberId && dragState.fromGroupIdx >= 0 && toIdx !== dragState.fromGroupIdx) {
        moveMemberBetweenGroups(memberId, dragState.fromGroupIdx, toIdx);
      } else if (memberId && dragState.fromGroupIdx === -2) {
        includeMemberToGrouping(memberId, toIdx, metrics);
      }
      dragState = { memberId: null, fromGroupIdx: -1 };
    });
  });

  board.querySelectorAll(".quick-exclude-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const fromIdx = parseInt(btn.dataset.fromGroup, 10);
      if (isGroupLocked(fromIdx)) {
        showToast("🔒 잠긴 조의 인원은 제외할 수 없습니다.");
        return;
      }
      excludeMemberFromGrouping(btn.dataset.memberId);
    });
  });
}

function renderExcludedTray(memberMap, metrics) {
  const excludedMembers = state.members.filter((m) => state.board.excludedIds.has(m.id));
  const countEl = document.getElementById("excludedTrayCount");
  const trayList = document.getElementById("excludedTrayList");
  const exZone = document.getElementById("excludedDropZone");

  if (countEl) countEl.textContent = `${excludedMembers.length}명`;

  if (trayList) {
    if (excludedMembers.length === 0) {
      trayList.innerHTML = '<span class="text-xs text-slate-400">제외된 인원이 없습니다.</span>';
    } else {
      trayList.innerHTML = excludedMembers
        .map((m) => {
          const rate = selectRate(m, state.board.criteria);
          return `
            <div class="drag-card inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-xs shadow-xs" draggable="true" data-excluded-id="${escapeHtml(m.id)}">
              <span class="fs-member-name-chip font-semibold text-slate-700">${escapeHtml(m.name)}</span>
              <span class="fs-excluded-meta text-[10px] text-slate-400">${escapeHtml(m.prev_group || "-")} · ${m.is_custom ? "신규" : fmtPct(rate)}</span>
              <button type="button" class="restore-excluded-btn ml-0.5 px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-bold transition" data-member-id="${escapeHtml(m.id)}">+ 포함</button>
            </div>
          `;
        })
        .join("");

      trayList.querySelectorAll(".restore-excluded-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          includeMemberToGrouping(btn.dataset.memberId, null, metrics);
        });
      });

      trayList.querySelectorAll("[data-excluded-id]").forEach((chip) => {
        chip.addEventListener("dragstart", (e) => {
          dragState.memberId = chip.dataset.excludedId;
          dragState.fromGroupIdx = -2;
          chip.classList.add("dragging");
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", dragState.memberId);
        });
        chip.addEventListener("dragend", () => {
          chip.classList.remove("dragging");
          document
            .querySelectorAll("#groupingBoard .drop-col")
            .forEach((col) => col.classList.remove("drag-over"));
        });
      });
    }
  }

  if (exZone) {
    exZone.ondragover = (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      exZone.classList.add("drag-over");
    };
    exZone.ondragleave = (e) => {
      if (!exZone.contains(e.relatedTarget)) {
        exZone.classList.remove("drag-over");
      }
    };
    exZone.ondrop = (e) => {
      e.preventDefault();
      exZone.classList.remove("drag-over");
      const memberId = dragState.memberId || e.dataTransfer.getData("text/plain");
      if (memberId && dragState.fromGroupIdx >= 0) {
        excludeMemberFromGrouping(memberId);
      }
      dragState = { memberId: null, fromGroupIdx: -1 };
    };
  }
}

function findSmallestGroupIdx() {
  let minIdx = -1;
  let minLen = Infinity;
  state.board.groups.forEach((arr, idx) => {
    if (isGroupLocked(idx)) return;
    if (arr.length < minLen) {
      minLen = arr.length;
      minIdx = idx;
    }
  });
  return minIdx;
}

function moveMemberBetweenGroups(memberId, fromIdx, toIdx) {
  if (fromIdx === toIdx) return;
  if (!state.board.groups[fromIdx] || !state.board.groups[toIdx]) return;
  if (isGroupLocked(fromIdx) || isGroupLocked(toIdx)) {
    showToast("🔒 잠긴 조는 변경할 수 없습니다.");
    renderGroupingStudio();
    return;
  }
  const wasLeader = isGroupLeader(fromIdx, memberId);
  if (wasLeader) {
    state.board.leaders.delete(fromIdx);
  }
  state.board.groups[fromIdx] = state.board.groups[fromIdx].filter((id) => id !== memberId);
  if (!state.board.groups[toIdx].includes(memberId)) {
    state.board.groups[toIdx].push(memberId);
  }
  sortGroupWithLeaderFirst(toIdx);
  state.hasUnsavedChanges = true;
  renderGroupingStudio();
  if (wasLeader) {
    const member = getMemberMap().get(memberId);
    showToast(`👑 ${member?.name || "선택 인원"}님이 다른 조로 이동해 조장 지정이 자동 해제되었습니다.`);
  }
}

function excludeMemberFromGrouping(memberId) {
  const fromIdx = findMemberGroupIdx(memberId);
  if (fromIdx >= 0 && isGroupLocked(fromIdx)) {
    showToast("🔒 잠긴 조의 인원은 제외할 수 없습니다.");
    return;
  }
  if (fromIdx >= 0 && isGroupLeader(fromIdx, memberId)) {
    state.board.leaders.delete(fromIdx);
  }
  const member = getMemberMap().get(memberId);
  state.board.excludedIds.add(memberId);
  state.board.groups = state.board.groups.map((arr) => arr.filter((id) => id !== memberId));
  state.hasUnsavedChanges = true;
  renderGroupingStudio();
  if (member) {
    showToast(`${member.name}님을 조 편성에서 제외했습니다.`);
  }
}

function includeMemberToGrouping(memberId, targetGroupIdx = null) {
  const member = getMemberMap().get(memberId);
  if (state.currentGrouping) {
    if (targetGroupIdx !== null && isGroupLocked(targetGroupIdx)) {
      showToast("🔒 잠긴 조에는 인원을 추가할 수 없습니다.");
      return;
    }
    const dest =
      targetGroupIdx !== null && state.board.groups[targetGroupIdx]
        ? targetGroupIdx
        : findSmallestGroupIdx();
    if (dest === -1) {
      showToast("🔒 모든 조가 잠겨 있어 인원을 배치할 수 없습니다. 최소 1개 조의 잠금을 해제해 주세요.");
      return;
    }
    state.board.excludedIds.delete(memberId);
    state.board.groups = state.board.groups.map((arr) => arr.filter((id) => id !== memberId));
    state.board.groups[dest].push(memberId);
    sortGroupWithLeaderFirst(dest);
    state.hasUnsavedChanges = true;
    const gName = state.board.groupNames[dest] || `${dest + 1}조`;
    if (member) showToast(`${member.name}님을 ${gName}에 포함했습니다.`);
  } else {
    state.board.excludedIds.delete(memberId);
    if (member) showToast(`${member.name}님을 편성 대상에 포함했습니다.`);
  }
  renderGroupingStudio();
}

// ============================================================================
// API Actions
// ============================================================================

async function loadInitialData() {
  try {
    const [, membersRes, groupingsRes, latestRes] = await Promise.all([
      apiFetch("/api/health"),
      apiFetch("/api/members?includeInactive=true"),
      apiFetch("/api/groupings"),
      apiFetch("/api/groupings/latest"),
    ]);

    state.members = membersRes.members || [];
    state.groupings = groupingsRes.groupings || [];
    state.currentGrouping = latestRes.grouping || null;

    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
  } catch (err) {
    const badge = document.getElementById("dataSourceBadge");
    if (badge) {
      badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> D1 연결 오류`;
    }
    showToast(err.message || "초기 데이터를 불러오지 못했습니다.");
  }
}

async function runAutoGrouping() {
  const countInput = document.getElementById("newGroupCountInput");
  const criteriaSelect = document.getElementById("groupingCriteriaSelect");
  const k = parseInt(countInput?.value || "4", 10);
  const criteria = criteriaSelect?.value === "sunday" ? "sunday" : "overall";

  if (!Number.isInteger(k) || k < 1) {
    showToast("새 조 개수는 1 이상의 정수로 입력해 주세요.");
    return;
  }

  const hasActiveLocks = Boolean(state.currentGrouping && state.board.lockedGroups.size > 0);
  let lockedGroupsPayload;
  let groupNamesPayload;
  let lockedLeadersPayload;

  if (hasActiveLocks) {
    const sortedLockedIdx = Array.from(state.board.lockedGroups).sort((a, b) => a - b);
    if (sortedLockedIdx.some((idx) => idx >= k)) {
      showToast("새 조 개수가 잠긴 조 번호보다 작아 자동 편성을 실행할 수 없습니다.");
      return;
    }
    if (sortedLockedIdx.length >= k) {
      showToast("🔒 모든 조가 잠겨 있어 자동 조 편성을 실행할 수 없습니다. 최소 1개 조의 잠금을 해제해 주세요.");
      return;
    }
    lockedGroupsPayload = sortedLockedIdx.map((idx) => ({
      group_no: idx + 1,
      member_ids: [...(state.board.groups[idx] || [])],
    }));
    groupNamesPayload = Array.from(
      { length: k },
      (_, i) => state.board.groupNames[i] || `${i + 1}조`
    );
    const nextLockedLeaders = {};
    for (const idx of sortedLockedIdx) {
      const lid = state.board.leaders.get(idx);
      if (lid && state.board.groups[idx]?.includes(lid)) {
        nextLockedLeaders[String(idx + 1)] = lid;
      }
    }
    if (Object.keys(nextLockedLeaders).length > 0) {
      lockedLeadersPayload = nextLockedLeaders;
    }
  }

  const btn = document.getElementById("btnRunAutoGroup");
  if (btn) btn.disabled = true;

  try {
    const excludedIds = Array.from(state.board.excludedIds);
    const reqBody = {
      num_groups: k,
      criteria,
      excluded_ids: excludedIds,
    };
    if (lockedGroupsPayload) {
      reqBody.locked_groups = lockedGroupsPayload;
      reqBody.group_names = groupNamesPayload;
      if (lockedLeadersPayload) {
        reqBody.leaders = lockedLeadersPayload;
      }
    }
    const res = await apiFetch("/api/groupings/auto", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
    });

    state.currentGrouping = res.grouping;
    const groupingsRes = await apiFetch("/api/groupings");
    state.groupings = groupingsRes.groupings || [];
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    showToast(
      lockedGroupsPayload
        ? `잠긴 조 ${lockedGroupsPayload.length}개를 고정한 채 ${k}개 조 재편성을 완료했습니다.`
        : `${k}개 조 자동 편성을 완료하고 D1에 저장했습니다.`
    );
  } catch (err) {
    showToast(err.message || "자동 조 편성 중 오류가 발생했습니다.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function computeNextGroupingVersionClient(groupingsDesc, nextNumGroups) {
  const chronological = [...(groupingsDesc || [])].reverse();
  let major = 0;
  let minor = 0;
  let prevNumGroups = null;

  for (const g of chronological) {
    const n = g?.num_groups;
    if (!Number.isInteger(n) || n < 1) continue;
    if (prevNumGroups === null) {
      major = 1;
      minor = 1;
    } else if (n !== prevNumGroups) {
      major += 1;
      minor = 1;
    } else {
      minor += 1;
    }
    prevNumGroups = n;
  }

  if (prevNumGroups === null) {
    return { major: 1, minor: 1 };
  }
  if (nextNumGroups !== prevNumGroups) {
    return { major: major + 1, minor: 1 };
  }
  return { major, minor: minor + 1 };
}

function formatDefaultGroupingTitleClient(version, numGroups, date = new Date()) {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const pad2 = (n) => String(n).padStart(2, "0");
  const ts = `${pad2(kst.getUTCMonth() + 1)}_${pad2(kst.getUTCDate())}_${pad2(kst.getUTCHours())}${pad2(kst.getUTCMinutes())}${pad2(kst.getUTCSeconds())}`;
  return `V${version.major}.${version.minor}_${numGroups}개조_(${ts})`;
}

let saveVersionDefaultPreview = "";

function updateSaveVersionPreview() {
  const input = document.getElementById("saveVersionTitleInput");
  const preview = document.getElementById("saveVersionPreviewText");
  if (!preview) return;
  const typed = (input?.value || "").trim();
  preview.textContent = typed || saveVersionDefaultPreview;
}

function openSaveVersionModal() {
  if (!state.currentGrouping) return;
  const modal = document.getElementById("saveVersionModal");
  const input = document.getElementById("saveVersionTitleInput");
  const version = computeNextGroupingVersionClient(state.groupings, state.board.numGroups);
  saveVersionDefaultPreview = formatDefaultGroupingTitleClient(version, state.board.numGroups);

  if (input) {
    input.value = "";
    input.placeholder = `미입력 시: ${saveVersionDefaultPreview}`;
  }
  updateSaveVersionPreview();

  modal?.classList.remove("hidden");
  modal?.classList.add("flex");
  if (typeof lucide !== "undefined") {
    lucide.createIcons();
  }
  setTimeout(() => input?.focus(), 0);
}

function closeSaveVersionModal() {
  const modal = document.getElementById("saveVersionModal");
  modal?.classList.add("hidden");
  modal?.classList.remove("flex");
}

async function saveManualGrouping(customTitle = "") {
  if (!state.currentGrouping) return;

  const assignments = [];
  state.board.groups.forEach((ids, idx) => {
    for (const memberId of ids) {
      assignments.push({ member_id: memberId, group_no: idx + 1 });
    }
  });
  for (const excludedId of state.board.excludedIds) {
    assignments.push({ member_id: excludedId, group_no: 0 });
  }

  const lockedGroups = Array.from(state.board.lockedGroups)
    .map((idx) => idx + 1)
    .sort((a, b) => a - b);

  pruneInvalidLeaders();
  const leadersPayload = {};
  for (const [idx, memberId] of Array.from(state.board.leaders.entries()).sort((a, b) => a[0] - b[0])) {
    leadersPayload[String(idx + 1)] = memberId;
  }

  const btn = document.getElementById("btnSaveManualGrouping");
  const confirmBtn = document.getElementById("btnConfirmSaveVersion");
  if (btn) btn.disabled = true;
  if (confirmBtn) confirmBtn.disabled = true;

  try {
    const trimmedTitle = String(customTitle || "").trim();
    const reqBody = {
      num_groups: state.board.numGroups,
      group_names: state.board.groupNames,
      assignments,
      locked_groups: lockedGroups,
      leaders: leadersPayload,
      criteria: state.board.criteria,
      source_grouping_id: state.currentGrouping.id,
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
    };

    const res = await apiFetch("/api/groupings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
    });

    closeSaveVersionModal();
    state.currentGrouping = res.grouping;
    const groupingsRes = await apiFetch("/api/groupings");
    state.groupings = groupingsRes.groupings || [];
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    const savedLabel = res.grouping?.title || "새 버전";
    showToast(`'${savedLabel}' 버전으로 롤백 이력에 저장했습니다.`);
  } catch (err) {
    showToast(err.message || "저장 중 오류가 발생했습니다.");
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
    renderSaveButtonState();
  }
}

async function loadGroupingById(id) {
  if (!id) return;
  try {
    const res = await apiFetch(`/api/groupings/${encodeURIComponent(id)}`);
    state.currentGrouping = res.grouping;
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
  } catch (err) {
    showToast(err.message || "조편성 이력을 불러오지 못했습니다.");
  }
}

async function deleteCurrentGrouping() {
  if (!state.currentGrouping) return;
  const targetId = state.currentGrouping.id;
  try {
    await apiFetch(`/api/groupings/${encodeURIComponent(targetId)}`, {
      method: "DELETE",
    });
    const [groupingsRes, latestRes] = await Promise.all([
      apiFetch("/api/groupings"),
      apiFetch("/api/groupings/latest"),
    ]);
    state.groupings = groupingsRes.groupings || [];
    state.currentGrouping = latestRes.grouping || null;
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    showToast("선택된 조편성을 삭제했습니다.");
  } catch (err) {
    showToast(err.message || "조편성 삭제에 실패했습니다.");
  }
}

// ============================================================================
// Modal 1: File Upload
// ============================================================================

function openUploadModal() {
  const modal = document.getElementById("uploadModal");
  const errBox = document.getElementById("uploadErrorBox");
  if (errBox) {
    errBox.textContent = "";
    errBox.classList.add("hidden");
  }
  modal?.classList.remove("hidden");
  modal?.classList.add("flex");
}

function closeUploadModal() {
  const modal = document.getElementById("uploadModal");
  modal?.classList.add("hidden");
  modal?.classList.remove("flex");
}

async function handleUploadSubmit(e) {
  e.preventDefault();
  const memInput = document.getElementById("uploadMembersFile");
  const attInput = document.getElementById("uploadAttendanceFile");
  const errBox = document.getElementById("uploadErrorBox");
  const submitBtn = document.getElementById("btnSubmitUpload");

  const memFile = memInput?.files?.[0];
  const attFile = attInput?.files?.[0];

  if (!memFile || !attFile) {
    if (errBox) {
      errBox.textContent = "인적사항 파일과 출석부 파일을 모두 선택해 주세요.";
      errBox.classList.remove("hidden");
    }
    return;
  }

  const formData = new FormData();
  formData.append("members_file", memFile);
  formData.append("attendance_file", attFile);

  if (errBox) errBox.classList.add("hidden");
  if (submitBtn) submitBtn.disabled = true;

  try {
    const res = await apiFetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    closeUploadModal();
    if (memInput) memInput.value = "";
    if (attInput) attInput.value = "";

    const [membersRes, groupingsRes, latestRes] = await Promise.all([
      apiFetch("/api/members?includeInactive=true"),
      apiFetch("/api/groupings"),
      apiFetch("/api/groupings/latest"),
    ]);
    state.members = membersRes.members || [];
    state.groupings = groupingsRes.groupings || [];
    state.currentGrouping = latestRes.grouping || null;
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    showToast(`${res.count}명의 명단·출석 데이터를 병합해 D1에 저장했습니다.`);
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message || "파일 업로드 중 오류가 발생했습니다.";
      errBox.classList.remove("hidden");
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// ============================================================================
// Modal 2: Roster Include/Exclude & Custom Member
// ============================================================================

function openRosterModal() {
  state.rosterDraftExcluded = new Set(state.board.excludedIds);
  const search = document.getElementById("rosterModalSearch");
  if (search) search.value = "";
  renderRosterModalList();
  const modal = document.getElementById("rosterModal");
  modal?.classList.remove("hidden");
  modal?.classList.add("flex");
}

function closeRosterModal() {
  const modal = document.getElementById("rosterModal");
  modal?.classList.add("hidden");
  modal?.classList.remove("flex");
}

function renderRosterModalList() {
  const q = (document.getElementById("rosterModalSearch")?.value || "").trim().toLowerCase();
  const filtered = state.members.filter(
    (m) =>
      !q ||
      m.name.toLowerCase().includes(q) ||
      (m.prev_group || "").toLowerCase().includes(q)
  );
  const includedCnt = state.members.filter((m) => !state.rosterDraftExcluded.has(m.id)).length;
  const summaryEl = document.getElementById("rosterModalSummary");
  if (summaryEl) {
    summaryEl.textContent = `총 ${state.members.length}명 중 ${includedCnt}명 포함 (제외 ${state.members.length - includedCnt}명)`;
  }

  const listEl = document.getElementById("rosterModalList");
  if (!listEl) return;

  listEl.innerHTML = filtered
    .map((m) => {
      const checked = !state.rosterDraftExcluded.has(m.id);
      const rate = selectRate(m, state.board.criteria);
      const tierInfo = attendanceTier(rate, m.is_custom);
      const lockedGrpIdx = findMemberGroupIdx(m.id);
      const isInLockedGroup = lockedGrpIdx >= 0 && isGroupLocked(lockedGrpIdx);
      return `
        <label class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border ${
          isInLockedGroup ? "cursor-not-allowed" : "cursor-pointer"
        } transition ${
          checked ? "bg-white border-[#BFD4E6]" : "bg-slate-50 border-slate-200 opacity-60"
        }">
          <div class="flex items-center gap-2 min-w-0">
            <input type="checkbox" class="roster-chk accent-[#2F618C] w-4 h-4 disabled:opacity-60 disabled:cursor-not-allowed" data-member-id="${escapeHtml(m.id)}" ${checked ? "checked" : ""} ${isInLockedGroup ? "disabled" : ""} />
            <div class="min-w-0">
              <div class="text-xs font-bold text-[#171B1F] truncate">${escapeHtml(m.name)}${isInLockedGroup ? `<span class="inline-flex align-middle ml-1" style="color:${getContrastIconColor("#FFFFFF")}" title="잠긴 조 소속">${renderLockIconSvg(true, "w-3 h-3")}</span>` : ""}</div>
              <div class="text-[10px] text-slate-500">${escapeHtml(m.prev_group || "-")} · ${m.is_custom ? "신규" : fmtPct(rate)}</div>
            </div>
          </div>
          ${
            m.is_custom
              ? `<button type="button" class="btn-del-custom text-[11px] text-rose-500 hover:text-rose-700 font-semibold px-1" data-member-id="${escapeHtml(m.id)}">삭제</button>`
              : `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">${tierInfo.tier}</span>`
          }
        </label>
      `;
    })
    .join("");

  listEl.querySelectorAll(".roster-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.memberId;
      const lockedGrpIdx = findMemberGroupIdx(id);
      if (lockedGrpIdx >= 0 && isGroupLocked(lockedGrpIdx)) {
        chk.checked = true;
        return;
      }
      if (chk.checked) state.rosterDraftExcluded.delete(id);
      else state.rosterDraftExcluded.add(id);
      renderRosterModalList();
    });
  });

  listEl.querySelectorAll(".btn-del-custom").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.dataset.memberId;
      try {
        await apiFetch(`/api/members/${encodeURIComponent(id)}`, { method: "DELETE" });
        state.members = state.members.filter((m) => m.id !== id);
        state.rosterDraftExcluded.delete(id);
        state.board.excludedIds.delete(id);
        state.board.groups = state.board.groups.map((arr) => arr.filter((x) => x !== id));
        pruneInvalidLeaders();
        renderRosterModalList();
        renderGroupingStudio();
        showToast("신규 인원을 삭제했습니다.");
      } catch (err) {
        showToast(err.message || "삭제 중 오류가 발생했습니다.");
      }
    });
  });
}

async function applyRosterModal() {
  for (let i = 0; i < state.board.groups.length; i++) {
    if (isGroupLocked(i)) {
      for (const id of state.board.groups[i]) {
        state.rosterDraftExcluded.delete(id);
      }
    }
  }

  let unplacedDueToLocks = 0;
  if (state.currentGrouping && findSmallestGroupIdx() === -1) {
    const currentlyAssigned = new Set(state.board.groups.flat());
    for (const m of state.members) {
      if (!state.rosterDraftExcluded.has(m.id) && !currentlyAssigned.has(m.id)) {
        state.rosterDraftExcluded.add(m.id);
        unplacedDueToLocks += 1;
      }
    }
  }

  const activeUpdates = state.members.map((m) => ({
    id: m.id,
    active: !state.rosterDraftExcluded.has(m.id),
  }));

  try {
    const res = await apiFetch("/api/members/demographics-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [], activeUpdates }),
    });
    state.members = res.members || state.members;
    state.board.excludedIds = new Set(state.rosterDraftExcluded);

    if (state.currentGrouping) {
      const assignedSet = new Set();
      state.board.groups = state.board.groups.map((arr, idx) =>
        arr.filter((id) => {
          if (!isGroupLocked(idx) && state.board.excludedIds.has(id)) return false;
          assignedSet.add(id);
          return true;
        })
      );
      for (const m of state.members) {
        if (!state.board.excludedIds.has(m.id) && !assignedSet.has(m.id)) {
          const dest = findSmallestGroupIdx();
          if (dest !== -1) {
            state.board.groups[dest].push(m.id);
          } else {
            state.board.excludedIds.add(m.id);
            unplacedDueToLocks += 1;
          }
        }
      }
      pruneInvalidLeaders();
      for (let i = 0; i < state.board.numGroups; i++) {
        sortGroupWithLeaderFirst(i);
      }
      state.hasUnsavedChanges = true;
    }

    closeRosterModal();
    renderGroupingStudio();
    if (unplacedDueToLocks > 0) {
      showToast(`🔒 모든 조가 잠겨 있어 ${unplacedDueToLocks}명을 조에 배치하지 못했습니다.`);
    } else {
      showToast("인원 추가·제외 설정을 반영했습니다.");
    }
  } catch (err) {
    showToast(err.message || "인원 설정 저장에 실패했습니다.");
  }
}

async function createMemberFromInput(name, genderVal, ageVal, targetGroupVal = null) {
  const trimmed = (name || "").trim();
  if (!trimmed) {
    showToast("이름을 입력해 주세요.");
    return null;
  }

  let resolvedDest = -1;
  if (state.currentGrouping) {
    if (targetGroupVal !== null && targetGroupVal !== "auto") {
      const parsed = parseInt(targetGroupVal, 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed < state.board.numGroups) {
        if (isGroupLocked(parsed)) {
          showToast("🔒 잠긴 조에는 인원을 추가할 수 없습니다.");
          return null;
        }
        resolvedDest = parsed;
      }
    }
    if (resolvedDest === -1) {
      resolvedDest = findSmallestGroupIdx();
      if (resolvedDest === -1) {
        showToast("🔒 모든 조가 잠겨 있어 인원을 추가할 수 없습니다. 최소 1개 조의 잠금을 해제해 주세요.");
        return null;
      }
    }
  }

  const res = await apiFetch("/api/members", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: trimmed,
      gender: genderVal || null,
      age_or_birth_year: ageVal || null,
      prev_group: "신규",
    }),
  });

  const created = res.member;
  state.members.push(created);

  if (state.currentGrouping && resolvedDest >= 0) {
    state.board.groups[resolvedDest].push(created.id);
    state.hasUnsavedChanges = true;
  }

  return created;
}

// ============================================================================
// Modal 3: Demographics Input / Excel Upload
// ============================================================================

function openDemoModal() {
  state.demoDraftMap = new Map();
  for (const m of state.members) {
    const ageVal = m.birth_year ? String(m.birth_year) : m.age !== null ? String(m.age) : "";
    state.demoDraftMap.set(m.id, {
      gender: m.gender || null,
      ageInput: ageVal,
      canLead: Boolean(m.can_lead),
    });
  }
  renderDemoModalTable();
  const modal = document.getElementById("demoModal");
  modal?.classList.remove("hidden");
  modal?.classList.add("flex");
}

function closeDemoModal() {
  const modal = document.getElementById("demoModal");
  modal?.classList.add("hidden");
  modal?.classList.remove("flex");
}

// ============================================================================
// Settings Slide-Over Drawer
// ============================================================================

function openSettingsDrawer() {
  const root = document.getElementById("settingsDrawerRoot");
  const triggerBtn = document.getElementById("btnOpenSettingsDrawer");
  if (!root) return;

  state.settingsDrawerOpen = true;
  root.classList.add("is-open");
  root.setAttribute("aria-hidden", "false");
  if (triggerBtn) {
    triggerBtn.classList.add("is-active");
    triggerBtn.setAttribute("aria-expanded", "true");
  }
  document.getElementById("btnCloseSettingsDrawer")?.focus();
}

function closeSettingsDrawer() {
  const root = document.getElementById("settingsDrawerRoot");
  const triggerBtn = document.getElementById("btnOpenSettingsDrawer");
  if (!root) return;

  const wasOpen = state.settingsDrawerOpen;
  const activeEl = document.activeElement;
  const focusInsideDrawer = activeEl instanceof Node && root.contains(activeEl);

  state.settingsDrawerOpen = false;
  root.classList.remove("is-open");
  root.setAttribute("aria-hidden", "true");
  hideDemographicsTooltip(true);
  closeDeployGuideLightbox();
  visualGuideControllers.forEach((ctrl) => ctrl.deactivate());
  if (triggerBtn) {
    triggerBtn.classList.remove("is-active");
    triggerBtn.setAttribute("aria-expanded", "false");
    if (wasOpen && focusInsideDrawer) {
      triggerBtn.focus();
    }
  }
}

function toggleSettingsDrawer() {
  if (state.settingsDrawerOpen) {
    closeSettingsDrawer();
  } else {
    openSettingsDrawer();
  }
}

// ============================================================================
// Google Apps Script Integration (Settings Drawer)
// ============================================================================

const STORAGE_KEYS = {
  appsScriptAttendanceUrl: "mq1_apps_script_url_attendance",
  appsScriptDemographicsUrl: "mq1_apps_script_url_demographics",
  appsScriptLastSync: "mq1_apps_script_last_sync",
  fontScales: "mq1_font_scale_settings",
  boardLayout: "mq1_board_layout_settings",
  highlightCanLead: "mq1_highlight_can_lead",
};

const APPS_SCRIPT_CODE_TEMPLATE = `/**
 * 청년부 조편성 스튜디오 - Google Apps Script 연동 코드 (Code.gs)
 * 1) 출석부 연동 (?format=json&type=attendance)
 * 2) 인적사항 연동 (?format=json&type=demographics)
 *    - 인적사항 시트는 상단 '성별·나이 입력 / 엑셀 > 엑셀 양식 받기'의
 *      열 헤더(기존조, 이름, 성별, 나이_또는_출생연도)에 맞춰 기입해 주세요.
 */
function doGet(e) {
  var type = (e && e.parameter && e.parameter.type) ? String(e.parameter.type) : 'attendance';
  var data = (type === 'demographics') ? getDemographicsData() : getAttendanceData();
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function getDemographicsData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var targetSheet = null;
  var nameAliases = ['이름', '성명', 'name'];
  var demoAliases = ['성별', 'gender', 'sex', '나이_또는_출생연도', '나이', '출생연도', '생년', 'age', 'birth'];

  for (var s = 0; s < sheets.length; s++) {
    var sh = sheets[s];
    if (sh.getLastRow() < 2 || sh.getLastColumn() < 2) continue;
    var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function(h) {
      return String(h || '').trim().toLowerCase();
    });
    var hasName = headers.some(function(h) { return nameAliases.indexOf(h) !== -1; });
    var hasDemo = headers.some(function(h) { return demoAliases.indexOf(h) !== -1; });
    if (hasName && hasDemo) {
      targetSheet = sh;
      break;
    }
  }

  if (!targetSheet) {
    return {
      spreadsheetTitle: ss.getName(),
      syncedAt: new Date().toISOString(),
      sheetName: null,
      rows: []
    };
  }

  var values = targetSheet.getDataRange().getValues();
  var headersRow = values[0].map(function(h) { return String(h || '').trim(); });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var obj = {};
    var hasAny = false;
    for (var c = 0; c < headersRow.length; c++) {
      var key = headersRow[c];
      if (!key) continue;
      var val = values[r][c];
      if (val !== '' && val !== null && val !== undefined) hasAny = true;
      obj[key] = val;
    }
    if (hasAny) rows.push(obj);
  }

  return {
    spreadsheetTitle: ss.getName(),
    syncedAt: new Date().toISOString(),
    sheetName: targetSheet.getName(),
    rows: rows
  };
}

function getAttendanceData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ssName = ss.getName();
  var sheets = ss.getSheets().filter(function(sh) {
    var n = sh.getName();
    return n.indexOf('분기') !== -1 && n.indexOf('요약') === -1;
  });

  var detectedMeetings = [];
  for (var s = 0; s < sheets.length && detectedMeetings.length === 0; s++) {
    var sh = sheets[s];
    var lastCol = sh.getLastColumn();
    if (lastCol < 3) continue;
    var headerRows = sh.getRange(1, 1, 2, lastCol).getValues();
    var row1 = headerRows[0], row2 = headerRows[1];
    var firstDateCol = -1, secondDateCol = lastCol;
    for (var c = 2; c < lastCol; c++) {
      var v1 = row1[c];
      if (v1 !== '' && v1 !== null && v1 !== undefined) {
        if (firstDateCol === -1) firstDateCol = c;
        else { secondDateCol = c; break; }
      }
    }
    if (firstDateCol !== -1) {
      for (var c2 = firstDateCol; c2 < secondDateCol; c2++) {
        var mClean = String(row2[c2] || '').replace(/\\r?\\n/g, '').trim();
        if (mClean && detectedMeetings.indexOf(mClean) === -1) detectedMeetings.push(mClean);
      }
    }
  }

  var meetings = detectedMeetings.length > 0 ? detectedMeetings : ['주일예배', '오후모임', '조별모임'];
  var blockSize = meetings.length;
  var quarters = [];

  sheets.forEach(function(sheet) {
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow < 3 || lastCol < 3) return;
    var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    var row1 = values[0], row2 = values[1];
    var cols = [], colIndices = [];
    var curDate = '', curMonth = 0, offsetInBlock = blockSize;

    for (var c = 2; c < lastCol; c++) {
      var dVal = row1[c];
      if (dVal !== '' && dVal !== null && dVal !== undefined) {
        if (dVal instanceof Date) {
          curMonth = dVal.getMonth() + 1;
          curDate = curMonth + '/' + dVal.getDate();
        } else {
          curDate = String(dVal).trim();
          curMonth = parseInt(curDate.split('/')[0], 10) || 0;
        }
        offsetInBlock = 0;
      }
      if (offsetInBlock >= blockSize || !curDate) continue;
      var mClean = String(row2[c] || '').replace(/\\r?\\n/g, '').trim();
      var mIdx = meetings.indexOf(mClean);
      if (mIdx !== -1) {
        cols.push([curDate, curMonth, mIdx]);
        colIndices.push(c);
      }
      offsetInBlock++;
    }

    var members = [];
    for (var r = 2; r < lastRow; r++) {
      var grp = String(values[r][0] || '').trim();
      var name = String(values[r][1] || '').trim();
      if (!name) continue;
      var bits = '';
      for (var i = 0; i < colIndices.length; i++) {
        var v = values[r][colIndices[i]];
        bits += (v === true || String(v).toUpperCase() === 'TRUE') ? '1' : '0';
      }
      members.push([grp || '미지정', name, bits]);
    }

    quarters.push({
      name: sheet.getName(),
      cols: cols,
      members: members
    });
  });

  return {
    spreadsheetTitle: ssName,
    syncedAt: new Date().toISOString(),
    meetings: meetings,
    quarters: quarters
  };
}`;

function loadLocalStorage(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function saveLocalStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function removeLocalStorage(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

const visualGuideControllers = new Map();

function createVisualGuideController(rootEl) {
  if (!rootEl) return null;
  const stage = rootEl.querySelector(".vg-stage");
  const scenes = Array.from(rootEl.querySelectorAll(".vg-scene"));
  const stepBtns = Array.from(rootEl.querySelectorAll("[data-vg-goto]"));
  const toggleBtn = rootEl.querySelector("[data-vg-toggle]");
  const progressFill = rootEl.querySelector(".vg-progress-fill");
  const intervalMs = Number(rootEl.dataset.vgInterval) || 3600;

  let currentIndex = 0;
  let paused = false;
  let timer = null;

  function syncCursorTargets() {
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    for (const sc of scenes) {
      const step1Sel = sc.dataset.vgTargetStep1;
      const step2Sel = sc.dataset.vgTargetStep2;
      if (step1Sel && step2Sel) {
        const t1 = sc.querySelector(step1Sel);
        const t2 = sc.querySelector(step2Sel);
        const cursorEl = sc.querySelector(".vg-cursor");
        const r1 = sc.querySelector(".vg-ripple-step1");
        const r2 = sc.querySelector(".vg-ripple-step2");

        if (t1) {
          const rect1 = t1.getBoundingClientRect();
          if (rect1.width > 0 && rect1.height > 0) {
            const x1 = ((rect1.left + rect1.width / 2 - stageRect.left) / stageRect.width) * 100;
            const y1 = ((rect1.top + rect1.height / 2 - stageRect.top) / stageRect.height) * 100;
            cursorEl?.style.setProperty("--step1-x", `${x1.toFixed(2)}%`);
            cursorEl?.style.setProperty("--step1-y", `${y1.toFixed(2)}%`);
            r1?.style.setProperty("--step1-x", `${x1.toFixed(2)}%`);
            r1?.style.setProperty("--step1-y", `${y1.toFixed(2)}%`);
          }
        }
        if (t2) {
          const rect2 = t2.getBoundingClientRect();
          if (rect2.width > 0 && rect2.height > 0) {
            const x2 = ((rect2.left + rect2.width / 2 - stageRect.left) / stageRect.width) * 100;
            const y2 = ((rect2.top + rect2.height / 2 - stageRect.top) / stageRect.height) * 100;
            cursorEl?.style.setProperty("--step2-x", `${x2.toFixed(2)}%`);
            cursorEl?.style.setProperty("--step2-y", `${y2.toFixed(2)}%`);
            r2?.style.setProperty("--step2-x", `${x2.toFixed(2)}%`);
            r2?.style.setProperty("--step2-y", `${y2.toFixed(2)}%`);
          }
        }
        continue;
      }

      const selector = sc.dataset.vgTarget;
      if (!selector) continue;
      const targetEl = sc.querySelector(selector);
      if (!targetEl) continue;
      const targetRect = targetEl.getBoundingClientRect();
      if (targetRect.width <= 0 || targetRect.height <= 0) continue;

      const toX =
        ((targetRect.left + targetRect.width / 2 - stageRect.left) / stageRect.width) * 100;
      const toY =
        ((targetRect.top + targetRect.height / 2 - stageRect.top) / stageRect.height) * 100;

      const cursorEl = sc.querySelector(".vg-cursor");
      const rippleEl = sc.querySelector(".vg-ripple");
      if (cursorEl) {
        cursorEl.style.setProperty("--to-x", `${toX.toFixed(2)}%`);
        cursorEl.style.setProperty("--to-y", `${toY.toFixed(2)}%`);
      }
      if (rippleEl) {
        rippleEl.style.setProperty("--to-x", `${toX.toFixed(2)}%`);
        rippleEl.style.setProperty("--to-y", `${toY.toFixed(2)}%`);
      }
    }
  }

  function renderScene(index, resetAnim = true) {
    if (scenes.length === 0) return;
    currentIndex = ((index % scenes.length) + scenes.length) % scenes.length;
    scenes.forEach((sc, idx) => {
      const active = idx === currentIndex;
      sc.classList.remove("is-active");
      if (active) {
        if (resetAnim) {
          void sc.offsetWidth;
        }
        sc.classList.add("is-active");
      }
    });
    stepBtns.forEach((btn) => {
      const targetIdx = parseInt(btn.dataset.vgGoto || "0", 10);
      btn.classList.toggle("is-active", targetIdx === currentIndex);
    });
    if (progressFill) {
      const pct = ((currentIndex + 1) / scenes.length) * 100;
      progressFill.style.width = `${pct}%`;
    }
    requestAnimationFrame(syncCursorTargets);
  }

  function stopTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function startTimer() {
    stopTimer();
    if (paused || scenes.length <= 1) return;
    timer = setInterval(() => {
      renderScene(currentIndex + 1, true);
    }, intervalMs);
  }

  function setPaused(nextPaused) {
    paused = Boolean(nextPaused);
    rootEl.classList.toggle("is-paused", paused);
    if (toggleBtn) {
      toggleBtn.textContent = paused ? "▶ 재생" : "⏸ 일시정지";
    }
    if (paused) stopTimer();
    else startTimer();
  }

  stepBtns.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = parseInt(btn.dataset.vgGoto || "0", 10);
      renderScene(idx, true);
      if (!paused) startTimer();
    });
  });

  toggleBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setPaused(!paused);
  });

  window.addEventListener("resize", syncCursorTargets);
  renderScene(0, false);
  return {
    activate(resetToStart = true) {
      if (resetToStart) {
        paused = false;
        rootEl.classList.remove("is-paused");
        if (toggleBtn) toggleBtn.textContent = "⏸ 일시정지";
        syncCursorTargets();
        renderScene(0, true);
        startTimer();
      } else {
        syncCursorTargets();
        renderScene(currentIndex, true);
        if (!paused) startTimer();
      }
    },
    deactivate() {
      stopTimer();
      paused = false;
      rootEl.classList.remove("is-paused");
      if (toggleBtn) toggleBtn.textContent = "⏸ 일시정지";
      renderScene(0, false);
    },
  };
}

function getSelectedAppsScriptTypes() {
  const types = [];
  if (document.getElementById("chkAppsScriptAttendance")?.checked) {
    types.push("attendance");
  }
  if (document.getElementById("chkAppsScriptDemographics")?.checked) {
    types.push("demographics");
  }
  return types;
}

function syncAppsScriptUrlInputs() {
  const selected = getSelectedAppsScriptTypes();
  const bothSelected = selected.length === 2;

  const sepWrap = document.getElementById("appsScriptSeparateUrlWrap");
  const sepChk = document.getElementById("chkAppsScriptSeparateUrls");
  const useSeparate = bothSelected && Boolean(sepChk?.checked);
  if (sepWrap) {
    sepWrap.classList.toggle("hidden", !bothSelected);
  }

  const primaryLabel = document.getElementById("appsScriptUrlLabel");
  const primaryInput = document.getElementById("appsScriptUrlInput");
  const demoWrap = document.getElementById("appsScriptDemoUrlWrap");
  const demoInput = document.getElementById("appsScriptDemoUrlInput");

  const attUrl = loadLocalStorage(STORAGE_KEYS.appsScriptAttendanceUrl);
  const demoUrl = loadLocalStorage(STORAGE_KEYS.appsScriptDemographicsUrl);

  if (primaryLabel) {
    if (bothSelected) {
      primaryLabel.textContent = useSeparate
        ? "2. Apps Script 웹 앱 URL (출석부)"
        : "2. Apps Script 웹 앱 URL (출석부 · 인적 사항 공통)";
    } else if (selected[0] === "demographics") {
      primaryLabel.textContent = "2. Apps Script 웹 앱 URL (인적 사항)";
    } else {
      primaryLabel.textContent = "2. Apps Script 웹 앱 URL (출석부)";
    }
  }

  if (primaryInput) {
    if (bothSelected || selected[0] !== "demographics") {
      primaryInput.value = attUrl || demoUrl;
    } else {
      primaryInput.value = demoUrl || attUrl;
    }
  }

  if (demoWrap) {
    demoWrap.classList.toggle("hidden", !useSeparate);
  }
  if (demoInput && useSeparate) {
    demoInput.value = demoUrl || attUrl;
  }
}

function renderAppsScriptSettingsState() {
  const attUrl = loadLocalStorage(STORAGE_KEYS.appsScriptAttendanceUrl);
  const demoUrl = loadLocalStorage(STORAGE_KEYS.appsScriptDemographicsUrl);
  const hasAnyUrl = Boolean(attUrl || demoUrl);
  const lastSyncRaw = loadLocalStorage(STORAGE_KEYS.appsScriptLastSync);

  const badge = document.getElementById("appsScriptStatusBadge");
  if (badge) {
    if (hasAnyUrl) {
      badge.textContent = "연결됨";
      badge.className =
        "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0";
    } else {
      badge.textContent = "미연결";
      badge.className =
        "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 shrink-0";
    }
  }

  const clearBtn = document.getElementById("btnClearAppsScriptUrl");
  if (clearBtn) {
    clearBtn.classList.toggle("hidden", !hasAnyUrl);
  }

  const metaEl = document.getElementById("appsScriptSyncMeta");
  if (metaEl) {
    if (lastSyncRaw) {
      metaEl.textContent = lastSyncRaw;
      metaEl.classList.remove("hidden");
    } else {
      metaEl.textContent = "";
      metaEl.classList.add("hidden");
    }
  }
}

function openAppsScriptImportPanel() {
  const panel = document.getElementById("appsScriptImportPanel");
  const errBox = document.getElementById("appsScriptErrorBox");
  if (errBox) {
    errBox.textContent = "";
    errBox.classList.add("hidden");
  }
  syncAppsScriptUrlInputs();
  panel?.classList.remove("hidden");
}

let demographicsTooltipPinned = false;
let demographicsTooltipHideTimer = null;
let deployGuideLightboxOpen = false;

function positionDemographicsTooltip() {
  const helpBtn = document.getElementById("btnDemographicsFormatHelp");
  const tooltip = document.getElementById("demographicsFormatTooltip");
  if (!helpBtn || !tooltip) return;
  const rect = helpBtn.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();
  const tipHeight = tipRect.height || 540;
  const tipWidth = tipRect.width || Math.min(712, window.innerWidth - 32);
  const top = Math.max(16, Math.min(rect.bottom + 8, window.innerHeight - tipHeight - 16));
  const rightOffset = Math.max(16, Math.min(24, window.innerWidth - tipWidth - 16));
  tooltip.style.top = `${Math.round(top)}px`;
  tooltip.style.right = `${Math.round(rightOffset)}px`;
}

function showDemographicsTooltip(pin = false) {
  const tooltip = document.getElementById("demographicsFormatTooltip");
  const helpWrap = document.getElementById("demographicsHelpWrap");
  if (!tooltip) return;
  const wasVisible = tooltip.classList.contains("is-visible");
  if (demographicsTooltipHideTimer) {
    clearTimeout(demographicsTooltipHideTimer);
    demographicsTooltipHideTimer = null;
  }
  if (pin) {
    demographicsTooltipPinned = true;
    helpWrap?.classList.add("is-open");
  }
  positionDemographicsTooltip();
  tooltip.classList.add("is-visible");
  if (!wasVisible) {
    visualGuideControllers.get("demoGuidePlayer")?.activate(true);
  }
}

function hideDemographicsTooltip(force = false) {
  const tooltip = document.getElementById("demographicsFormatTooltip");
  const helpWrap = document.getElementById("demographicsHelpWrap");
  if (!tooltip) return;
  if (demographicsTooltipHideTimer) {
    clearTimeout(demographicsTooltipHideTimer);
    demographicsTooltipHideTimer = null;
  }
  if (!force && demographicsTooltipPinned) return;
  demographicsTooltipPinned = false;
  helpWrap?.classList.remove("is-open");
  tooltip.classList.remove("is-visible");
  visualGuideControllers.get("demoGuidePlayer")?.deactivate();
}

function scheduleHideDemographicsTooltip() {
  if (demographicsTooltipPinned) return;
  if (demographicsTooltipHideTimer) clearTimeout(demographicsTooltipHideTimer);
  demographicsTooltipHideTimer = setTimeout(() => {
    hideDemographicsTooltip(false);
  }, 180);
}

function toggleAppsScriptSection(forceOpen = null) {
  const btn = document.getElementById("btnToggleAppsScriptSection");
  const body = document.getElementById("appsScriptSectionBody");
  if (!btn || !body) return;

  const isCurrentlyOpen = !body.classList.contains("hidden");
  const nextOpen = forceOpen !== null ? Boolean(forceOpen) : !isCurrentlyOpen;

  body.classList.toggle("hidden", !nextOpen);
  btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");

  if (!nextOpen) {
    hideDemographicsTooltip(true);
    visualGuideControllers.get("demoGuidePlayer")?.deactivate();
    if (!deployGuideLightboxOpen) {
      visualGuideControllers.get("appsScriptDeployPlayer")?.deactivate();
    }
  }
}

function openDeployGuideLightbox() {
  const lightbox = document.getElementById("deployGuideLightbox");
  const body = document.getElementById("deployGuideLightboxBody");
  const player = document.getElementById("appsScriptDeployPlayer");
  if (!lightbox || !body || !player) return;

  player.classList.add("is-lightbox");
  body.appendChild(player);
  lightbox.classList.remove("hidden");
  lightbox.classList.add("flex");
  deployGuideLightboxOpen = true;
  visualGuideControllers.get("appsScriptDeployPlayer")?.activate(true);
  document.getElementById("btnCloseDeployGuideLightbox")?.focus();
}

function closeDeployGuideLightbox() {
  const lightbox = document.getElementById("deployGuideLightbox");
  const slot = document.getElementById("appsScriptDeploySlot");
  const player = document.getElementById("appsScriptDeployPlayer");
  const guideDetails = document.getElementById("appsScriptGuideDetails");
  if (!lightbox || !deployGuideLightboxOpen) return;

  deployGuideLightboxOpen = false;
  lightbox.classList.add("hidden");
  lightbox.classList.remove("flex");
  if (player) {
    player.classList.remove("is-lightbox");
    if (slot && !slot.contains(player)) {
      slot.appendChild(player);
    }
  }
  if (!guideDetails?.open) {
    visualGuideControllers.get("appsScriptDeployPlayer")?.deactivate();
  }
}

function closeAppsScriptImportPanel() {
  document.getElementById("appsScriptImportPanel")?.classList.add("hidden");
  hideDemographicsTooltip(true);
}

async function runAppsScriptImport() {
  const selectedTypes = getSelectedAppsScriptTypes();
  const primaryInput = document.getElementById("appsScriptUrlInput");
  const demoInput = document.getElementById("appsScriptDemoUrlInput");
  const sepChk = document.getElementById("chkAppsScriptSeparateUrls");
  const errBox = document.getElementById("appsScriptErrorBox");
  const runBtn = document.getElementById("btnRunAppsScriptSync");

  const primaryUrl = (primaryInput?.value || "").trim();
  const useSeparate = selectedTypes.length === 2 && Boolean(sepChk?.checked);
  const separateDemoUrl = (demoInput?.value || "").trim();

  if (errBox) {
    errBox.textContent = "";
    errBox.classList.add("hidden");
  }

  if (selectedTypes.length === 0) {
    if (errBox) {
      errBox.textContent = "출석부 또는 인적 사항 중 최소 1개 이상 체크해 주세요.";
      errBox.classList.remove("hidden");
    }
    return;
  }

  if (!primaryUrl || (useSeparate && !separateDemoUrl)) {
    if (errBox) {
      errBox.textContent = "Apps Script 웹 앱 URL을 입력해 주세요.";
      errBox.classList.remove("hidden");
    }
    return;
  }

  if (runBtn) {
    runBtn.disabled = true;
    runBtn.textContent = "불러오는 중...";
  }

  try {
    const syncSummaries = [];
    let lastTitle = "";

    for (const importType of selectedTypes) {
      const targetUrl =
        importType === "demographics" && useSeparate ? separateDemoUrl : primaryUrl;
      const res = await apiFetch("/api/integrations/apps-script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl, importType }),
      });

      const storageKey =
        importType === "demographics"
          ? STORAGE_KEYS.appsScriptDemographicsUrl
          : STORAGE_KEYS.appsScriptAttendanceUrl;
      saveLocalStorage(storageKey, targetUrl);
      if (res.spreadsheetTitle) lastTitle = res.spreadsheetTitle;
      const label = importType === "demographics" ? "인적 사항" : "출석부";
      syncSummaries.push(`${label} ${res.count}명`);
    }

    const timeLabel = new Date().toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const titlePrefix = lastTitle ? `${lastTitle} · ` : "";
    saveLocalStorage(
      STORAGE_KEYS.appsScriptLastSync,
      `최근 연동: ${titlePrefix}${syncSummaries.join(" + ")} (${timeLabel})`
    );

    const [membersRes, groupingsRes, latestRes] = await Promise.all([
      apiFetch("/api/members?includeInactive=true"),
      apiFetch("/api/groupings"),
      apiFetch("/api/groupings/latest"),
    ]);
    state.members = membersRes.members || [];
    state.groupings = groupingsRes.groupings || [];
    state.currentGrouping = latestRes.grouping || null;
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    renderAppsScriptSettingsState();
    closeAppsScriptImportPanel();

    showToast(`스프레드시트에서 ${syncSummaries.join(", ")}을(를) 불러와 D1에 반영했습니다.`);
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message || "스프레드시트 연동 중 오류가 발생했습니다.";
      errBox.classList.remove("hidden");
    }
  } finally {
    if (runBtn) {
      runBtn.disabled = false;
      runBtn.textContent = "선택한 데이터 연동";
    }
  }
}

function clearAppsScriptSettings() {
  removeLocalStorage(STORAGE_KEYS.appsScriptAttendanceUrl);
  removeLocalStorage(STORAGE_KEYS.appsScriptDemographicsUrl);
  removeLocalStorage(STORAGE_KEYS.appsScriptLastSync);
  const urlInput = document.getElementById("appsScriptUrlInput");
  const demoInput = document.getElementById("appsScriptDemoUrlInput");
  if (urlInput) urlInput.value = "";
  if (demoInput) demoInput.value = "";
  renderAppsScriptSettingsState();
  showToast("저장된 Apps Script 연동 URL을 삭제했습니다.");
}

async function copyTextSafe(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for Safari / file:// non-secure contexts
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Delay revokeObjectURL so macOS/iOS Safari finishes initiating the download
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function copyAppsScriptCode() {
  const ok = await copyTextSafe(APPS_SCRIPT_CODE_TEMPLATE);
  if (ok) {
    showToast("Code.gs 코드를 클립보드에 복사했습니다.");
  } else {
    showToast("클립보드 복사에 실패했습니다. 코드 상자에서 직접 복사해 주세요.");
  }
}

function initAppsScriptSettingsUI() {
  const preview = document.getElementById("appsScriptCodePreview");
  if (preview) {
    preview.textContent = APPS_SCRIPT_CODE_TEMPLATE;
  }
  const demoPlayer = createVisualGuideController(document.getElementById("demoGuidePlayer"));
  if (demoPlayer) visualGuideControllers.set("demoGuidePlayer", demoPlayer);
  const deployPlayer = createVisualGuideController(document.getElementById("appsScriptDeployPlayer"));
  if (deployPlayer) visualGuideControllers.set("appsScriptDeployPlayer", deployPlayer);
  renderAppsScriptSettingsState();
}

// ============================================================================
// Board Layout Settings (Settings Drawer: Compact 2-Col Chip & Custom Drag Controls)
// ============================================================================

const DEFAULT_BOARD_LAYOUT = {
  compactChip: false,
  customLayout: false,
  sideMargin: 64,
  cardWidth: 180,
  singleRow: false,
};

function sanitizeBoardLayout(raw) {
  const next = { ...DEFAULT_BOARD_LAYOUT };
  if (raw && typeof raw === "object") {
    if (raw.compactChip !== undefined) next.compactChip = Boolean(raw.compactChip);
    if (raw.customLayout !== undefined) next.customLayout = Boolean(raw.customLayout);
    if (raw.singleRow !== undefined) next.singleRow = Boolean(raw.singleRow);
    if (raw.sideMargin !== undefined) {
      const n = Number(raw.sideMargin);
      if (Number.isFinite(n)) next.sideMargin = Math.min(240, Math.max(16, Math.round(n)));
    }
    if (raw.cardWidth !== undefined) {
      const n = Number(raw.cardWidth);
      if (Number.isFinite(n)) next.cardWidth = Math.min(360, Math.max(130, Math.round(n)));
    }
  }
  return next;
}

function loadBoardLayoutSettings() {
  const raw = loadLocalStorage(STORAGE_KEYS.boardLayout);
  if (!raw) return { ...DEFAULT_BOARD_LAYOUT };
  try {
    return sanitizeBoardLayout(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_BOARD_LAYOUT };
  }
}

function saveBoardLayoutSettings(cfg) {
  saveLocalStorage(STORAGE_KEYS.boardLayout, JSON.stringify(cfg));
}

function syncBoardLayoutClasses() {
  const mainEl = document.getElementById("studioMainContainer");
  const board = document.getElementById("groupingBoard");
  const cfg = state.boardLayout || DEFAULT_BOARD_LAYOUT;
  const rootStyle = document.documentElement.style;

  const useWide = Boolean(cfg.compactChip || cfg.customLayout);
  const effectiveMargin = cfg.customLayout ? cfg.sideMargin : 64;
  rootStyle.setProperty("--board-side-margin", `${effectiveMargin}px`);
  rootStyle.setProperty("--board-card-width", `${cfg.cardWidth}px`);

  if (mainEl) {
    mainEl.classList.toggle("is-board-wide-layout", useWide);
  }
  if (board) {
    const hasGroups = board.dataset.hasGroups === "true";
    board.classList.toggle("is-compact-chip", hasGroups && cfg.compactChip);
    board.classList.toggle("is-custom-width", hasGroups && cfg.customLayout);
    board.classList.toggle("is-single-row-groups", hasGroups && cfg.customLayout && cfg.singleRow);
    board.style.setProperty("--board-group-count", String(Math.max(1, state.board.numGroups || 4)));
  }
}

function applyBoardLayoutSettings(nextCfg, { persist = true, rerenderBoard = true } = {}) {
  const sanitized = sanitizeBoardLayout(nextCfg);
  const prevCompact = Boolean(state.boardLayout?.compactChip);
  state.boardLayout = sanitized;

  const chkChip = document.getElementById("chkBoardCompactChip");
  const chkCustom = document.getElementById("chkBoardCustomLayout");
  const customWrap = document.getElementById("boardCustomLayoutControls");
  const marginSlider = document.getElementById("boardSideMarginSlider");
  const marginVal = document.getElementById("boardSideMarginVal");
  const widthSlider = document.getElementById("boardCardWidthSlider");
  const widthVal = document.getElementById("boardCardWidthVal");
  const chkSingleRow = document.getElementById("chkBoardSingleRow");
  const badge = document.getElementById("boardLayoutStatusBadge");

  if (chkChip) chkChip.checked = sanitized.compactChip;
  if (chkCustom) chkCustom.checked = sanitized.customLayout;
  if (customWrap) customWrap.classList.toggle("hidden", !sanitized.customLayout);
  if (marginSlider) marginSlider.value = String(sanitized.sideMargin);
  if (marginVal) marginVal.textContent = `${sanitized.sideMargin}px`;
  if (widthSlider) widthSlider.value = String(sanitized.cardWidth);
  if (widthVal) widthVal.textContent = `${sanitized.cardWidth}px`;
  if (chkSingleRow) chkSingleRow.checked = sanitized.singleRow;

  if (badge) {
    if (sanitized.compactChip && sanitized.customLayout) {
      badge.textContent = "2열 · 직접 조절";
      badge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#ECF4FA] text-[#254E73]";
    } else if (sanitized.compactChip) {
      badge.textContent = "2열 칩형";
      badge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#ECF4FA] text-[#254E73]";
    } else if (sanitized.customLayout) {
      badge.textContent = "직접 조절";
      badge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#ECF4FA] text-[#254E73]";
    } else {
      badge.textContent = "기본형";
      badge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500";
    }
  }

  if (persist) {
    saveBoardLayoutSettings(sanitized);
  }

  if (rerenderBoard && prevCompact !== sanitized.compactChip) {
    renderGroupingStudio();
  } else {
    syncBoardLayoutClasses();
  }
}

function toggleBoardLayoutSection(forceOpen = null) {
  const btn = document.getElementById("btnToggleBoardLayoutSection");
  const body = document.getElementById("boardLayoutSectionBody");
  if (!btn || !body) return;
  const isCurrentlyOpen = !body.classList.contains("hidden");
  const nextOpen = forceOpen === null ? !isCurrentlyOpen : Boolean(forceOpen);
  body.classList.toggle("hidden", !nextOpen);
  btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
}

function resetBoardLayoutSettings() {
  applyBoardLayoutSettings(DEFAULT_BOARD_LAYOUT, { persist: true, rerenderBoard: true });
  showToast("보드 화면 구성을 기본값으로 초기화했습니다.");
}

function initBoardLayoutSettingsUI() {
  const saved = loadBoardLayoutSettings();
  applyBoardLayoutSettings(saved, { persist: false, rerenderBoard: false });
}

// ============================================================================
// Font Size Settings (Settings Drawer)
// ============================================================================

const DEFAULT_FONT_SCALES = {
  global: 100,
  title: 100,
  groupName: 100,
  memberName: 100,
  metrics: 100,
  boardMeta: 100,
};

const FONT_SCALE_FIELDS = {
  global: { inputId: "fontScaleGlobal", valId: "fontScaleGlobalVal", cssVar: "--fs-global", min: 80, max: 140 },
  title: { inputId: "fontScaleTitle", valId: "fontScaleTitleVal", cssVar: "--fs-title", min: 80, max: 150 },
  groupName: { inputId: "fontScaleGroupName", valId: "fontScaleGroupNameVal", cssVar: "--fs-group-name", min: 80, max: 150 },
  memberName: { inputId: "fontScaleMemberName", valId: "fontScaleMemberNameVal", cssVar: "--fs-member-name", min: 80, max: 150 },
  metrics: { inputId: "fontScaleMetrics", valId: "fontScaleMetricsVal", cssVar: "--fs-metrics", min: 80, max: 150 },
  boardMeta: { inputId: "fontScaleBoardMeta", valId: "fontScaleBoardMetaVal", cssVar: "--fs-board-meta", min: 80, max: 150 },
};

function clampFontScale(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 100;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function sanitizeFontScales(raw) {
  const next = { ...DEFAULT_FONT_SCALES };
  if (raw && typeof raw === "object") {
    for (const [key, cfg] of Object.entries(FONT_SCALE_FIELDS)) {
      if (raw[key] !== undefined) {
        next[key] = clampFontScale(raw[key], cfg.min, cfg.max);
      }
    }
  }
  return next;
}

function loadFontScales() {
  const raw = loadLocalStorage(STORAGE_KEYS.fontScales);
  if (!raw) return { ...DEFAULT_FONT_SCALES };
  try {
    return sanitizeFontScales(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_FONT_SCALES };
  }
}

function saveFontScales(scales) {
  saveLocalStorage(STORAGE_KEYS.fontScales, JSON.stringify(scales));
}

function computeBoardLayoutScale(scales) {
  const maxSub = Math.max(
    scales.groupName,
    scales.memberName,
    scales.metrics,
    scales.boardMeta
  );
  return Math.max(1, (scales.global / 100) * (maxSub / 100));
}

function syncBoardFontScaleClass() {
  const board = document.getElementById("groupingBoard");
  if (!board) return;
  const hasGroups = board.dataset.hasGroups === "true";
  const layoutScale = computeBoardLayoutScale(state.fontScales);
  board.classList.toggle("is-font-scaled", hasGroups && layoutScale > 1.05);
}

function applyFontScales(nextScales, { persist = true } = {}) {
  const sanitized = sanitizeFontScales(nextScales);
  state.fontScales = sanitized;

  const rootStyle = document.documentElement.style;
  for (const [key, cfg] of Object.entries(FONT_SCALE_FIELDS)) {
    const pct = sanitized[key];
    rootStyle.setProperty(cfg.cssVar, String(pct / 100));

    const inp = document.getElementById(cfg.inputId);
    if (inp) inp.value = String(pct);

    const valEl = document.getElementById(cfg.valId);
    if (valEl) valEl.textContent = `${pct}%`;
  }

  const layoutScale = computeBoardLayoutScale(sanitized);
  rootStyle.setProperty("--board-layout-scale", layoutScale.toFixed(3));

  document.querySelectorAll(".font-preset-btn").forEach((btn) => {
    const presetVal = parseInt(btn.dataset.fontPreset, 10);
    btn.classList.toggle("is-active", presetVal === sanitized.global);
  });

  const badge = document.getElementById("fontSizeStatusBadge");
  if (badge) {
    const hasSubCustom = ["title", "groupName", "memberName", "metrics", "boardMeta"].some(
      (k) => sanitized[k] !== 100
    );
    const isAllDefault = sanitized.global === 100 && !hasSubCustom;
    if (isAllDefault) {
      badge.textContent = "기본 100%";
      badge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500";
    } else {
      badge.textContent = hasSubCustom ? `${sanitized.global}% · 세부` : `${sanitized.global}%`;
      badge.className = "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#ECF4FA] text-[#254E73]";
    }
  }

  syncBoardFontScaleClass();
  if (persist) {
    saveFontScales(sanitized);
  }
}

function resetFontScales() {
  applyFontScales({ ...DEFAULT_FONT_SCALES }, { persist: true });
  showToast("글자 크기를 기본값(100%)으로 초기화했습니다.");
}

function toggleFontSizeSection(forceOpen = null) {
  const btn = document.getElementById("btnToggleFontSizeSection");
  const body = document.getElementById("fontSizeSectionBody");
  if (!btn || !body) return;

  const isCurrentlyOpen = !body.classList.contains("hidden");
  const nextOpen = forceOpen !== null ? Boolean(forceOpen) : !isCurrentlyOpen;

  body.classList.toggle("hidden", !nextOpen);
  btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
}

function initFontSizeSettingsUI() {
  applyFontScales(loadFontScales(), { persist: false });
}

// ============================================================================
// Leader Settings (Settings Drawer: Features #5 & #6)
// ============================================================================

function toggleLeadersSection(forceOpen = null) {
  const btn = document.getElementById("btnToggleLeadersSection");
  const body = document.getElementById("leadersSectionBody");
  if (!btn || !body) return;

  const isCurrentlyOpen = !body.classList.contains("hidden");
  const nextOpen = forceOpen !== null ? Boolean(forceOpen) : !isCurrentlyOpen;

  body.classList.toggle("hidden", !nextOpen);
  btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
}

function renderLeaderSettingsUI() {
  const chkHighlight = document.getElementById("chkHighlightCanLead");
  if (chkHighlight) {
    chkHighlight.checked = state.highlightCanLead;
  }

  const canLeadCount = state.members.filter((m) => Boolean(m.can_lead)).length;
  const countHint = document.getElementById("canLeadCountHint");
  if (countHint) {
    countHint.textContent = `조장 가능 체크 인원 ${canLeadCount}명`;
  }

  const badge = document.getElementById("leadersStatusBadge");
  const leaderCount = state.board.leaders.size;
  if (badge) {
    if (leaderCount > 0 && state.highlightCanLead) {
      badge.textContent = `조장 ${leaderCount}명 · 강조`;
      badge.className =
        "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E]";
    } else if (leaderCount > 0) {
      badge.textContent = `조장 ${leaderCount}명`;
      badge.className =
        "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E]";
    } else if (state.highlightCanLead) {
      badge.textContent = "강조 ON";
      badge.className =
        "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-teal-50 text-teal-700";
    } else {
      badge.textContent = "미설정";
      badge.className =
        "text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500";
    }
  }

  const memberMap = getMemberMap();
  const hasAssignedGroups =
    Boolean(state.currentGrouping) || state.board.groups.some((g) => g.length > 0);

  const quickSel = document.getElementById("leaderQuickMemberSelect");
  const assignBtn = document.getElementById("btnAssignQuickLeader");
  if (quickSel) {
    if (!hasAssignedGroups) {
      quickSel.innerHTML = '<option value="">먼저 조 편성을 실행해 주세요</option>';
      quickSel.disabled = true;
      if (assignBtn) assignBtn.disabled = true;
    } else {
      const optGroupsHtml = state.board.groups
        .map((memberIds, gIdx) => {
          const gName = state.board.groupNames[gIdx] || `${gIdx + 1}조`;
          const locked = isGroupLocked(gIdx);
          if (memberIds.length === 0) return "";
          const optionsHtml = memberIds
            .map((id) => {
              const m = memberMap.get(id);
              if (!m) return "";
              const leaderMark = isGroupLeader(gIdx, id) ? "[조장] " : "";
              const canLeadMark = !leaderMark && m.can_lead ? "[가능] " : "";
              const lockNote = locked ? " (잠금)" : "";
              return `<option value="${escapeHtml(id)}" ${locked ? "disabled" : ""}>${leaderMark}${canLeadMark}${escapeHtml(m.name)}${lockNote}</option>`;
            })
            .join("");
          return `<optgroup label="${escapeHtml(gName)}${locked ? " [잠금]" : ""}">${optionsHtml}</optgroup>`;
        })
        .filter(Boolean)
        .join("");

      if (!optGroupsHtml) {
        quickSel.innerHTML = '<option value="">배정된 인원이 없습니다</option>';
        quickSel.disabled = true;
        if (assignBtn) assignBtn.disabled = true;
      } else {
        quickSel.innerHTML = `<option value="">인물을 선택하세요</option>${optGroupsHtml}`;
        quickSel.disabled = false;
        if (assignBtn) assignBtn.disabled = false;
      }
    }
  }

  const perGroupList = document.getElementById("leaderPerGroupList");
  if (perGroupList) {
    if (!hasAssignedGroups) {
      perGroupList.innerHTML =
        '<div class="text-[11px] text-slate-400 py-2 text-center border border-dashed border-slate-200 rounded-lg">조 편성 후 조별 조장을 지정할 수 있습니다.</div>';
    } else {
      perGroupList.innerHTML = state.board.groups
        .map((memberIds, gIdx) => {
          const gName = state.board.groupNames[gIdx] || `${gIdx + 1}조`;
          const locked = isGroupLocked(gIdx);
          const currentLeaderId = state.board.leaders.get(gIdx) || "";
          const optionsHtml = memberIds
            .map((id) => {
              const m = memberMap.get(id);
              if (!m) return "";
              const eligibleTag = m.can_lead ? "[가능] " : "";
              return `<option value="${escapeHtml(id)}" ${id === currentLeaderId ? "selected" : ""}>${eligibleTag}${escapeHtml(m.name)}</option>`;
            })
            .join("");

          return `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border ${
              currentLeaderId
                ? "border-amber-300 bg-amber-50/60"
                : "border-slate-200 bg-slate-50/70"
            }">
              <span class="text-xs font-bold text-[#254E73] truncate max-w-[96px]" title="${escapeHtml(gName)}">${
                locked ? "🔒 " : ""
              }${escapeHtml(gName)}</span>
              <select class="leader-group-select flex-1 min-w-0 px-2 py-1 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#2F618C] disabled:opacity-60 disabled:cursor-not-allowed" data-group-index="${gIdx}" ${
                locked ? "disabled" : ""
              } title="${locked ? "잠긴 조의 조장은 변경할 수 없습니다" : "조장 선택"}">
                <option value="">조장 미지정</option>
                ${optionsHtml}
              </select>
            </div>
          `;
        })
        .join("");

      perGroupList.querySelectorAll(".leader-group-select").forEach((sel) => {
        sel.addEventListener("change", () => {
          const idx = parseInt(sel.dataset.groupIndex, 10);
          setGroupLeader(idx, sel.value);
        });
      });
    }
  }

  const clearBtn = document.getElementById("btnClearAllLeaders");
  if (clearBtn) {
    const hasUnlockedLeader = Array.from(state.board.leaders.keys()).some(
      (idx) => !isGroupLocked(idx)
    );
    clearBtn.disabled = !hasUnlockedLeader;
  }
}

function assignQuickSelectedLeader() {
  const quickSel = document.getElementById("leaderQuickMemberSelect");
  const memberId = quickSel?.value || "";
  if (!memberId) {
    showToast("조장으로 지정할 인물을 선택해 주세요.");
    return;
  }
  const gIdx = findMemberGroupIdx(memberId);
  if (gIdx < 0) {
    showToast("편성된 조에 속한 인원만 조장으로 지정할 수 있습니다.");
    return;
  }
  setGroupLeader(gIdx, memberId);
}

function initLeaderSettingsUI() {
  const saved = loadLocalStorage(STORAGE_KEYS.highlightCanLead);
  state.highlightCanLead = saved === "true";
  renderLeaderSettingsUI();
}

function normalizeCanLeadClient(val) {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  if (val === null || val === undefined) return false;
  const s = String(val).trim().toLowerCase();
  return ["1", "true", "y", "yes", "o", "○", "◎", "가능", "조장", "조장가능", "v", "✓", "☑"].includes(s);
}

function renderDemoModalTable() {
  let filledCnt = 0;
  let canLeadCnt = 0;
  for (const draft of state.demoDraftMap.values()) {
    if (draft.gender || parseAgeInputClient(draft.ageInput) !== null) filledCnt++;
    if (draft.canLead) canLeadCnt++;
  }
  const summaryEl = document.getElementById("demoModalSummary");
  if (summaryEl) {
    summaryEl.textContent = `성별·나이 입력 완료: ${filledCnt} / ${state.members.length}명 · 조장 가능: ${canLeadCnt}명`;
  }

  const tbody = document.getElementById("demoModalTbody");
  if (!tbody) return;

  tbody.innerHTML = state.members
    .map((m) => {
      const draft = state.demoDraftMap.get(m.id) || { gender: null, ageInput: "", canLead: false };
      const g = draft.gender;
      const parsedAge = parseAgeInputClient(draft.ageInput);
      return `
        <tr class="hover:bg-slate-50">
          <td class="text-xs font-semibold text-[#254E73]">${escapeHtml(m.prev_group || "-")}</td>
          <td class="text-xs font-bold text-[#171B1F]">${escapeHtml(m.name)}</td>
          <td>
            <div class="inline-flex rounded-lg border border-slate-300 overflow-hidden text-xs">
              <button type="button" class="demo-gender-btn px-2.5 py-1 font-semibold transition ${g === "M" ? "bg-blue-600 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}" data-member-id="${escapeHtml(m.id)}" data-val="M">남</button>
              <button type="button" class="demo-gender-btn px-2.5 py-1 font-semibold border-x border-slate-300 transition ${g === "F" ? "bg-rose-500 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}" data-member-id="${escapeHtml(m.id)}" data-val="F">여</button>
              <button type="button" class="demo-gender-btn px-2 py-1 font-medium transition ${!g ? "bg-slate-200 text-slate-800" : "bg-white text-slate-400 hover:bg-slate-50"}" data-member-id="${escapeHtml(m.id)}" data-val="">미</button>
            </div>
          </td>
          <td>
            <input type="text" class="demo-age-input w-28 px-2 py-1 text-xs text-center border border-slate-300 rounded focus:outline-none focus:border-[#2F618C]" placeholder="예: 26 또는 1999" value="${escapeHtml(draft.ageInput)}" data-member-id="${escapeHtml(m.id)}" />
          </td>
          <td class="text-xs text-slate-600 demo-age-preview" data-member-id="${escapeHtml(m.id)}">
            ${parsedAge !== null ? `<span class="font-semibold text-[#254E73]">${parsedAge}세</span>` : '<span class="text-slate-400">미입력</span>'}
          </td>
          <td>
            <input type="checkbox" class="demo-can-lead-chk accent-teal-600 w-4 h-4 cursor-pointer align-middle" aria-label="${escapeHtml(m.name)} 조장 가능 여부" data-member-id="${escapeHtml(m.id)}" ${draft.canLead ? "checked" : ""} />
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll(".demo-gender-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.memberId;
      const val = btn.dataset.val || null;
      const prev = state.demoDraftMap.get(id) || { gender: null, ageInput: "", canLead: false };
      state.demoDraftMap.set(id, { ...prev, gender: val });
      renderDemoModalTable();
    });
  });

  tbody.querySelectorAll(".demo-age-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      const id = inp.dataset.memberId;
      const prev = state.demoDraftMap.get(id) || { gender: null, ageInput: "", canLead: false };
      state.demoDraftMap.set(id, { ...prev, ageInput: inp.value.trim() });
      const parsed = parseAgeInputClient(inp.value.trim());
      const previewCell = tbody.querySelector(`.demo-age-preview[data-member-id="${CSS.escape(id)}"]`);
      if (previewCell) {
        previewCell.innerHTML =
          parsed !== null
            ? `<span class="font-semibold text-[#254E73]">${parsed}세</span>`
            : '<span class="text-slate-400">미입력</span>';
      }
    });
  });

  tbody.querySelectorAll(".demo-can-lead-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      const id = chk.dataset.memberId;
      const prev = state.demoDraftMap.get(id) || { gender: null, ageInput: "", canLead: false };
      state.demoDraftMap.set(id, { ...prev, canLead: chk.checked });
      renderDemoModalTable();
    });
  });
}

function downloadDemoTemplateXlsx() {
  const rows = state.members.map((m) => ({
    기존조: m.prev_group || "",
    이름: m.name,
    성별: m.gender === "M" ? "남" : m.gender === "F" ? "여" : "",
    나이_또는_출생연도: m.birth_year ? String(m.birth_year) : m.age !== null ? String(m.age) : "",
    조장가능: m.can_lead ? "O" : "",
  }));

  if (typeof XLSX !== "undefined") {
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "성별_나이_양식");
    XLSX.writeFile(wb, "청년부_성별나이_양식.xlsx");
    showToast("성별·나이 입력용 엑셀 양식을 다운로드했습니다.");
    return;
  }

  const csv = [
    "기존조,이름,성별,나이_또는_출생연도,조장가능",
    ...rows.map((r) => `${r.기존조},${r.이름},${r.성별},${r.나이_또는_출생연도},${r.조장가능}`),
  ].join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  triggerBlobDownload(blob, "청년부_성별나이_양식.csv");
  showToast("성별·나이 입력용 CSV 양식을 다운로드했습니다.");
}

async function handleDemoExcelUpload(file) {
  if (!file) return;

  try {
    if (typeof XLSX !== "undefined") {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });
      const byName = new Map(state.members.map((m) => [m.name.trim().replace(/\s+/g, " "), m]));

      let matched = 0;
      for (const row of rows) {
        const keys = Object.keys(row);
        const nameKey = keys.find(
          (k) =>
            k.includes("이름") ||
            k.includes("성명") ||
            k.toLowerCase().includes("name")
        );
        const genderKey = keys.find(
          (k) =>
            k.includes("성별") ||
            k.toLowerCase().includes("gender") ||
            k.toLowerCase().includes("sex")
        );
        const ageKey = keys.find(
          (k) =>
            k.includes("나이") ||
            k.includes("출생") ||
            k.includes("생년") ||
            k.toLowerCase().includes("age") ||
            k.toLowerCase().includes("birth")
        );
        const canLeadKey = keys.find(
          (k) => k.includes("조장") || k.toLowerCase().includes("leader")
        );
        if (!nameKey) continue;
        const normName = String(row[nameKey] || "").trim().replace(/\s+/g, " ");
        const member = byName.get(normName);
        if (!member) continue;

        const prev = state.demoDraftMap.get(member.id) || {
          gender: member.gender,
          ageInput: "",
          canLead: Boolean(member.can_lead),
        };
        if (genderKey && String(row[genderKey]).trim() !== "") {
          prev.gender = normalizeGenderClient(row[genderKey]);
        }
        if (ageKey && String(row[ageKey]).trim() !== "") {
          prev.ageInput = String(row[ageKey]).trim();
        }
        if (canLeadKey && String(row[canLeadKey]).trim() !== "") {
          prev.canLead = normalizeCanLeadClient(row[canLeadKey]);
        }
        state.demoDraftMap.set(member.id, prev);
        matched++;
      }

      renderDemoModalTable();
      showToast(`엑셀에서 ${matched}명의 성별·나이 정보를 불러왔습니다. '저장 및 닫기'를 눌러 D1에 반영하세요.`);
      return;
    }

    // Fallback: direct multipart upload to backend parser
    const fd = new FormData();
    fd.append("file", file);
    const res = await apiFetch("/api/members/demographics-batch", {
      method: "POST",
      body: fd,
    });
    state.members = res.members || state.members;
    openDemoModal();
    renderGroupingStudio();
    showToast(`${res.updated}명의 성별·나이 정보를 D1에 반영했습니다.`);
  } catch (err) {
    showToast(err.message || "엑셀 파일을 읽는 중 오류가 발생했습니다.");
  }
}

async function saveDemoModal() {
  const items = [];
  for (const m of state.members) {
    const draft = state.demoDraftMap.get(m.id);
    if (!draft) continue;
    items.push({
      name: m.name,
      gender: draft.gender,
      age_or_birth_year: draft.ageInput || null,
      can_lead: Boolean(draft.canLead),
    });
  }

  try {
    const res = await apiFetch("/api/members/demographics-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    state.members = res.members || state.members;
    closeDemoModal();
    renderGroupingStudio();
    showToast("인물 정보(성별·나이·조장 가능)를 Cloudflare D1에 저장했습니다.");
  } catch (err) {
    showToast(err.message || "인물 정보 저장에 실패했습니다.");
  }
}

async function clearDemoModalData() {
  if (state.members.length === 0) {
    showToast("삭제할 인원 데이터가 없습니다.");
    return;
  }

  const confirmed = window.confirm(
    "엑셀로 업로드 및 입력된 모든 인원의 성별·나이(출생연도)·조장 가능 데이터를 삭제하시겠습니까?\n(인원 명단과 출석률은 유지됩니다.)"
  );
  if (!confirmed) return;

  const clearBtn = document.getElementById("btnClearDemoData");
  if (clearBtn) clearBtn.disabled = true;

  try {
    const items = state.members.map((m) => ({
      name: m.name,
      gender: null,
      age_or_birth_year: null,
      can_lead: false,
    }));
    const res = await apiFetch("/api/members/demographics-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    state.members = res.members || state.members;
    for (const m of state.members) {
      state.demoDraftMap.set(m.id, { gender: null, ageInput: "", canLead: false });
    }
    renderDemoModalTable();
    renderGroupingStudio();
    showToast("성별·나이·조장 가능 데이터를 모두 삭제했습니다.");
  } catch (err) {
    showToast(err.message || "성별·나이 데이터 삭제에 실패했습니다.");
  } finally {
    if (clearBtn) clearBtn.disabled = false;
  }
}

async function resetAllStudioData() {
  const confirmed = window.confirm(
    "현재까지 등록된 모든 인원·출석부·조편성 이력과 설정을 삭제하고 완전 초기 상태로 초기화하시겠습니까?\n(이 작업은 되돌릴 수 없습니다.)"
  );
  if (!confirmed) return;

  const btn = document.getElementById("btnResetAllData");
  if (btn) btn.disabled = true;

  try {
    await apiFetch("/api/reset", { method: "POST" });

    for (const storageKey of Object.values(STORAGE_KEYS)) {
      removeLocalStorage(storageKey);
    }

    state.members = [];
    state.groupings = [];
    state.currentGrouping = null;
    state.prevPairsSet = new Set();
    state.hasUnsavedChanges = false;
    state.rosterDraftExcluded = new Set();
    state.demoDraftMap = new Map();
    state.highlightCanLead = false;

    const countInput = document.getElementById("newGroupCountInput");
    if (countInput) countInput.value = "4";
    updatePresetButtons(4);

    const criteriaSel = document.getElementById("groupingCriteriaSelect");
    if (criteriaSel) criteriaSel.value = "overall";

    document.getElementById("quickAddMemberBar")?.classList.add("hidden");
    const urlInput = document.getElementById("appsScriptUrlInput");
    const demoInput = document.getElementById("appsScriptDemoUrlInput");
    if (urlInput) urlInput.value = "";
    if (demoInput) demoInput.value = "";
    closeAppsScriptImportPanel();

    applyFontScales({ ...DEFAULT_FONT_SCALES }, { persist: false });
    applyBoardLayoutSettings({ ...DEFAULT_BOARD_LAYOUT }, { persist: false, rerenderBoard: false });
    syncBoardFromGrouping(null);
    renderAppsScriptSettingsState();
    renderGroupingStudio();

    showToast("모든 데이터를 삭제하고 초기 상태로 되돌렸습니다.");
  } catch (err) {
    showToast(err.message || "데이터 초기화에 실패했습니다.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ============================================================================
// Copy & Export
// ============================================================================

async function copyGroupingText() {
  if (!state.currentGrouping && state.board.groups.every((g) => g.length === 0)) {
    showToast("복사할 조 편성 결과가 없습니다.");
    return;
  }

  const memberMap = getMemberMap();
  const lines = state.board.groups.map((ids, idx) => {
    sortGroupWithLeaderFirst(idx);
    const gName = state.board.groupNames[idx] || `${idx + 1}조`;
    const names = state.board.groups[idx]
      .map((id) => {
        const m = memberMap.get(id);
        if (!m) return null;
        return isGroupLeader(idx, id) ? `${m.name}(조장)` : m.name;
      })
      .filter(Boolean);
    return `[${gName} (${names.length}명)]\n${names.join(", ")}`;
  });
  const text = lines.join("\n\n");

  const ok = await copyTextSafe(text);
  if (ok) {
    showToast("조 편성 결과를 클립보드에 복사했습니다.");
  } else {
    showToast("클립보드 복사에 실패했습니다. 브라우저 권한을 확인해 주세요.");
  }
}

function exportGroupingResultXlsx() {
  if (!state.currentGrouping && state.board.groups.every((g) => g.length === 0)) {
    showToast("내보낼 조 편성 결과가 없습니다.");
    return;
  }

  const memberMap = getMemberMap();
  const rows = [];
  state.board.groups.forEach((ids, idx) => {
    sortGroupWithLeaderFirst(idx);
    const gName = state.board.groupNames[idx] || `${idx + 1}조`;
    for (const id of state.board.groups[idx]) {
      const m = memberMap.get(id);
      if (!m) continue;
      rows.push({
        기존조: gName,
        이름: m.name,
        성별: m.gender === "M" ? "남" : m.gender === "F" ? "여" : "",
        나이_또는_출생연도: m.birth_year
          ? String(m.birth_year)
          : m.age !== null && m.age !== undefined
            ? String(m.age)
            : "",
        조장가능: m.can_lead ? "O" : "",
      });
    }
  });

  if (typeof XLSX !== "undefined") {
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "조편성_결과");
    XLSX.writeFile(wb, "청년부_조편성_결과.xlsx");
    showToast("조 편성 결과를 엑셀(.xlsx) 파일로 저장했습니다.");
    return;
  }

  const csv = [
    "기존조,이름,성별,나이_또는_출생연도,조장가능",
    ...rows.map((r) => `${r.기존조},${r.이름},${r.성별},${r.나이_또는_출생연도},${r.조장가능}`),
  ].join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  triggerBlobDownload(blob, "청년부_조편성_결과.csv");
  showToast("조 편성 결과를 CSV 파일로 저장했습니다.");
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function drawTopRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function downloadGroupingBoardImage() {
  if (!state.currentGrouping && state.board.groups.every((g) => g.length === 0)) {
    showToast("다운로드할 조 편성 결과가 없습니다.");
    return;
  }

  pruneInvalidLeaders();
  const memberMap = getMemberMap();
  const groupData = state.board.groups.map((_, gIdx) => {
    sortGroupWithLeaderFirst(gIdx);
    const theme = GROUP_HEADER_THEMES[gIdx % GROUP_HEADER_THEMES.length];
    return {
      name: state.board.groupNames[gIdx] || `${gIdx + 1}조`,
      members: state.board.groups[gIdx]
        .map((id) => memberMap.get(id)?.name)
        .filter((n) => typeof n === "string" && n.length > 0),
      pastel: GROUP_PALETTE[gIdx % GROUP_PALETTE.length],
      headerBg: theme.bg,
      border: theme.border,
    };
  });

  const k = groupData.length;
  const cols = k <= 4 ? k : k <= 6 ? 3 : 4;
  const rowsCount = Math.ceil(k / cols);
  const outerPad = 32;
  const colW = 240;
  const colGap = 20;
  const rowGap = 20;
  const headerH = 54;
  const bodyPad = 14;
  const cardH = 44;
  const cardGap = 10;

  const rowHeights = [];
  for (let r = 0; r < rowsCount; r++) {
    const slice = groupData.slice(r * cols, (r + 1) * cols);
    const maxMembers = Math.max(1, ...slice.map((g) => g.members.length));
    rowHeights.push(
      headerH + bodyPad * 2 + maxMembers * cardH + Math.max(0, maxMembers - 1) * cardGap
    );
  }

  const canvasW = outerPad * 2 + cols * colW + Math.max(0, cols - 1) * colGap;
  const canvasH =
    outerPad * 2 +
    rowHeights.reduce((sum, h) => sum + h, 0) +
    Math.max(0, rowsCount - 1) * rowGap;

  const dpr = 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvasW * dpr;
  canvas.height = canvasH * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    showToast("이미지 생성을 지원하지 않는 브라우저입니다.");
    return;
  }

  ctx.scale(dpr, dpr);
  ctx.fillStyle = "#F8FBFD";
  ctx.fillRect(0, 0, canvasW, canvasH);

  const fontStack = '"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Inter", sans-serif';

  let currentY = outerPad;
  for (let r = 0; r < rowsCount; r++) {
    const rowH = rowHeights[r];
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (idx >= k) break;
      const g = groupData[idx];
      const x = outerPad + c * (colW + colGap);
      const y = currentY;

      drawRoundedRectPath(ctx, x, y, colW, rowH, 14);
      ctx.fillStyle = g.pastel;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = g.border;
      ctx.stroke();

      drawTopRoundedRectPath(ctx, x, y, colW, headerH, 14);
      ctx.fillStyle = g.headerBg;
      ctx.fill();

      ctx.fillStyle = "#FFFFFF";
      ctx.font = `800 20px ${fontStack}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(g.name, x + colW / 2, y + headerH / 2 + 1, colW - 24);

      g.members.forEach((memberName, mIdx) => {
        const cardX = x + bodyPad;
        const cardY = y + headerH + bodyPad + mIdx * (cardH + cardGap);
        const cardW = colW - bodyPad * 2;

        drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, 10);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "#D8E2EC";
        ctx.stroke();

        ctx.fillStyle = "#171B1F";
        ctx.font = `700 16px ${fontStack}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(memberName, cardX + cardW / 2, cardY + cardH / 2 + 1, cardW - 20);
      });
    }
    currentY += rowH + rowGap;
  }

  const triggerDownload = (url, revokeAfter) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = "청년부_조편성_현황.png";
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (revokeAfter) {
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
    showToast("조 편성 현황 이미지를 저장했습니다.");
  };

  if (typeof canvas.toBlob === "function") {
    canvas.toBlob((blob) => {
      if (!blob) {
        triggerDownload(canvas.toDataURL("image/png"), false);
        return;
      }
      triggerDownload(URL.createObjectURL(blob), true);
    }, "image/png");
  } else {
    triggerDownload(canvas.toDataURL("image/png"), false);
  }
}

// ============================================================================
// Event Binding
// ============================================================================

function bindEvents() {
  document.getElementById("btnOpenUploadModal")?.addEventListener("click", openUploadModal);
  document.getElementById("btnEmptyUpload")?.addEventListener("click", openUploadModal);
  document.getElementById("btnCloseUploadModal")?.addEventListener("click", closeUploadModal);
  document.getElementById("btnCancelUploadModal")?.addEventListener("click", closeUploadModal);
  document.getElementById("uploadForm")?.addEventListener("submit", handleUploadSubmit);

  document.getElementById("btnRunAutoGroup")?.addEventListener("click", runAutoGrouping);
  document.getElementById("btnSaveManualGrouping")?.addEventListener("click", openSaveVersionModal);
  document.getElementById("btnCloseSaveVersionModal")?.addEventListener("click", closeSaveVersionModal);
  document.getElementById("btnCancelSaveVersionModal")?.addEventListener("click", closeSaveVersionModal);
  document.getElementById("saveVersionModal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeSaveVersionModal();
    }
  });
  document
    .getElementById("saveVersionTitleInput")
    ?.addEventListener("input", updateSaveVersionPreview);
  document.getElementById("saveVersionForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const titleVal = document.getElementById("saveVersionTitleInput")?.value || "";
    saveManualGrouping(titleVal);
  });
  document.getElementById("btnCopyGrouping")?.addEventListener("click", copyGroupingText);
  document.getElementById("btnExportGroupingXlsx")?.addEventListener("click", exportGroupingResultXlsx);
  document.getElementById("btnResetAllData")?.addEventListener("click", resetAllStudioData);
  document
    .getElementById("btnDownloadBoardImage")
    ?.addEventListener("click", downloadGroupingBoardImage);

  document.getElementById("historySelect")?.addEventListener("change", (e) => {
    const id = e.target.value;
    if (id) loadGroupingById(id);
  });
  document.getElementById("btnDeleteGrouping")?.addEventListener("click", deleteCurrentGrouping);

  document.getElementById("newGroupCountInput")?.addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10);
    updatePresetButtons(val);
  });

  document.querySelectorAll(".group-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = parseInt(btn.dataset.preset, 10);
      const inp = document.getElementById("newGroupCountInput");
      if (inp) inp.value = String(preset);
      updatePresetButtons(preset);
    });
  });

  document.getElementById("groupingCriteriaSelect")?.addEventListener("change", (e) => {
    state.board.criteria = e.target.value === "sunday" ? "sunday" : "overall";
    renderGroupingStudio();
  });

  // Quick Add Inline Bar
  document.getElementById("btnToggleQuickAdd")?.addEventListener("click", () => {
    document.getElementById("quickAddMemberBar")?.classList.toggle("hidden");
  });
  document.getElementById("btnQuickAddClose")?.addEventListener("click", () => {
    document.getElementById("quickAddMemberBar")?.classList.add("hidden");
  });
  document.getElementById("btnQuickAddSubmit")?.addEventListener("click", async () => {
    const nameEl = document.getElementById("quickAddName");
    const genderEl = document.getElementById("quickAddGender");
    const ageEl = document.getElementById("quickAddAge");
    const targetEl = document.getElementById("quickAddTargetGroup");
    try {
      const created = await createMemberFromInput(
        nameEl?.value,
        genderEl?.value,
        ageEl?.value,
        targetEl?.value
      );
      if (created) {
        if (nameEl) nameEl.value = "";
        if (genderEl) genderEl.value = "";
        if (ageEl) ageEl.value = "";
        renderGroupingStudio();
        showToast(`${created.name}님을 추가했습니다.`);
      }
    } catch (err) {
      showToast(err.message || "인원 추가에 실패했습니다.");
    }
  });

  // Roster Modal
  document.getElementById("btnOpenRosterModal")?.addEventListener("click", openRosterModal);
  document.getElementById("btnCloseRosterModal")?.addEventListener("click", closeRosterModal);
  document.getElementById("btnApplyRosterModal")?.addEventListener("click", applyRosterModal);
  document.getElementById("rosterModalSearch")?.addEventListener("input", renderRosterModalList);

  document.getElementById("btnRosterIncludeAll")?.addEventListener("click", () => {
    state.rosterDraftExcluded.clear();
    renderRosterModalList();
  });
  document.getElementById("btnRosterExcludeAll")?.addEventListener("click", () => {
    const nextExcluded = new Set();
    for (const m of state.members) {
      const grpIdx = findMemberGroupIdx(m.id);
      if (grpIdx < 0 || !isGroupLocked(grpIdx)) {
        nextExcluded.add(m.id);
      }
    }
    state.rosterDraftExcluded = nextExcluded;
    renderRosterModalList();
  });
  document.getElementById("btnRosterExcludeZero")?.addEventListener("click", () => {
    for (const m of state.members) {
      const grpIdx = findMemberGroupIdx(m.id);
      if (grpIdx >= 0 && isGroupLocked(grpIdx)) continue;
      const rate = selectRate(m, state.board.criteria);
      if (!m.is_custom && (rate === null || rate <= 0)) {
        state.rosterDraftExcluded.add(m.id);
      }
    }
    renderRosterModalList();
  });
  document.getElementById("btnAddNewMember")?.addEventListener("click", async () => {
    const nameEl = document.getElementById("newMemName");
    const genderEl = document.getElementById("newMemGender");
    const ageEl = document.getElementById("newMemAge");
    try {
      const created = await createMemberFromInput(nameEl?.value, genderEl?.value, ageEl?.value, "auto");
      if (created) {
        if (nameEl) nameEl.value = "";
        if (genderEl) genderEl.value = "";
        if (ageEl) ageEl.value = "";
        renderRosterModalList();
        renderGroupingStudio();
        showToast(`${created.name}님을 추가했습니다.`);
      }
    } catch (err) {
      showToast(err.message || "신규 인원 추가에 실패했습니다.");
    }
  });

  // Demographics Modal
  document.getElementById("btnOpenDemoModal")?.addEventListener("click", openDemoModal);
  document.getElementById("btnCloseDemoModal")?.addEventListener("click", closeDemoModal);
  document.getElementById("btnDownloadDemoTemplate")?.addEventListener("click", downloadDemoTemplateXlsx);
  document.getElementById("demoExcelInput")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleDemoExcelUpload(file);
    e.target.value = "";
  });
  document.getElementById("btnSaveDemoModal")?.addEventListener("click", saveDemoModal);
  document.getElementById("btnClearDemoData")?.addEventListener("click", clearDemoModalData);

  // Settings Slide-Over Drawer
  document.getElementById("btnOpenSettingsDrawer")?.addEventListener("click", toggleSettingsDrawer);
  document.getElementById("btnCloseSettingsDrawer")?.addEventListener("click", closeSettingsDrawer);
  document.getElementById("btnFooterCloseSettingsDrawer")?.addEventListener("click", closeSettingsDrawer);
  document.getElementById("settingsDrawerBackdrop")?.addEventListener("click", closeSettingsDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const saveModal = document.getElementById("saveVersionModal");
    if (saveModal && !saveModal.classList.contains("hidden")) {
      closeSaveVersionModal();
      return;
    }
    if (deployGuideLightboxOpen) {
      closeDeployGuideLightbox();
      return;
    }
    const tooltip = document.getElementById("demographicsFormatTooltip");
    if (tooltip?.classList.contains("is-visible")) {
      hideDemographicsTooltip(true);
      return;
    }
    if (state.settingsDrawerOpen) {
      closeSettingsDrawer();
    }
  });

  // Google Apps Script Integration UI
  document
    .getElementById("btnToggleAppsScriptSection")
    ?.addEventListener("click", () => toggleAppsScriptSection());
  document.getElementById("btnOpenAppsScriptImportFlow")?.addEventListener("click", () => {
    const panel = document.getElementById("appsScriptImportPanel");
    if (panel && !panel.classList.contains("hidden")) {
      closeAppsScriptImportPanel();
    } else {
      openAppsScriptImportPanel();
    }
  });
  document
    .getElementById("btnCancelAppsScriptImport")
    ?.addEventListener("click", closeAppsScriptImportPanel);
  document
    .getElementById("btnRunAppsScriptSync")
    ?.addEventListener("click", runAppsScriptImport);
  document
    .getElementById("btnClearAppsScriptUrl")
    ?.addEventListener("click", clearAppsScriptSettings);
  document
    .getElementById("btnCopyAppsScriptCode")
    ?.addEventListener("click", copyAppsScriptCode);
  document.querySelectorAll('input[name="appsScriptImportType"]').forEach((chk) => {
    chk.addEventListener("change", syncAppsScriptUrlInputs);
  });
  document
    .getElementById("chkAppsScriptSeparateUrls")
    ?.addEventListener("change", syncAppsScriptUrlInputs);

  const helpWrap = document.getElementById("demographicsHelpWrap");
  const helpBtn = document.getElementById("btnDemographicsFormatHelp");
  const helpTooltip = document.getElementById("demographicsFormatTooltip");

  helpWrap?.addEventListener("mouseenter", () => showDemographicsTooltip(false));
  helpWrap?.addEventListener("mouseleave", scheduleHideDemographicsTooltip);
  helpTooltip?.addEventListener("mouseenter", () => showDemographicsTooltip(false));
  helpTooltip?.addEventListener("mouseleave", scheduleHideDemographicsTooltip);
  helpBtn?.addEventListener("focus", () => showDemographicsTooltip(false));
  helpBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (demographicsTooltipPinned && helpTooltip?.classList.contains("is-visible")) {
      hideDemographicsTooltip(true);
    } else {
      showDemographicsTooltip(true);
    }
  });
  document.addEventListener("click", (e) => {
    if (!(e.target instanceof Node)) return;
    if (helpWrap?.contains(e.target) || helpTooltip?.contains(e.target)) return;
    if (helpTooltip?.classList.contains("is-visible")) {
      hideDemographicsTooltip(true);
    }
  });
  window.addEventListener("resize", () => {
    if (helpTooltip?.classList.contains("is-visible")) {
      positionDemographicsTooltip();
    }
  });

  const guideDetails = document.getElementById("appsScriptGuideDetails");
  guideDetails?.addEventListener("toggle", () => {
    if (guideDetails.open || deployGuideLightboxOpen) {
      visualGuideControllers.get("appsScriptDeployPlayer")?.activate(true);
    } else {
      visualGuideControllers.get("appsScriptDeployPlayer")?.deactivate();
    }
  });

  document.getElementById("btnExpandDeployGuide")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openDeployGuideLightbox();
  });
  document
    .getElementById("btnCloseDeployGuideLightbox")
    ?.addEventListener("click", closeDeployGuideLightbox);
  document.getElementById("deployGuideLightbox")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeDeployGuideLightbox();
    }
  });

  // Board Layout Settings UI
  document
    .getElementById("btnToggleBoardLayoutSection")
    ?.addEventListener("click", () => toggleBoardLayoutSection());

  document.getElementById("chkBoardCompactChip")?.addEventListener("change", (e) => {
    const enabled = Boolean(e.target.checked);
    applyBoardLayoutSettings(
      { ...state.boardLayout, compactChip: enabled },
      { persist: true, rerenderBoard: true }
    );
    showToast(
      enabled
        ? "한눈에 보기(2열 칩형) 모드를 켰습니다."
        : "한눈에 보기(2열 칩형) 모드를 껐습니다."
    );
  });

  document.getElementById("chkBoardCustomLayout")?.addEventListener("change", (e) => {
    const enabled = Boolean(e.target.checked);
    applyBoardLayoutSettings(
      { ...state.boardLayout, customLayout: enabled },
      { persist: true, rerenderBoard: false }
    );
    showToast(
      enabled
        ? "여백·블록 폭 직접 조절을 활성화했습니다."
        : "여백·블록 폭 직접 조절을 비활성화했습니다."
    );
  });

  document.getElementById("boardSideMarginSlider")?.addEventListener("input", (e) => {
    applyBoardLayoutSettings(
      { ...state.boardLayout, sideMargin: Number(e.target.value) },
      { persist: true, rerenderBoard: false }
    );
  });

  document.getElementById("boardCardWidthSlider")?.addEventListener("input", (e) => {
    applyBoardLayoutSettings(
      { ...state.boardLayout, cardWidth: Number(e.target.value) },
      { persist: true, rerenderBoard: false }
    );
  });

  document.getElementById("chkBoardSingleRow")?.addEventListener("change", (e) => {
    applyBoardLayoutSettings(
      { ...state.boardLayout, singleRow: Boolean(e.target.checked) },
      { persist: true, rerenderBoard: false }
    );
  });

  document.getElementById("btnResetBoardLayout")?.addEventListener("click", resetBoardLayoutSettings);

  // Font Size Settings UI
  document
    .getElementById("btnToggleFontSizeSection")
    ?.addEventListener("click", () => toggleFontSizeSection());

  for (const [key, cfg] of Object.entries(FONT_SCALE_FIELDS)) {
    document.getElementById(cfg.inputId)?.addEventListener("input", (e) => {
      const val = clampFontScale(e.target.value, cfg.min, cfg.max);
      applyFontScales({ ...state.fontScales, [key]: val }, { persist: true });
    });
  }

  document.querySelectorAll(".font-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = clampFontScale(btn.dataset.fontPreset, 80, 140);
      applyFontScales({ ...state.fontScales, global: preset }, { persist: true });
    });
  });

  document.getElementById("btnResetFontScales")?.addEventListener("click", resetFontScales);

  // Leader Settings UI
  document
    .getElementById("btnToggleLeadersSection")
    ?.addEventListener("click", () => toggleLeadersSection());
  document.getElementById("chkHighlightCanLead")?.addEventListener("change", (e) => {
    state.highlightCanLead = Boolean(e.target.checked);
    saveLocalStorage(STORAGE_KEYS.highlightCanLead, state.highlightCanLead ? "true" : "false");
    renderGroupingStudio();
    showToast(
      state.highlightCanLead
        ? "조장 가능 인원 테두리 강조를 켰습니다."
        : "조장 가능 인원 테두리 강조를 껐습니다."
    );
  });
  document.getElementById("btnOpenDemoFromLeaders")?.addEventListener("click", () => {
    closeSettingsDrawer();
    openDemoModal();
  });
  document
    .getElementById("btnAssignQuickLeader")
    ?.addEventListener("click", assignQuickSelectedLeader);
  document.getElementById("btnClearAllLeaders")?.addEventListener("click", clearAllLeaders);
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  initAppsScriptSettingsUI();
  initBoardLayoutSettingsUI();
  initFontSizeSettingsUI();
  initLeaderSettingsUI();
  if (typeof lucide !== "undefined") {
    lucide.createIcons();
  }
  loadInitialData();
});
