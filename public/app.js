const GROUP_PALETTE = [
  "#ECF4FA",
  "#EEF8F0",
  "#FCF6EA",
  "#F5EFF9",
  "#FDF0ED",
  "#EFF3F6",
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
    groupNames: ["새 1조", "새 2조", "새 3조", "새 4조"],
    groups: [[], [], [], []],
    excludedIds: new Set(),
    criteria: "overall",
  },
  prevPairsSet: new Set(),
  hasUnsavedChanges: false,
  rosterDraftExcluded: new Set(),
  demoDraftMap: new Map(),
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

function syncBoardFromGrouping(grouping) {
  if (!grouping) {
    const count = parseInt(document.getElementById("newGroupCountInput")?.value || "4", 10) || 4;
    state.board = {
      numGroups: count,
      groupNames: Array.from({ length: count }, (_, i) => `새 ${i + 1}조`),
      groups: Array.from({ length: count }, () => []),
      excludedIds: new Set(state.members.filter((m) => !m.active).map((m) => m.id)),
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

  const criteria = grouping.params?.criteria || grouping.criteria || "overall";
  state.board = {
    numGroups: k,
    groupNames:
      Array.isArray(grouping.group_names) && grouping.group_names.length === k
        ? [...grouping.group_names]
        : Array.from({ length: k }, (_, i) => `새 ${i + 1}조`),
    groups,
    excludedIds,
    criteria,
  };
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
  const metrics = state.board.groups.map((ids, idx) => ({
    name: state.board.groupNames[idx] || `새 ${idx + 1}조`,
    ...computeClientMetrics(ids, memberMap),
  }));

  const totalOverlap = metrics.reduce((s, m) => s + m.overlapPairs, 0);
  const overlapTotalEl = document.getElementById("groupingOverlapTotal");
  if (overlapTotalEl) {
    overlapTotalEl.textContent = `기존 조 겹침 쌍 합계: ${totalOverlap}쌍`;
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
            <th>평균 출석률 (점수)</th>
            <th>성비 (남 / 여)</th>
            <th>평균 나이</th>
            <th>기존 조 겹침</th>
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
            <th title="상=100, 중=70, 하=30, 0%=0 기준">평균 출석률 (점수)</th>
            <th>성비 (남 / 여)</th>
            <th>평균 나이</th>
            <th>기존 조 겹침</th>
          </tr>
        </thead>
        <tbody>
          ${metrics
            .map(
              (m, idx) => `
              <tr style="background-color:${GROUP_PALETTE[idx % GROUP_PALETTE.length]}">
                <td class="font-bold text-[#254E73]">${escapeHtml(m.name)}</td>
                <td class="font-semibold">${m.count}명</td>
                <td class="font-bold text-[#171B1F]">
                  ${m.avgAtt !== null ? fmtPct(m.avgAtt) : "-"}
                  <span class="text-[11px] font-normal text-slate-600">(${m.avgScore.toFixed(1)}점)</span>
                </td>
                <td>
                  <span class="text-blue-700 font-semibold">남 ${m.males}</span> /
                  <span class="text-rose-600 font-semibold">여 ${m.females}</span>
                  ${m.unknownGender ? `<span class="text-slate-400 text-[11px]"> (미 ${m.unknownGender})</span>` : ""}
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
      board.className = `p-4 grid grid-cols-1 ${gridCols} gap-4 bg-[#F8FBFD]`;

      board.innerHTML = state.board.groups
        .map((memberIds, gIdx) => {
          const mInfo = metrics[gIdx];
          const pastel = GROUP_PALETTE[gIdx % GROUP_PALETTE.length];

          const cardsHtml = memberIds
            .map((memberId) => {
              const m = memberMap.get(memberId);
              if (!m) return "";
              const rate = selectRate(m, state.board.criteria);
              const tierInfo = attendanceTier(rate, m.is_custom);
              const dotColor = TIER_DOT[tierInfo.tier] || "#64748B";

              const gBadge =
                m.gender === "M"
                  ? '<span class="px-2 py-0.5 rounded-md bg-blue-100 text-blue-800 text-xs font-bold">남</span>'
                  : m.gender === "F"
                    ? '<span class="px-2 py-0.5 rounded-md bg-rose-100 text-rose-700 text-xs font-bold">여</span>'
                    : '<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-400 text-xs">미</span>';

              const ageBadge =
                typeof m.age === "number" && Number.isFinite(m.age)
                  ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-xs font-semibold">${m.age}세</span>`
                  : "";

              const prevLabel = m.is_custom
                ? `신규 · ${tierInfo.tier}(${tierInfo.score}점)`
                : `기존 ${escapeHtml(m.prev_group || "-")} · ${tierInfo.tier}(${tierInfo.score}점 · ${fmtPct(rate)})`;

              return `
                <div class="drag-card bg-white rounded-xl border border-[#D8E2EC] px-3.5 py-3 shadow-sm flex items-center justify-between gap-2.5" draggable="true" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-3 h-3 rounded-full shrink-0" style="background-color:${dotColor}" title="${tierInfo.tier} (${tierInfo.score}점)"></span>
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-base sm:text-lg font-extrabold text-[#171B1F] tracking-tight">${escapeHtml(m.name)}</span>
                        ${gBadge}
                        ${ageBadge}
                      </div>
                      <div class="text-xs text-slate-500 mt-0.5 font-medium">${prevLabel}</div>
                    </div>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <select class="quick-move-select text-xs font-medium border border-slate-300 rounded-md px-1.5 py-1 bg-slate-50 text-slate-700" data-member-id="${escapeHtml(m.id)}" data-from-group="${gIdx}" title="조 이동">
                      ${metrics
                        .map(
                          (gm, idx) =>
                            `<option value="${idx}" ${idx === gIdx ? "selected" : ""}>${escapeHtml(gm.name)}</option>`
                        )
                        .join("")}
                    </select>
                    <button type="button" class="quick-exclude-btn w-7 h-7 rounded-md hover:bg-rose-100 text-slate-400 hover:text-rose-600 flex items-center justify-center text-base font-bold transition" data-member-id="${escapeHtml(m.id)}" title="조 편성에서 제외">×</button>
                  </div>
                </div>
              `;
            })
            .join("");

          return `
            <div class="drop-col rounded-xl border-2 border-[#D8E2EC] flex flex-col overflow-hidden" style="background-color:${pastel}" data-group-index="${gIdx}">
              <div class="bg-[#254E73] text-white px-4 py-3.5 space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <input type="text" class="group-name-input bg-white/15 hover:bg-white/25 focus:bg-white focus:text-[#171B1F] text-white font-extrabold text-lg sm:text-xl px-2.5 py-1 rounded-lg w-36 focus:outline-none transition" value="${escapeHtml(mInfo.name)}" data-group-index="${gIdx}" />
                  <span class="text-sm sm:text-base font-extrabold px-3 py-0.5 rounded-full bg-white/20">${mInfo.count}명</span>
                </div>
                <div class="flex items-center justify-between text-xs sm:text-sm font-medium text-blue-100">
                  <span>점수 ${mInfo.avgScore.toFixed(1)}점 · 남${mInfo.males}/여${mInfo.females}</span>
                  <span>${mInfo.avgAge !== null ? `${mInfo.avgAge.toFixed(1)}세` : "나이 -"} · 겹침 ${mInfo.overlapPairs}</span>
                </div>
              </div>
              <div class="p-2.5 space-y-2 flex-1 min-h-[180px]">
                ${cardsHtml || '<div class="text-center text-xs text-slate-400 py-8">여기로 인원을 드래그하세요</div>'}
              </div>
            </div>
          `;
        })
        .join("");

      wireBoardInteractions(board, metrics);
    }
  }

  // 3. Populate Quick Add Target Group Select
  const qaSel = document.getElementById("quickAddTargetGroup");
  if (qaSel) {
    qaSel.innerHTML =
      `<option value="auto">자동 배치 (최소 인원 조)</option>` +
      metrics
        .map((gm, idx) => `<option value="${idx}">${escapeHtml(gm.name)}에 바로 배치</option>`)
        .join("");
  }

  // 4. Excluded Members Tray
  renderExcludedTray(memberMap, metrics);

  if (typeof lucide !== "undefined") {
    lucide.createIcons();
  }
}

function wireBoardInteractions(board, metrics) {
  board.querySelectorAll(".group-name-input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const idx = parseInt(inp.dataset.groupIndex, 10);
      state.board.groupNames[idx] = inp.value.trim() || `새 ${idx + 1}조`;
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
      dragState.memberId = card.dataset.memberId;
      dragState.fromGroupIdx = parseInt(card.dataset.fromGroup, 10);
      card.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", dragState.memberId);
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      board.querySelectorAll(".drop-col").forEach((col) => col.classList.remove("drag-over"));
      document.getElementById("excludedDropZone")?.classList.remove("drag-over");
    });
  });

  board.querySelectorAll(".drop-col").forEach((col) => {
    col.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      col.classList.add("drag-over");
    });
    col.addEventListener("dragleave", (e) => {
      if (!col.contains(e.relatedTarget)) {
        col.classList.remove("drag-over");
      }
    });
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("drag-over");
      const toIdx = parseInt(col.dataset.groupIndex, 10);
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
              <span class="font-semibold text-slate-700">${escapeHtml(m.name)}</span>
              <span class="text-[10px] text-slate-400">${escapeHtml(m.prev_group || "-")} · ${m.is_custom ? "신규" : fmtPct(rate)}</span>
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
  let minIdx = 0;
  let minLen = Infinity;
  state.board.groups.forEach((arr, idx) => {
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
  state.board.groups[fromIdx] = state.board.groups[fromIdx].filter((id) => id !== memberId);
  if (!state.board.groups[toIdx].includes(memberId)) {
    state.board.groups[toIdx].push(memberId);
  }
  state.hasUnsavedChanges = true;
  renderGroupingStudio();
}

function excludeMemberFromGrouping(memberId) {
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
  state.board.excludedIds.delete(memberId);
  if (state.currentGrouping) {
    state.board.groups = state.board.groups.map((arr) => arr.filter((id) => id !== memberId));
    const dest =
      targetGroupIdx !== null && state.board.groups[targetGroupIdx]
        ? targetGroupIdx
        : findSmallestGroupIdx();
    state.board.groups[dest].push(memberId);
    state.hasUnsavedChanges = true;
    const gName = state.board.groupNames[dest] || `새 ${dest + 1}조`;
    if (member) showToast(`${member.name}님을 ${gName}에 포함했습니다.`);
  } else if (member) {
    showToast(`${member.name}님을 편성 대상에 포함했습니다.`);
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

  const btn = document.getElementById("btnRunAutoGroup");
  if (btn) btn.disabled = true;

  try {
    const excludedIds = Array.from(state.board.excludedIds);
    const res = await apiFetch("/api/groupings/auto", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        num_groups: k,
        criteria,
        excluded_ids: excludedIds,
      }),
    });

    state.currentGrouping = res.grouping;
    const groupingsRes = await apiFetch("/api/groupings");
    state.groupings = groupingsRes.groupings || [];
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    showToast(`${k}개 조 자동 편성을 완료하고 D1에 저장했습니다.`);
  } catch (err) {
    showToast(err.message || "자동 조 편성 중 오류가 발생했습니다.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function saveManualGrouping() {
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

  const btn = document.getElementById("btnSaveManualGrouping");
  if (btn) btn.disabled = true;

  try {
    const res = await apiFetch(
      `/api/groupings/${encodeURIComponent(state.currentGrouping.id)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_names: state.board.groupNames,
          assignments,
        }),
      }
    );

    state.currentGrouping = res.grouping;
    const groupingsRes = await apiFetch("/api/groupings");
    state.groupings = groupingsRes.groupings || [];
    syncBoardFromGrouping(state.currentGrouping);
    await refreshPrevPairsSet();
    renderGroupingStudio();
    showToast("수동 조정 결과를 Cloudflare D1에 저장했습니다.");
  } catch (err) {
    showToast(err.message || "저장 중 오류가 발생했습니다.");
  } finally {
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
      return `
        <label class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border cursor-pointer transition ${
          checked ? "bg-white border-[#BFD4E6]" : "bg-slate-50 border-slate-200 opacity-60"
        }">
          <div class="flex items-center gap-2 min-w-0">
            <input type="checkbox" class="roster-chk accent-[#2F618C] w-4 h-4" data-member-id="${escapeHtml(m.id)}" ${checked ? "checked" : ""} />
            <div class="min-w-0">
              <div class="text-xs font-bold text-[#171B1F] truncate">${escapeHtml(m.name)}</div>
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
      state.board.groups = state.board.groups.map((arr) =>
        arr.filter((id) => {
          if (state.board.excludedIds.has(id)) return false;
          assignedSet.add(id);
          return true;
        })
      );
      for (const m of state.members) {
        if (!state.board.excludedIds.has(m.id) && !assignedSet.has(m.id)) {
          const dest = findSmallestGroupIdx();
          state.board.groups[dest].push(m.id);
        }
      }
      state.hasUnsavedChanges = true;
    }

    closeRosterModal();
    renderGroupingStudio();
    showToast("포함·제외 인원 설정을 반영했습니다.");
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

  if (state.currentGrouping) {
    let dest = findSmallestGroupIdx();
    if (targetGroupVal !== null && targetGroupVal !== "auto") {
      const parsed = parseInt(targetGroupVal, 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed < state.board.numGroups) {
        dest = parsed;
      }
    }
    state.board.groups[dest].push(created.id);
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

function renderDemoModalTable() {
  let filledCnt = 0;
  for (const draft of state.demoDraftMap.values()) {
    if (draft.gender || parseAgeInputClient(draft.ageInput) !== null) filledCnt++;
  }
  const summaryEl = document.getElementById("demoModalSummary");
  if (summaryEl) {
    summaryEl.textContent = `성별·나이 입력 완료: ${filledCnt} / ${state.members.length}명`;
  }

  const tbody = document.getElementById("demoModalTbody");
  if (!tbody) return;

  tbody.innerHTML = state.members
    .map((m) => {
      const draft = state.demoDraftMap.get(m.id) || { gender: null, ageInput: "" };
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
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll(".demo-gender-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.memberId;
      const val = btn.dataset.val || null;
      const prev = state.demoDraftMap.get(id) || { gender: null, ageInput: "" };
      state.demoDraftMap.set(id, { ...prev, gender: val });
      renderDemoModalTable();
    });
  });

  tbody.querySelectorAll(".demo-age-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      const id = inp.dataset.memberId;
      const prev = state.demoDraftMap.get(id) || { gender: null, ageInput: "" };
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
}

function downloadDemoTemplateXlsx() {
  const rows = state.members.map((m) => ({
    기존조: m.prev_group || "",
    이름: m.name,
    성별: m.gender === "M" ? "남" : m.gender === "F" ? "여" : "",
    나이_또는_출생연도: m.birth_year ? String(m.birth_year) : m.age !== null ? String(m.age) : "",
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
    "기존조,이름,성별,나이_또는_출생연도",
    ...rows.map((r) => `${r.기존조},${r.이름},${r.성별},${r.나이_또는_출생연도}`),
  ].join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "청년부_성별나이_양식.csv";
  a.click();
  URL.revokeObjectURL(a.href);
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
        if (!nameKey) continue;
        const normName = String(row[nameKey] || "").trim().replace(/\s+/g, " ");
        const member = byName.get(normName);
        if (!member) continue;

        const prev = state.demoDraftMap.get(member.id) || { gender: member.gender, ageInput: "" };
        if (genderKey && String(row[genderKey]).trim() !== "") {
          prev.gender = normalizeGenderClient(row[genderKey]);
        }
        if (ageKey && String(row[ageKey]).trim() !== "") {
          prev.ageInput = String(row[ageKey]).trim();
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
    showToast("성별·나이 정보를 Cloudflare D1에 저장했습니다.");
  } catch (err) {
    showToast(err.message || "성별·나이 저장에 실패했습니다.");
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
    const gName = state.board.groupNames[idx] || `새 ${idx + 1}조`;
    const names = ids.map((id) => memberMap.get(id)?.name).filter(Boolean);
    return `[${gName} (${names.length}명)]\n${names.join(", ")}`;
  });
  const text = lines.join("\n\n");

  try {
    await navigator.clipboard.writeText(text);
    showToast("조 편성 결과를 클립보드에 복사했습니다.");
  } catch {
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
    const gName = state.board.groupNames[idx] || `새 ${idx + 1}조`;
    for (const id of ids) {
      const m = memberMap.get(id);
      if (!m) continue;
      const rate = selectRate(m, state.board.criteria);
      rows.push({
        새조: gName,
        이름: m.name,
        성별: m.gender === "M" ? "남" : m.gender === "F" ? "여" : "-",
        나이: m.age !== null && m.age !== undefined ? m.age : "-",
        기존조: m.prev_group || "-",
        기준출석률: m.is_custom ? "신규" : fmtPct(rate),
      });
    }
  });

  if (typeof XLSX !== "undefined") {
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "새_조편성_결과");
    XLSX.writeFile(wb, "청년부_조편성_결과.xlsx");
    showToast("조 편성 결과를 엑셀(.xlsx) 파일로 저장했습니다.");
    return;
  }

  const csv = [
    "새조,이름,성별,나이,기존조,기준출석률",
    ...rows.map((r) => `${r.새조},${r.이름},${r.성별},${r.나이},${r.기존조},${r.기준출석률}`),
  ].join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "청년부_조편성_결과.csv";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("조 편성 결과를 CSV 파일로 저장했습니다.");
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
  document.getElementById("btnSaveManualGrouping")?.addEventListener("click", saveManualGrouping);
  document.getElementById("btnCopyGrouping")?.addEventListener("click", copyGroupingText);
  document.getElementById("btnExportGroupingXlsx")?.addEventListener("click", exportGroupingResultXlsx);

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
    state.rosterDraftExcluded = new Set(state.members.map((m) => m.id));
    renderRosterModalList();
  });
  document.getElementById("btnRosterExcludeZero")?.addEventListener("click", () => {
    for (const m of state.members) {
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
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  if (typeof lucide !== "undefined") {
    lucide.createIcons();
  }
  loadInitialData();
});
