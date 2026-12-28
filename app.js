import {
  DATA_META,
  CITY_META,
  TRANSPORT_MODES,
  HOTEL_SEGMENTS,
  PRESETS,
  RESTAURANTS,
  MUGS,
  UNDERGROUND_SITES,
  MORANDI_STOPS,
  ZTL_GARAGES,
  DAYS,
  TODO_ITEMS,
  DEFERRED_ITEMS,
  PROGRESS_META,
} from "./data.js?v=20261228a";
import {
  getEuropeToday,
  isDuringTrip,
  getSnapshotAgeDays,
  findHotelOption,
  findRestaurant,
  checkRestaurantForSlot,
  evaluateTrip,
  buildInquiryEmail,
  getProgressMeta,
  countOpenTodos,
  buildMarkdownSummary,
} from "./rules.js?v=20261228a";
import {
  SCHEMA_VERSION,
  createDefaultState,
  loadState,
  saveState,
  cloneState,
  encodeSharePayload,
  decodeSharePayload,
  computePresetDiff,
  migrateState,
} from "./store.js?v=20261228a";
import { REGION_VIEWS, HOTEL_OPTION_PLACES } from "./coords.js?v=20261228a";
import {
  destroyMaps,
  buildMapItems,
  mountFullMap,
  focusFullMapItem,
  mountDailyMiniMap,
  invalidateMiniMap,
} from "./map.js?v=20261228a";
import {
  createCloudSync,
  generateRoomId,
  getSavedRoomId,
  isValidRoomId,
} from "./sync.js?v=20261228a";

const state = loadState();
const europeToday = getEuropeToday();
const snapshotAge = getSnapshotAgeDays();

const ui = {
  view: isDuringTrip(europeToday) ? "daily" : "todos",
  selectedDayId: findInitialDayId(),
  dailyTheme: "all", // all | mug | underground | morandi | thermal
  todoFilter: "open", // open | all | done
  todoGroup: "all",
  restFilter: {
    city: "all",
    date: "all",
    channel: "all",
    snapshot: "all",
    progress: "all",
    q: "",
  },
  ribbonOpen: false,
  undoSnapshot: null,
  undoLabel: "",
  pendingReturn: null,
  dailyMiniShowOptional: false,
  map: {
    region: "all",
    dayId: "all",
    layers: {
      selectedHotels: true,
      candidateHotels: false,
      checkedActs: true,
      optionalActs: false,
      assignedRests: true,
      allRests: false,
      ztl: false,
    },
    basemap: "osm",
    q: "",
    pendingFocusKey: null,
    preserveCamera: false,
  },
  dailyMiniOpen: true,
  collab: {
    status: "local",
    roomId: "",
    updatedAt: null,
    updatedBy: "",
    error: "",
  },
};

const noteSyncTimers = new Map();

const cloudSync = createCloudSync({
  onRemoteState(remoteData, meta) {
    const activeEl = document.activeElement;
    const typingDay = activeEl?.matches?.("[data-note-day]") ? activeEl.dataset.noteDay : null;
    const typingVal = typingDay ? activeEl.value : null;
    const selStart = typingDay ? activeEl.selectionStart : null;
    const selEnd = typingDay ? activeEl.selectionEnd : null;

    const needsCloudUpgrade = !meta.fromCache && (remoteData?.schemaVersion || 1) < SCHEMA_VERSION;
    const merged = migrateState(remoteData);
    if (typingDay && typingVal !== null) {
      merged.notes[typingDay] = typingVal;
    }
    Object.assign(state, merged);
    saveState(state);
    if (needsCloudUpgrade) {
      cloudSync.pushFullState(state);
    }
    if (ui.view === "map") ui.map.preserveCamera = true;
    renderAll();

    if (typingDay) {
      const nextArea = document.querySelector(`[data-note-day="${typingDay}"]`);
      if (nextArea) {
        nextArea.focus();
        if (selStart !== null && selEnd !== null) {
          try { nextArea.setSelectionRange(selStart, selEnd); } catch { /* ignore */ }
        }
      }
    }
    if (!meta.fromSelf && !meta.fromCache) {
      const who = meta.updatedBy ? `${meta.updatedBy} ` : "";
      showToast(`已同步雲端變更（${who}剛剛更新）`);
    }
  },
  onStatusChange(info) {
    ui.collab = { ...info };
    renderCollabIndicator();
  },
});

function formatSyncTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "";
  }
}

function renderCollabIndicator() {
  if (!els.btnCollab) return;
  const { status, roomId, updatedAt, updatedBy, error } = ui.collab;
  els.btnCollab.className = "btn btn-collab";
  if (status === "synced") {
    const t = formatSyncTime(updatedAt);
    els.btnCollab.classList.add("is-synced");
    els.btnCollab.textContent = t ? `● 雲端共編中 · ${t}` : "● 雲端共編中";
    if (els.storageModeMeta) {
      els.storageModeMeta.textContent = `雲端即時共編中（房間 ${roomId.slice(0, 10)}…${updatedBy ? `｜最後更新：${updatedBy}` : ""}，跨手機／私密瀏覽自動留存）`;
    }
  } else if (status === "saving") {
    els.btnCollab.classList.add("is-saving");
    els.btnCollab.textContent = "↻ 雲端寫入中…";
  } else if (status === "connecting") {
    els.btnCollab.classList.add("is-connecting");
    els.btnCollab.textContent = "◌ 連線共編中…";
  } else if (status === "error") {
    els.btnCollab.classList.add("is-error");
    els.btnCollab.textContent = "⚠ 共編離線";
    if (els.storageModeMeta) {
      els.storageModeMeta.textContent = error || "雲端共編暫時離線，變更暫存於本機";
    }
  } else {
    els.btnCollab.textContent = "○ 開啟雲端共編";
    if (els.storageModeMeta) {
      els.storageModeMeta.textContent = "目前僅存於本機瀏覽器（點「開啟雲端共編」即可跨手機同步）";
    }
  }
}

function commitState(patch = null, { full = false } = {}) {
  saveState(state);
  if (!cloudSync.isConnected()) return;
  if (full || !patch) {
    cloudSync.pushFullState(state);
  } else {
    cloudSync.pushPatch(patch, state);
  }
}

function getCollabShareUrl(roomId = cloudSync.getRoomId()) {
  return `${window.location.origin}${window.location.pathname}#room=${encodeURIComponent(roomId)}`;
}

const els = {};

function findInitialDayId() {
  const hit = DAYS.find((d) => d.date === europeToday);
  return hit ? hit.id : "d02";
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtEuro(n) {
  return n == null ? "待確認" : `€${Number(n || 0).toLocaleString("en-US")}`;
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2800);
}

async function copyText(text, successMsg = "已複製到剪貼簿") {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast(successMsg);
  } catch {
    showToast("瀏覽器未允許自動複製，請手動選取文字複製");
  }
}

function setBookingStatus(itemId, status) {
  const nextVal = {
    status,
    updatedAt: new Date().toISOString(),
  };
  state.bookingStatus[itemId] = nextVal;
  commitState({ [`bookingStatus.${itemId}`]: nextVal });
  renderAll();
}

function pushUndo(label) {
  ui.undoSnapshot = cloneState(state);
  ui.undoLabel = label;
  els.undoText.textContent = `已執行：${label}`;
  els.undoBanner.hidden = false;
}

function applyHashFiltersOnBoot() {
  const hash = window.location.hash || "";
  if (hash.startsWith("#plan=")) {
    const encoded = hash.slice(6);
    const decoded = decodeSharePayload(encoded);
    if (decoded) {
      // 延後至初次 render 完成後彈出差異預覽，絕不靜默覆蓋
      setTimeout(() => openShareImportModal(decoded), 80);
    }
    return;
  }
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : "");
  const hashRoom = params.get("room") || "";
  const v = params.get("view");
  if (["todos", "daily", "map", "restaurants", "plan"].includes(v)) ui.view = v;
  const d = params.get("day");
  if (d && DAYS.some((x) => x.id === d)) ui.selectedDayId = d;
  if (v === "map") {
    const r = params.get("region");
    if (r && REGION_VIEWS[r]) ui.map.region = r;
    if (d && DAYS.some((x) => x.id === d)) ui.map.dayId = d;
  }
  if (v === "restaurants") {
    for (const k of ["city", "date", "channel", "snapshot", "progress", "q"]) {
      if (params.has(k)) ui.restFilter[k] = params.get(k) || (k === "q" ? "" : "all");
    }
  }
  const targetRoom = isValidRoomId(hashRoom) ? hashRoom : getSavedRoomId();
  if (targetRoom) {
    cloudSync.connect(targetRoom, () => state);
  }
}

function syncViewHash() {
  if (window.location.hash.startsWith("#plan=")) return;
  const params = new URLSearchParams();
  const roomId = cloudSync.getRoomId();
  if (roomId) params.set("room", roomId);
  params.set("view", ui.view);
  if (ui.view === "daily") params.set("day", ui.selectedDayId);
  if (ui.view === "map") {
    if (ui.map.region && ui.map.region !== "all") params.set("region", ui.map.region);
    if (ui.map.dayId && ui.map.dayId !== "all") params.set("day", ui.map.dayId);
  }
  if (ui.view === "restaurants") {
    for (const [k, v] of Object.entries(ui.restFilter)) {
      if (v && v !== "all") params.set(k, v);
    }
  }
  history.replaceState(null, "", `#${params.toString()}`);
}

function snapshotClass(snap) {
  if (snap === "slots") return "act";
  if (snap === "closed" || snap === "full") return "stop";
  if (snap === "captcha" || snap === "inquiry") return "wait";
  if (snap === "walkin") return "ok";
  return "";
}

function snapshotLabelPrefix(snap) {
  const map = {
    slots: "可線上訂",
    full: "實測已滿",
    closed: "實測休業",
    inquiry: "無線上系統（非客滿，須查位）",
    captcha: "需過驗證",
    walkin: "現場入座",
  };
  return map[snap] || "待確認";
}

function channelLabel(ch) {
  const map = {
    online: "線上系統",
    online_full: "線上已滿（改電話／現場）",
    manual: "無線上系統（僅電話／Email）",
    walkin: "現場入座",
    captcha: "線上（需 ALTCHA）",
    none: "無法原站預訂",
  };
  return map[ch] || ch;
}

function renderLoungeBadge(opt) {
  return opt?.hiltonLounge ? `<span class="badge-lounge">★ 希爾頓行政酒廊</span>` : "";
}

function renderWaterBadge(waterType) {
  if (!waterType) return "";
  const map = {
    geothermal: { cls: "ok", label: "真天然地熱溫泉" },
    cold_mineral_heated: { cls: "wait", label: "高山冷礦泉加熱" },
    mixed_geothermal: { cls: "wait", label: "後1n真地熱溫泉／前2n加熱泳池" },
    heated_pool: { cls: "stop", label: "一般加熱泳池（非溫泉）" },
  };
  const m = map[waterType];
  return m ? `<span class="badge-snap ${m.cls}">${m.label}</span>` : "";
}

function waterShortText(waterType) {
  const map = {
    geothermal: "真天然地熱溫泉",
    cold_mineral_heated: "高山冷礦泉加熱",
    mixed_geothermal: "後1n真地熱／前2n加熱池",
    heated_pool: "一般加熱泳池（非溫泉）",
  };
  return map[waterType] || "";
}

function renderProgressSelect(itemId, currentStatus, extraAttrs = "") {
  const options = Object.entries(PROGRESS_META)
    .map(
      ([k, m]) =>
        `<option value="${k}" ${currentStatus === k ? "selected" : ""}>${m.sym} ${m.label}</option>`
    )
    .join("");
  return `<select class="status-select" data-prog-id="${esc(itemId)}" ${extraAttrs} aria-label="更新訂位進度">${options}</select>`;
}

function renderProgressPill(itemId) {
  const st = state.bookingStatus[itemId]?.status || "none";
  const m = getProgressMeta(st);
  return `<span class="badge-prog ${m.cls}">${m.sym} ${m.label}</span>`;
}

function renderRouteRibbon(evalResult) {
  const cells = DAYS.map((day, idx) => {
    const prevDay = DAYS[idx - 1];
    const fromColor = prevDay ? CITY_META[prevDay.cityId].colorVar : "var(--bg)";
    const toColor = CITY_META[day.cityId].colorVar;
    const isSwitchDay =
      day.date === "2026-12-26" ||
      day.date === "2026-12-28" ||
      day.date === "2026-12-30" ||
      day.date === "2027-01-03";

    const bgStyle =
      day.date === "2026-12-23"
        ? "background: var(--bg);"
        : isSwitchDay
          ? `background: linear-gradient(105deg, ${fromColor} 50%, ${toColor} 50%);`
          : `background: ${toColor};`;

    const isSelected = ui.view === "daily" && ui.selectedDayId === day.id;
    const isToday = day.date === europeToday;

    // 記號：住宿 ■、晚餐 ●、選配／主題 ◆
    let hotelMark = "";
    if (day.hotelSegId) {
      const hSt = state.bookingStatus[`hotel_${day.hotelSegId}`]?.status || "none";
      hotelMark = hSt === "booked" ? "■" : "□";
    }
    let dinnerMark = "";
    const dId = state.meals[day.id]?.dinner;
    if (dId) {
      const dSt = state.bookingStatus[`rest_${dId}`]?.status || "none";
      dinnerMark = dSt === "booked" ? "●" : "○";
    }
    const hasSpecial = [...day.core, ...day.optional].some(
      (a) => state.activities[a.id] && (a.undergroundId || a.morandiOrder || a.category === "溫泉")
    );
    const themeMark = hasSpecial ? "◆" : "";

    // 12/28–01/03 下方交通軌
    const showTrack = day.date >= "2026-12-28" && day.date <= "2027-01-03";
    const tMode = TRANSPORT_MODES.find((t) => t.id === state.transport) || TRANSPORT_MODES[0];
    const trackHtml = showTrack ? `<span class="ribbon-track ${tMode.trackStyle}" aria-hidden="true"></span>` : "";

    const decisionBadge =
      day.date === "2026-12-27" && state.transport === "undecided_1227"
        ? `<span class="ribbon-decision-dot">決策</span>`
        : "";

    const cityLabel =
      idx === 0
        ? "台北出發"
        : day.date === "2027-01-06"
          ? "返台"
          : CITY_META[day.cityId].short || CITY_META[day.cityId].label;

    return `
      <button type="button" class="ribbon-cell ${isSelected ? "is-selected" : ""} ${isToday ? "is-today" : ""}"
        style="${bgStyle}" data-jump-day="${day.id}" title="${esc(day.date + "（" + day.weekday + "）" + day.cityLabel)}">
        <span class="ribbon-date">${day.date.slice(5).replace("-", "/")}</span>
        <span class="ribbon-city">${esc(cityLabel)}</span>
        ${decisionBadge}
        <span class="ribbon-marks" aria-hidden="true">${hotelMark}${dinnerMark}${themeMark}</span>
        ${trackHtml}
      </button>`;
  }).join("");

  els.routeRibbon.innerHTML = cells;
  const curDay = DAYS.find((d) => d.id === ui.selectedDayId) || DAYS[1];
  const tMode = TRANSPORT_MODES.find((t) => t.id === state.transport) || TRANSPORT_MODES[0];
  els.ribbonMobileLabel.textContent = `15 日路線走廊｜目前：${curDay.date.slice(5).replace("-", "/")} ${curDay.cityLabel}`;
  els.transportBadgeText.textContent = `中段交通：${tMode.shortLabel}｜住宿小計 ${fmtEuro(evalResult.hotelTotals.totalPrice)}${evalResult.hotelTotals.unknownPriceNights ? `＋${evalResult.hotelTotals.unknownPriceNights}晚待確認` : ""}`;
}

function renderKpiBar(evalResult) {
  const { hotelTotals, collectedMugs, totalCatalogMugs, selectedUgCount, totalUgCount, selectedMorandiCount, totalMorandiCount, conflicts } = evalResult;
  const openTodos = countOpenTodos(TODO_ITEMS, state.bookingStatus);

  els.kpiBar.innerHTML = `
    <div class="kpi-chip">
      <span class="kpi-label">預估飯店（13 晚）</span>
      <span class="kpi-val">${fmtEuro(hotelTotals.totalPrice)}</span>
      <span class="kpi-sub">${hotelTotals.unknownPriceNights ? `不含 ${hotelTotals.unknownPriceNights} 晚待確認房價｜` : ""}未扣 GHA D$｜換宿 ${hotelTotals.switches} 次</span>
    </div>
    <div class="kpi-chip">
      <span class="kpi-label">Hilton 鑽卡 / 萬豪 / GHA</span>
      <span class="kpi-val">${hotelTotals.hiltonNights} / ${hotelTotals.marriottNights} / ${hotelTotals.ghaNights} 晚</span>
      <span class="kpi-sub">酒廊 ${hotelTotals.loungeSegs || 0} 段 · FHR ${hotelTotals.fhrCount} · THC ${hotelTotals.thcCount || 0}</span>
    </div>
    <div class="kpi-chip">
      <span class="kpi-label">第三方 / 真天然地熱溫泉</span>
      <span class="kpi-val">${hotelTotals.thirdPartyNights} 晚 / ${hotelTotals.thermalNights} 晚</span>
      <span class="kpi-sub">合計 ${hotelTotals.hiltonNights + hotelTotals.marriottNights + hotelTotals.ghaNights + (hotelTotals.radissonNights || 0) + hotelTotals.thirdPartyNights} 晚${hotelTotals.radissonNights ? `（含 Radisson ${hotelTotals.radissonNights} 晚）` : ""}</span>
    </div>
    <div class="kpi-chip">
      <span class="kpi-label">聖誕陶瓷杯</span>
      <span class="kpi-val">已選 ${collectedMugs}</span>
      <span class="kpi-sub">共收錄 ${totalCatalogMugs} 款（手提防碎）</span>
    </div>
    <div class="kpi-chip">
      <span class="kpi-label">地下古蹟 / 莫蘭迪</span>
      <span class="kpi-val">${selectedUgCount}/${totalUgCount} · ${selectedMorandiCount}/${totalMorandiCount}</span>
      <span class="kpi-sub">${totalUgCount} 大地底 × 4 館年代線</span>
    </div>
    <div class="kpi-chip">
      <span class="kpi-label">待辦 / 提醒</span>
      <span class="kpi-val">${openTodos} 待處理 · ${conflicts.length} 提醒</span>
      <span class="kpi-sub">快照距今 ${snapshotAge} 天</span>
    </div>
  `;

  els.navCountTodos.textContent = `${openTodos} 待辦`;
  els.navCountRestaurants.textContent = `${RESTAURANTS.length} 筆`;
  els.navCountConflicts.textContent = `${conflicts.length} 提醒`;
}

function renderNavState() {
  document.querySelectorAll("[data-view]").forEach((btn) => {
    const active = btn.dataset.view === ui.view;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-current", active ? "page" : "false");
  });

  // 手機底欄條件式「P 車庫」按鈕：僅在 12/28–01/03 且非免自駕時顯示
  const curDay = DAYS.find((d) => d.id === ui.selectedDayId);
  const showZtlBtn =
    state.transport !== "no_drive" &&
    curDay &&
    curDay.date >= "2026-12-28" &&
    curDay.date <= "2027-01-03";
  els.btnMobileZtl.hidden = !showZtlBtn;
}

// ---------- VIEW 1: 待辦與訂位 ----------
function renderTodosView(evalResult) {
  const groups = ["all", "住宿", "票券", "餐廳", "交通"];
  const visible = TODO_ITEMS.filter((item) => {
    const st = state.bookingStatus[item.id]?.status || "none";
    if (ui.todoGroup !== "all" && item.group !== ui.todoGroup) return false;
    if (ui.todoFilter === "open") return st === "none" || st === "contacted";
    if (ui.todoFilter === "done") return st === "booked" || st === "not_needed" || st === "skipped";
    return true;
  });

  const groupCounts = { all: TODO_ITEMS.length };
  for (const it of TODO_ITEMS) groupCounts[it.group] = (groupCounts[it.group] || 0) + 1;

  const conflictHtml = evalResult.conflicts.length
    ? `<div class="alert-box ${evalResult.conflicts.some((c) => c.severity === "stop") ? "stop" : ""}">
        <strong>目前行程衝突與決策提醒（${evalResult.conflicts.length} 項）</strong>
        <ul>${evalResult.conflicts.map((c) => `<li>[${esc(c.scope)}] ${esc(c.message)}</li>`).join("")}</ul>
      </div>`
    : "";

  const rowsHtml = visible.length
    ? visible
        .map((item) => {
          const st = state.bookingStatus[item.id]?.status || "none";
          const linkBtn = item.url
            ? `<a class="btn btn-sm btn-act" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer" data-track-id="${esc(item.id)}" data-track-label="${esc(item.title)}" data-track-action="link">開啟 ${esc(item.linkLabel || "連結")} ↗</a>`
            : "";
          const dayHit = DAYS.find((d) => d.date === item.date);
          const dayJump = dayHit
            ? `<button type="button" class="btn btn-sm btn-outline" data-jump-day="${dayHit.id}">看 ${item.date.slice(5).replace("-", "/")} 行程</button>`
            : "";

          return `
            <article class="card">
              <div class="todo-row">
                <div>
                  <div class="card-title-row">
                    <h3 class="card-title">${esc(item.title)}</h3>
                  </div>
                  <p class="card-sub">${esc(item.detail)}</p>
                  <div class="card-meta">
                    <span class="tag">${esc(item.group)}</span>
                    <span class="tag">優先序：${esc(item.priority)}</span>
                    <span class="tag tabular">${esc(item.date)}</span>
                    ${renderProgressPill(item.id)}
                  </div>
                </div>
                <div class="todo-controls">
                  ${renderProgressSelect(item.id, st)}
                  <div class="flex-row">${linkBtn}${dayJump}</div>
                </div>
              </div>
            </article>`;
        })
        .join("")
    : `<div class="empty-state">目前篩選條件下無待辦項目。</div>`;

  // 若在「進行中／已完成」呈現精簡飯店訂位連動卡
  const hotelQuickCards = evalResult.hotelTotals.chosen
    .map(({ seg, opt }) => {
      const id = `hotel_${seg.id}`;
      const st = state.bookingStatus[id]?.status || "none";
      return `
        <div class="card">
          <div class="todo-row">
            <div>
              <div class="card-title">${esc(seg.label)}｜${esc(opt.name)}</div>
              <p class="card-sub tabular">${esc(seg.dates)}（${opt.nights} 晚）｜${fmtEuro(opt.totalPrice)}｜${esc(opt.breakfast)}</p>
            </div>
            <div class="todo-controls">
              ${renderProgressSelect(id, st)}
            </div>
          </div>
        </div>`;
    })
    .join("");

  return `
    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">待辦與訂位行動清單</h2>
        <span class="section-desc">行前預設頁｜點擊外連訂位後返回本頁，系統會詢問是否更新狀態</span>
      </div>
      ${conflictHtml}
      <div class="filter-bar" style="margin-top:12px;">
        <div class="filter-group">
          <label for="todoFilterSel">狀態檢視</label>
          <select id="todoFilterSel">
            <option value="open" ${ui.todoFilter === "open" ? "selected" : ""}>待處理（未訂／已寄信）</option>
            <option value="all" ${ui.todoFilter === "all" ? "selected" : ""}>全部項目（${TODO_ITEMS.length}）</option>
            <option value="done" ${ui.todoFilter === "done" ? "selected" : ""}>已終結（已訂妥／免訂／不去）</option>
          </select>
        </div>
        <div class="filter-group">
          <label for="todoGroupSel">分類</label>
          <select id="todoGroupSel">
            ${groups
              .map((g) => `<option value="${g}" ${ui.todoGroup === g ? "selected" : ""}>${g === "all" ? "全部分類" : g}（${groupCounts[g] || 0}）</option>`)
              .join("")}
          </select>
        </div>
        <div class="filter-group" style="flex:0 0 auto; min-width:auto;">
          <label>快捷</label>
          <button type="button" class="btn btn-outline" data-view-jump="restaurants">瀏覽 ${RESTAURANTS.length} 筆餐廳索引 →</button>
        </div>
      </div>
      ${rowsHtml}
    </section>

    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">目前選定之 5 段住宿訂位追蹤（13 晚）</h2>
        <button type="button" class="btn btn-sm btn-outline" data-view-jump="plan">更換飯店／範本 →</button>
      </div>
      ${hotelQuickCards}
    </section>
  `;
}

// ---------- VIEW 2: 每日行程 (Left 65% / Right 35% sticky rail) ----------
function renderDailyView(evalResult) {
  const day = DAYS.find((d) => d.id === ui.selectedDayId) || DAYS[1];
  const city = CITY_META[day.cityId];
  const dayStripHtml = DAYS.map(
    (d) => `
      <button type="button" class="day-pill ${d.id === day.id ? "is-active" : ""}" data-jump-day="${d.id}">
        <span class="dp-date">${d.date.slice(5).replace("-", "/")}（${d.weekday}）</span>
        <span class="dp-city">${esc(CITY_META[d.cityId].short || CITY_META[d.cityId].label)}</span>
      </button>`
  ).join("");

  const themePills = [
    ["all", "當日全部"],
    ["mug", `聖誕杯（已選 ${evalResult.collectedMugs} / ${evalResult.totalCatalogMugs}）`],
    ["underground", `地下古蹟（${evalResult.selectedUgCount}/${evalResult.totalUgCount}）`],
    ["morandi", `莫蘭迪四館（${evalResult.selectedMorandiCount}/4）`],
    ["thermal", "ZTL 車庫速查"],
  ]
    .map(
      ([k, label]) =>
        `<button type="button" class="pill-btn ${ui.dailyTheme === k ? "is-active" : ""}" data-daily-theme="${k}">${esc(label)}</button>`
    )
    .join("");

  // 跨日主題檢視パネル（不佔頂層導覽）
  if (ui.dailyTheme !== "all") {
    return `
      <div class="day-strip">${dayStripHtml}</div>
      <div class="theme-pills">${themePills}</div>
      ${renderThemePanel(evalResult)}
    `;
  }

  const renderActRow = (act, isCore) => {
    const checked = !!state.activities[act.id];
    const branchHtml = act.branchNote
      ? state.transport === "self_drive"
        ? `<p class="muted" style="margin-top:4px;"><strong>自駕分支：</strong>${esc(act.branchNote.self_drive)}</p>`
        : state.transport === "no_drive"
          ? `<p class="muted" style="margin-top:4px;"><strong>免自駕分支：</strong>${esc(act.branchNote.no_drive)}</p>`
          : `<div class="alert-box info" style="margin-top:6px;">
              <strong>12/27 未決，並列雙分支：</strong>
              <ul>
                <li>自駕：${esc(act.branchNote.self_drive)}</li>
                <li>免自駕：${esc(act.branchNote.no_drive)}</li>
              </ul>
            </div>`
      : "";

    const carWarn =
      act.requiresCar && state.transport === "no_drive"
        ? `<span class="badge-snap stop">需自駕</span>`
        : act.requiresCar
          ? `<span class="badge-snap wait">自駕限定</span>`
          : "";

    return `
      <div class="check-item ${checked ? "" : "is-dim"}">
        <input type="checkbox" id="chk_${esc(act.id)}" data-act-id="${esc(act.id)}" ${checked ? "checked" : ""} />
        <div class="check-body">
          <label for="chk_${esc(act.id)}" style="cursor:pointer; display:block;">
            <span class="check-time">${esc(act.time || "彈性")}</span>
            <span class="check-title">${esc(act.title)}</span>
          </label>
          ${act.desc ? `<p class="act-desc">${esc(act.desc)}</p>` : ""}
          <div class="card-meta">
            ${act.userAnchor ? `<span class="badge-anchor">★ 已鎖定必去</span>` : ""}
            <span class="tag">${isCore ? "核心" : "選配"}</span>
            <span class="tag">${esc(act.category)}</span>
            ${act.era ? `<span class="tag">${esc(act.era)}</span>` : ""}
            ${act.price ? `<span class="tag tabular">${esc(act.price)}</span>` : ""}
            ${renderWaterBadge(act.waterType)}
            ${carWarn}
          </div>
          ${branchHtml}
          <details class="card-details">
            <summary>開放規則與備註</summary>
            <p>${esc(act.bookingRule || "無特殊規定")}</p>
          </details>
        </div>
      </div>`;
  };

  // 當日飯店
  const hotelInfo = day.hotelSegId
    ? (() => {
        const seg = HOTEL_SEGMENTS.find((s) => s.id === day.hotelSegId);
        const opt = findHotelOption(day.hotelSegId, state.hotels[day.hotelSegId]);
        return { seg, opt };
      })()
    : null;

  // 當日餐廳選擇器（含規則即時檢查）
  const renderMealBox = (mealKey, title) => {
    const pickedId = state.meals[day.id]?.[mealKey] || "";
    const optionIds = new Set(mealKey === "lunch" ? day.lunchOptions : day.dinnerOptions);
    if (pickedId) optionIds.add(pickedId);
    // 也列出同城其他可考慮餐廳
    for (const r of RESTAURANTS) {
      if (r.cityId === day.cityId) optionIds.add(r.id);
    }

    const optsHtml = [`<option value="">— 尚未排定／自理 —</option>`];
    for (const rid of optionIds) {
      const r = findRestaurant(rid);
      if (!r) continue;
      const chk = checkRestaurantForSlot(r, day.date, mealKey);
      const mark = !chk.allowed ? "［⛔ " : chk.severity === "wait" ? "［⚠ " : "［✓ ";
      const suffix = !chk.allowed ? "不可用］" : chk.severity === "wait" ? "有條件］" : `${snapshotLabelPrefix(r.snapshot20261220)}］`;
      optsHtml.push(
        `<option value="${esc(r.id)}" ${pickedId === r.id ? "selected" : ""}>${mark}${suffix} ${esc(r.name)}</option>`
      );
    }

    const pickedRest = findRestaurant(pickedId);
    let detailHtml = "";
    if (pickedRest) {
      const chk = checkRestaurantForSlot(pickedRest, day.date, mealKey);
      const progId = `rest_${pickedRest.id}`;
      const st = state.bookingStatus[progId]?.status || "none";
      const slotNote = pickedRest.liveSlotsByDate?.[day.date]?.[mealKey] || pickedRest.snapshotLabel;
      const altLinks =
        !chk.allowed && chk.alternatives.length
          ? `<div style="margin-top:6px;">可改選同城通過規則之餐廳：${chk.alternatives
              .map(
                (a) =>
                  `<button type="button" class="btn btn-sm btn-outline" style="margin:2px 4px 0 0;" data-assign-meal="${day.id}|${mealKey}|${a.id}">${esc(a.name)}</button>`
              )
              .join("")}</div>`
          : "";

      const alertHtml =
        chk.severity === "stop" || chk.severity === "wait"
          ? `<div class="alert-box ${chk.severity === "stop" ? "stop" : ""}">${esc(chk.reason)}${altLinks}</div>`
          : "";

      detailHtml = `
        <div class="card-meta">
          <span class="badge-snap ${snapshotClass(pickedRest.snapshot20261220)}">${esc(snapshotLabelPrefix(pickedRest.snapshot20261220))}｜12/20</span>
          ${renderProgressPill(progId)}
        </div>
        <p class="muted" style="margin-top:6px;">${esc(slotNote)}</p>
        ${alertHtml}
        <div class="card-actions">
          ${renderProgressSelect(progId, st)}
          ${pickedRest.bookingUrl ? `<a class="btn btn-sm btn-act" href="${esc(pickedRest.bookingUrl)}" target="_blank" rel="noopener noreferrer" data-track-id="${esc(progId)}" data-track-label="${esc(pickedRest.name)}" data-track-action="link">訂位頁 ↗</a>` : ""}
          ${pickedRest.phone ? `<a class="btn btn-sm btn-outline" href="tel:${esc(pickedRest.phone.replace(/[^+\d]/g, ""))}" data-track-id="${esc(progId)}" data-track-label="${esc(pickedRest.name)}" data-track-action="tel">撥號</a>` : ""}
          ${pickedRest.email ? `<button type="button" class="btn btn-sm btn-outline" data-open-email="${esc(pickedRest.id)}|${day.date}|${mealKey}">訂位信</button>` : ""}
        </div>`;
    }

    return `
      <div class="meal-box">
        <div class="meal-head">
          <strong>${title}</strong>
          <button type="button" class="btn btn-sm btn-ghost" data-filter-rest-date="${day.date}" data-filter-rest-city="${day.cityId}">篩選當日餐廳 →</button>
        </div>
        <select class="meal-select" data-meal-slot="${day.id}|${mealKey}" aria-label="${day.date} ${title}">
          ${optsHtml.join("")}
        </select>
        ${detailHtml}
      </div>`;
  };

  // 當日聖誕杯
  const dayMugsHtml = day.mugIds.length
    ? `<div class="card">
        <h3 class="card-title" style="margin-bottom:8px;">當日可得聖誕馬克杯</h3>
        ${day.mugIds
          .map((mid) => {
            const m = MUGS.find((x) => x.id === mid);
            if (!m) return "";
            const checked = !!state.mugs[m.id];
            return `
              <div class="check-item">
                <input type="checkbox" id="mug_${esc(m.id)}" data-mug-id="${esc(m.id)}" ${checked ? "checked" : ""} />
                <div class="check-body">
                  <label for="mug_${esc(m.id)}" style="cursor:pointer;"><strong>${esc(m.name)}</strong>${m.requiresCar ? ` <span class="badge-snap wait">自駕選配</span>` : m.optional ? ` <span class="tag">支線選配</span>` : ""}</label>
                  <p class="muted">${esc(m.note)}</p>
                </div>
              </div>`;
          })
          .join("")}
      </div>`
    : "";

  const prevDay = DAYS[day.dayNum - 2];
  const nextDay = DAYS[day.dayNum];

  return `
    <div class="day-strip">${dayStripHtml}</div>
    <div class="theme-pills">${themePills}</div>

    <div class="daily-workbench">
      <div class="daily-main">
        <article class="card day-header-card" style="border-left-color:${city.colorVar};">
          <div class="day-header-grid">
            <div>
              <p class="eyebrow"><span class="latin tabular">${day.date}（${day.weekday}）</span> · Day ${day.dayNum} / 15</p>
              <h2 class="day-title">${esc(day.cityLabel)}</h2>
              <div class="day-meta">
                <span class="tag ${city.tagClass}">${esc(city.latin)}</span>
                <span class="tag tabular">日照／時間：${esc(day.daylight)}</span>
                ${day.date === europeToday ? `<span class="badge-prog booked">歐洲當地今日</span>` : ""}
              </div>
            </div>
            <div class="flex-row">
              ${prevDay ? `<button type="button" class="btn btn-sm btn-outline" data-jump-day="${prevDay.id}">← 前一日</button>` : ""}
              ${nextDay ? `<button type="button" class="btn btn-sm btn-outline" data-jump-day="${nextDay.id}">下一日 →</button>` : ""}
            </div>
          </div>
          ${day.alerts.length ? `<div class="alert-box"><ul>${day.alerts.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>` : ""}
        </article>

        ${day.date !== "2026-12-23"
          ? `<div class="card daily-map-card">
              <div class="daily-map-summary">
                <button type="button" class="daily-map-toggle" data-toggle-daily-mini-collapse aria-expanded="${ui.dailyMiniOpen}">
                  ${ui.dailyMiniOpen ? "▾" : "▸"} 本日地圖位置預覽（住宿・景點・餐廳）
                </button>
                <div class="daily-map-actions">
                  <label class="daily-mini-opt-label"><input type="checkbox" data-toggle-daily-mini-opt ${ui.dailyMiniShowOptional ? "checked" : ""} /> 含未勾選選配</label>
                  <button type="button" class="btn btn-sm btn-outline" data-open-map-day="${day.id}">放大至全螢幕地圖 ↗</button>
                </div>
              </div>
              ${ui.dailyMiniOpen ? `<div id="dailyMiniMap" class="daily-mini-map" aria-label="${esc(day.date)} 本日位置地圖"></div>` : ""}
            </div>`
          : ""}

        <section class="section-block" style="margin-top:16px;">
          <div class="section-head">
            <h3 class="section-title">核心行程（${day.core.length}）</h3>
            <span class="section-desc">可依體力與偏好自由勾選／取消</span>
          </div>
          ${day.core.map((a) => renderActRow(a, true)).join("")}
        </section>

        ${day.optional.length
          ? `<section class="section-block">
              <div class="section-head">
                <h3 class="section-title">可刪選配與雙模型升級（${day.optional.length}）</h3>
              </div>
              ${day.optional.map((a) => renderActRow(a, false)).join("")}
            </section>`
          : ""}

        <section class="section-block">
          <div class="section-head">
            <h3 class="section-title">個人備註（僅存本機，不含於分享連結）</h3>
          </div>
          <textarea class="note-area" id="dayNoteArea" data-note-day="${day.id}" placeholder="紀錄訂位代號、會合點或臨時想法（分享給旅伴時會自動排除）...">${esc(state.notes[day.id] || "")}</textarea>
        </section>
      </div>

      <aside class="daily-side" aria-label="當日住宿與餐飲操作欄">
        ${hotelInfo
          ? (() => {
              const { seg, opt } = hotelInfo;
              const tonight = opt.stays?.find((stay) => stay.date === day.date);
              const segProgId = `hotel_${seg.id}`;
              const segStatus = state.bookingStatus[segProgId]?.status || "none";
              const segChannel = state.hotelChannels?.[seg.id] === "third_party" ? "third_party" : "default";
              const availCls = (av) => (/售罄/.test(av || "") ? "stop" : /剩|需重查|需確認|限連住|僅積分/.test(av || "") ? "wait" : "ok");
              const selOptsHtml = seg.options
                .map(
                  (o) =>
                    `<option value="${esc(o.id)}" ${o.id === opt.id ? "selected" : ""}>[${fmtEuro(o.pricePerNight)}/晚｜${esc(o.program)}${o.hiltonLounge ? "｜★行政酒廊" : ""}${o.fhr ? "｜FHR" : o.thc ? "｜THC" : ""}${o.waterType ? `｜${waterShortText(o.waterType)}` : ""}｜${esc(o.availability || "12/22 有房")}] ${esc(o.name)}</option>`
                )
                .join("");
              const listHtml = seg.options
                .map((o) => {
                  const isSel = o.id === opt.id;
                  return `
                    <button type="button" class="daily-hotel-item ${isSel ? "is-selected" : ""}" data-select-hotel="${seg.id}|${o.id}">
                      <div class="daily-hotel-row">
                        <strong style="font-size:0.86rem;">${isSel ? "● " : "○ "}${esc(o.name)}</strong>
                        <span class="hotel-price" style="font-size:0.84rem;">${fmtEuro(o.pricePerNight)}/晚</span>
                      </div>
                      <div class="card-meta" style="margin-top:2px;">
                        <span class="tag">${esc(o.program)}</span>
                        <span class="tag tabular">共 ${fmtEuro(o.totalPrice)}</span>
                        <span class="badge-snap ${availCls(o.availability)}">${esc(o.availability || "12/18 實測有房")}</span>
                        ${renderWaterBadge(o.waterType)}
                        ${renderLoungeBadge(o)}
                        ${o.fhr ? `<span class="tag">Amex FHR</span>` : ""}${o.thc ? `<span class="tag">Amex THC</span>` : ""}
                      </div>
                      <span class="muted" style="font-size:0.77rem;">${esc(o.city)} · ${esc(o.breakfast)}</span>
                    </button>`;
                })
                .join("");

              return `
                <div class="card">
                  <div class="meal-head">
                    <strong>${tonight ? `今晚住宿：${esc(tonight.name)}` : `今晚住宿（${esc(seg.dates)}，${seg.nights} 晚）`}</strong>
                    <button type="button" class="btn btn-sm btn-ghost" data-view-jump="plan">方案頁全覽 →</button>
                  </div>
                  ${tonight ? `<p class="muted">${esc(tonight.address)}｜<a href="${esc(tonight.url)}" target="_blank" rel="noopener noreferrer">飯店官網</a></p>` : ""}
                  ${day.date >= "2026-12-30" && day.date <= "2027-01-05" && segStatus !== "booked" ? `<p class="muted">住宿尚未安排，下列為比價候選。</p>` : ""}
                  <p class="muted" style="margin-bottom:6px;">本晚區段共 <strong>${seg.options.length}</strong> 間收錄飯店（含 12/28 最新空房查核），可直接切換：</p>
                  <select class="meal-select" data-daily-hotel-select="${seg.id}" aria-label="${day.date} 今晚住宿選擇">
                    ${selOptsHtml}
                  </select>
                  <div class="card-meta" style="margin-top:8px;">
                    <span class="tag tabular">${fmtEuro(opt.pricePerNight)}/晚（共 ${fmtEuro(opt.totalPrice)}）</span>
                    <span class="badge-snap ${availCls(opt.availability)}">${esc(opt.availability || "12/18 實測有房")}</span>
                    ${opt.hiltonNights ? `<span class="tag">Hilton ${opt.hiltonNights}n</span>` : ""}
                    ${opt.marriottNights ? `<span class="tag">萬豪 ${opt.marriottNights}n</span>` : ""}
                    ${opt.ghaNights ? `<span class="tag">GHA ${opt.ghaNights}n</span>` : ""}
                    ${opt.radissonNights ? `<span class="tag">Radisson ${opt.radissonNights}n</span>` : ""}
                    ${opt.thirdPartyNights ? `<span class="tag">第三方 ${opt.thirdPartyNights}n</span>` : ""}
                    ${renderWaterBadge(opt.waterType)}
                    ${renderLoungeBadge(opt)}
                    ${opt.fhr ? `<span class="tag">Amex FHR</span>` : ""}${opt.thc ? `<span class="tag">Amex THC</span>` : ""}
                    ${renderProgressPill(segProgId)}
                  </div>
                  <p class="muted" style="margin-top:6px;">${esc(opt.priceNote)}</p>
                  <p class="muted" style="margin-top:2px;"><strong>餐食：</strong>${esc(opt.breakfast)}</p>
                  ${opt.loungeNote ? `<p class="lounge-line" style="margin-top:2px;"><strong>行政酒廊：</strong>${esc(opt.loungeNote)}</p>` : ""}
                  <div class="card-actions">
                    <select class="status-select" data-hotel-channel="${seg.id}" aria-label="${esc(seg.label)} 訂房管道">
                      <option value="default" ${segChannel === "default" ? "selected" : ""}>管道：依飯店預設</option>
                      <option value="third_party" ${segChannel === "third_party" ? "selected" : ""}>管道：改計第三方 OTA</option>
                    </select>
                    ${renderProgressSelect(segProgId, segStatus)}
                    <button type="button" class="btn btn-sm btn-outline" data-focus-map-entity="hotel|${esc(seg.id)}|${esc(opt.id)}|${esc(seg.cityId)}">在地圖看</button>
                  </div>
                  <details class="card-details">
                    <summary>升等、停車／ZTL 與訂房備註</summary>
                    <p><strong>升等／特色：</strong>${esc(opt.upgrades)}</p>
                    <p><strong>ZTL／交通：</strong>${esc(opt.ztlNote)}</p>
                    <p><strong>備註：</strong>${esc(opt.bookingNote)}</p>
                  </details>
                  <details class="card-details">
                    <summary>展開本段全部 ${seg.options.length} 間收錄飯店（點擊切換）</summary>
                    <div class="daily-hotel-list">${listHtml}</div>
                    ${seg.soldOutNote ? `<p class="muted" style="margin-top:8px; font-size:0.78rem;">${esc(seg.soldOutNote)}</p>` : ""}
                  </details>
                </div>`;
            })()
          : `<div class="card"><p class="muted">當日無地面住宿（機上／返台）。</p></div>`}

        <div class="card">
          <h3 class="card-title" style="margin-bottom:8px;">當日午晚餐選擇與規則檢查</h3>
          ${renderMealBox("lunch", "午餐")}
          ${renderMealBox("dinner", "晚餐")}
        </div>

        ${dayMugsHtml}
      </aside>
    </div>
  `;
}

function renderThemePanel(evalResult) {
  if (ui.dailyTheme === "mug") {
    return `
      <section class="section-block">
        <div class="section-head">
          <h2 class="section-title">聖誕陶瓷馬克杯收集清單（已選 ${evalResult.collectedMugs} / 共收錄 ${evalResult.totalCatalogMugs} 款）</h2>
          <span class="section-desc">ANA SFC 每人 +1 件託運額度：厚大衣全託運，陶瓷杯（含金屬釉杯）全數手提上機防碎</span>
        </div>
        <div class="grid-2">
          ${MUGS.map((m) => {
            const checked = !!state.mugs[m.id];
            const city = CITY_META[m.cityId];
            return `
              <div class="check-item ${checked ? "" : "is-dim"}">
                <input type="checkbox" id="tmug_${esc(m.id)}" data-mug-id="${esc(m.id)}" ${checked ? "checked" : ""} />
                <div class="check-body">
                  <label for="tmug_${esc(m.id)}" style="cursor:pointer;"><strong>${esc(m.name)}</strong></label>
                  <div class="card-meta">
                    <span class="tag ${city.tagClass}">${esc(m.city)}</span>
                    <span class="tag tabular">${esc(m.date)}</span>
                    ${m.requiresCar ? `<span class="badge-snap wait">自駕選配</span>` : m.optional ? `<span class="tag">支線選配</span>` : ""}
                  </div>
                  <p class="muted" style="margin-top:4px;">${esc(m.note)}</p>
                </div>
              </div>`;
          }).join("")}
        </div>
      </section>`;
  }

  if (ui.dailyTheme === "underground") {
    return `
      <section class="section-block">
        <div class="section-head">
          <h2 class="section-title">${evalResult.totalUgCount} 大地下城・墓穴・銀礦・岩洞清單（已排入 ${evalResult.selectedUgCount}/${evalResult.totalUgCount}）</h2>
          <span class="section-desc">點擊日期按鈕可直接跳往該日行程勾選或取消</span>
        </div>
        <div class="grid-2">
          ${UNDERGROUND_SITES.map((u) => {
            const active = evalResult.selectedUgIds.has(u.id);
            const dayHit = DAYS.find((d) => d.date === u.dateHint);
            return `
              <article class="card ${active ? "is-selected" : ""}">
                <div class="card-title-row">
                  <h3 class="card-title">${u.num}. ${esc(u.name)}</h3>
                  <span class="badge-prog ${active ? "booked" : "none"}">${active ? "● 已排入" : "○ 未排入"}</span>
                </div>
                <div class="card-meta">
                  <span class="tag">${esc(u.region)}</span>
                  <span class="tag">${esc(u.era)}</span>
                  <span class="tag tabular">${esc(u.hours)}</span>
                </div>
                <p class="card-sub" style="margin-top:6px;">${esc(u.detail)}</p>
                ${dayHit ? `<div class="card-actions"><button type="button" class="btn btn-sm btn-outline" data-jump-day="${dayHit.id}">前往 ${u.dateHint.slice(5).replace("-", "/")} 調整</button></div>` : ""}
              </article>`;
          }).join("")}
        </div>
      </section>`;
  }

  if (ui.dailyTheme === "morandi") {
    return `
      <section class="section-block">
        <div class="section-head">
          <h2 class="section-title">莫蘭迪米蘭四館年代演進策展順序（已排入 ${evalResult.selectedMorandiCount}/4）</h2>
          <span class="section-desc">依創作年代對照觀看：形而上 → 過渡 → 風景量體 → 極簡灰階</span>
        </div>
        <div class="grid-2">
          ${MORANDI_STOPS.map((m) => {
            const active = evalResult.selectedMorandi.has(m.order);
            const dayHit = DAYS.find((d) => d.date === m.date);
            return `
              <article class="card ${active ? "is-selected" : ""}">
                <div class="card-title-row">
                  <h3 class="card-title">#${m.order}｜${esc(m.name)}</h3>
                  <span class="badge-prog ${active ? "booked" : "none"}">${active ? "● 已排入" : "○ 未排入"}</span>
                </div>
                <div class="card-meta">
                  <span class="tag city-5">${esc(m.era)}</span>
                  <span class="tag tabular">${esc(m.date)}</span>
                </div>
                <p class="card-sub" style="margin-top:6px;"><strong>看點：</strong>${esc(m.work)}</p>
                <p class="muted" style="margin-top:4px;">${esc(m.note)}</p>
                ${dayHit ? `<div class="card-actions"><button type="button" class="btn btn-sm btn-outline" data-jump-day="${dayHit.id}">前往 ${m.date.slice(5).replace("-", "/")} 調整</button></div>` : ""}
              </article>`;
          }).join("")}
        </div>
      </section>`;
  }

  // ZTL 車庫速查
  return `
    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">ZTL 外圍 0–6 分鐘車庫與白名單三步驟</h2>
        <span class="section-desc">目前交通模式：${esc((TRANSPORT_MODES.find((t) => t.id === state.transport) || TRANSPORT_MODES[0]).label)}</span>
      </div>
      <div class="card" style="margin-bottom:12px;">
        <h3 class="card-title">入住 ZTL 內飯店（合法開入免走遠路）三步驟</h3>
        <ol style="margin:6px 0 0; padding-left:20px; font-size:0.9rem;">
          <li>訂房後寫信預約車位並索取建議進城路線（勿盲跟導航小巷）。</li>
          <li>取車取得車牌（Targa）當下拍照傳給飯店預先登錄。</li>
          <li>櫃檯報到時再次確認已寫入市政白名單，收據與確認信拍照留存 1 年。</li>
        </ol>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>城市</th><th>ZTL 外圍車庫</th><th>步行時間</th><th>對應景點／用途</th></tr></thead>
          <tbody>
            ${ZTL_GARAGES.map(
              (g) => `<tr><td><strong>${esc(g.city)}</strong></td><td class="latin">${esc(g.garage)}</td><td>${esc(g.walk)}</td><td>${esc(g.target)}</td></tr>`
            ).join("")}
          </tbody>
        </table>
      </div>
    </section>`;
}

// ---------- VIEW 3: 餐廳索引 (25 筆正本) ----------
function renderRestaurantsView() {
  const f = ui.restFilter;
  const cities = [["all", "全部城市"], ...Object.values(CITY_META).map((c) => [c.id, c.label])];
  const datesSet = new Set();
  RESTAURANTS.forEach((r) => r.targetDates.forEach((d) => datesSet.add(d)));
  const allDates = Array.from(datesSet).sort();

  const filtered = RESTAURANTS.filter((r) => {
    if (f.city !== "all" && r.cityId !== f.city) return false;
    if (f.date !== "all" && !r.targetDates.includes(f.date)) return false;
    if (f.channel !== "all" && r.channel !== f.channel) return false;
    if (f.snapshot !== "all" && r.snapshot20261220 !== f.snapshot) return false;
    const st = state.bookingStatus[`rest_${r.id}`]?.status || "none";
    if (f.progress !== "all" && st !== f.progress) return false;
    if (f.q.trim()) {
      const hay = `${r.name} ${r.city} ${r.category} ${r.spaceFeature} ${r.signatureDish} ${r.correction}`.toLowerCase();
      if (!hay.includes(f.q.trim().toLowerCase())) return false;
    }
    return true;
  });

  // 查詢各餐廳目前被排在哪些日子的午/晚餐
  const scheduledMap = {};
  for (const day of DAYS) {
    for (const meal of ["lunch", "dinner"]) {
      const rid = state.meals[day.id]?.[meal];
      if (!rid) continue;
      if (!scheduledMap[rid]) scheduledMap[rid] = [];
      scheduledMap[rid].push({ day, meal });
    }
  }

  const cardsHtml = filtered.length
    ? filtered
        .map((r) => {
          const progId = `rest_${r.id}`;
          const st = state.bookingStatus[progId]?.status || "none";
          const scheduled = scheduledMap[r.id] || [];
          const scheduledBadges = scheduled
            .map(
              (s) =>
                `<button type="button" class="btn btn-sm btn-outline" data-jump-day="${s.day.id}">已排 ${s.day.date.slice(5).replace("-", "/")} ${s.meal === "lunch" ? "午" : "晚"}</button>`
            )
            .join("");

          const slotSummary = Object.entries(r.liveSlotsByDate || {})
            .map(([d, obj]) => {
              const parts = [];
              if (obj.lunch) parts.push(`午：${obj.lunch}`);
              if (obj.dinner) parts.push(`晚：${obj.dinner}`);
              return `<li><strong class="tabular">${d.slice(5).replace("-", "/")}</strong>｜${esc(parts.join("；"))}</li>`;
            })
            .join("");

          const firstDate = f.date !== "all" && r.targetDates.includes(f.date) ? f.date : r.targetDates[0];
          const firstMeal = r.meals.includes("dinner") ? "dinner" : "lunch";

          return `
            <article class="card ${r.rules?.wholeTripUnavailable ? "is-blocked" : ""}">
              <div class="card-title-row">
                <div>
                  <h3 class="card-title">${esc(r.name)}</h3>
                  <p class="card-sub">${esc(r.city)} · ${esc(r.category)}｜${esc(r.spaceFeature)}</p>
                </div>
                <div class="flex-row">
                  <span class="badge-snap ${snapshotClass(r.snapshot20261220)}">${esc(snapshotLabelPrefix(r.snapshot20261220))}｜12/20 實測</span>
                  ${renderProgressPill(progId)}
                </div>
              </div>

              <div class="card-meta">
                <span class="tag">${esc(channelLabel(r.channel))}</span>
                <span class="tag tabular">${esc(r.targetDates.map((d) => d.slice(5).replace("-", "/")).join("、"))}</span>
                ${r.correction ? `<span class="badge-snap ${r.rules?.wholeTripUnavailable ? "stop" : "wait"}">${esc(r.correction)}</span>` : ""}
              </div>

              <div class="card-actions">
                ${renderProgressSelect(progId, st)}
                ${r.bookingUrl ? `<a class="btn btn-sm btn-act" href="${esc(r.bookingUrl)}" target="_blank" rel="noopener noreferrer" data-track-id="${esc(progId)}" data-track-label="${esc(r.name)}" data-track-action="link">${r.channel === "captcha" ? "訂位頁（需勾驗證）↗" : "訂位／官網 ↗"}</a>` : ""}
                ${r.menuPdfUrl ? `<a class="btn btn-sm btn-outline" href="${esc(r.menuPdfUrl)}" target="_blank" rel="noopener noreferrer">跨年菜單 PDF ↗</a>` : ""}
                ${r.phone ? `<a class="btn btn-sm btn-outline" href="tel:${esc(r.phone.replace(/[^+\d]/g, ""))}" data-track-id="${esc(progId)}" data-track-label="${esc(r.name)}" data-track-action="tel">${esc(r.phone)}</a>` : ""}
                ${r.email ? `<button type="button" class="btn btn-sm btn-outline" data-open-email="${esc(r.id)}|${firstDate}|${firstMeal}">複製${r.lang === "de" ? "德文" : "義文"}訂位信</button>` : ""}
                <button type="button" class="btn btn-sm btn-outline" data-focus-map-entity="rest|${esc(r.id)}|${esc(r.cityId)}">在地圖看</button>
                ${scheduledBadges}
              </div>

              <details class="card-details">
                <summary>展開實測時段、招牌菜與價格／規則</summary>
                <p><strong>招牌菜：</strong>${esc(r.signatureDish)}</p>
                <p><strong>價位與規定：</strong>${esc(r.priceRule)}</p>
                ${r.address ? `<p><strong>地址：</strong>${esc(r.address)}</p>` : ""}
                ${slotSummary ? `<ul>${slotSummary}</ul>` : `<p class="muted">目標日無線上可選時段。</p>`}
              </details>
            </article>`;
        })
        .join("")
    : `<div class="empty-state">找不到符合篩選條件的餐廳。</div>`;

  return `
    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">餐廳索引（顯示 ${filtered.length} / ${RESTAURANTS.length} 筆）</h2>
        <span class="section-desc">24 家目標餐廳（Schwarzreiter／Cracco 各拆兩館獨立追蹤規則）＋1 家同頁附帶發現＝共 ${RESTAURANTS.length} 筆卡片｜快照基準：2026-12-20</span>
      </div>

      <div class="filter-bar">
        <div class="filter-group">
          <label for="rfCity">城市</label>
          <select id="rfCity">${cities.map(([k, l]) => `<option value="${k}" ${f.city === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
        </div>
        <div class="filter-group">
          <label for="rfDate">目標日期</label>
          <select id="rfDate">
            <option value="all" ${f.date === "all" ? "selected" : ""}>全部日期</option>
            ${allDates.map((d) => `<option value="${d}" ${f.date === d ? "selected" : ""}>${d.slice(5).replace("-", "/")}</option>`).join("")}
          </select>
        </div>
        <div class="filter-group">
          <label for="rfChannel">訂位管道</label>
          <select id="rfChannel">
            <option value="all" ${f.channel === "all" ? "selected" : ""}>全部管道</option>
            <option value="online" ${f.channel === "online" ? "selected" : ""}>線上系統</option>
            <option value="online_full" ${f.channel === "online_full" ? "selected" : ""}>線上已滿（改電話／現場）</option>
            <option value="manual" ${f.channel === "manual" ? "selected" : ""}>無線上系統（僅電話／Email）</option>
            <option value="walkin" ${f.channel === "walkin" ? "selected" : ""}>現場入座</option>
            <option value="captcha" ${f.channel === "captcha" ? "selected" : ""}>需手動 ALTCHA</option>
            <option value="none" ${f.channel === "none" ? "selected" : ""}>原站無法訂</option>
          </select>
        </div>
        <div class="filter-group">
          <label for="rfSnap">12/20 實測狀態</label>
          <select id="rfSnap">
            <option value="all" ${f.snapshot === "all" ? "selected" : ""}>全部狀態</option>
            <option value="slots" ${f.snapshot === "slots" ? "selected" : ""}>可線上訂</option>
            <option value="inquiry" ${f.snapshot === "inquiry" ? "selected" : ""}>無線上系統（非客滿，須查位）</option>
            <option value="walkin" ${f.snapshot === "walkin" ? "selected" : ""}>現場入座</option>
            <option value="captcha" ${f.snapshot === "captcha" ? "selected" : ""}>需過驗證</option>
            <option value="full" ${f.snapshot === "full" ? "selected" : ""}>實測已滿</option>
            <option value="closed" ${f.snapshot === "closed" ? "selected" : ""}>實測休業</option>
          </select>
        </div>
        <div class="filter-group">
          <label for="rfProg">個人進度</label>
          <select id="rfProg">
            <option value="all" ${f.progress === "all" ? "selected" : ""}>全部進度</option>
            ${Object.entries(PROGRESS_META)
              .map(([k, m]) => `<option value="${k}" ${f.progress === k ? "selected" : ""}>${m.sym} ${m.label}</option>`)
              .join("")}
          </select>
        </div>
        <div class="filter-group">
          <label for="rfQ">關鍵字</label>
          <input type="search" id="rfQ" placeholder="酒窖、歌劇、米其林..." value="${esc(f.q)}" />
        </div>
      </div>

      ${cardsHtml}
    </section>
  `;
}

// ---------- VIEW 3B: 地圖總覽 (Interactive Leaflet Map) ----------
function renderMapView() {
  const { items, counts } = buildMapItems(state, ui.map);
  const regionBtns = Object.values(REGION_VIEWS)
    .map(
      (rv) =>
        `<button type="button" class="pill-btn ${ui.map.region === rv.id && ui.map.dayId === "all" ? "is-active" : ""}" data-map-region="${rv.id}">${esc(rv.label)}</button>`
    )
    .join("");

  const dayOpts = [
    `<option value="all" ${ui.map.dayId === "all" ? "selected" : ""}>全部日期（依分區顯示）</option>`,
    ...DAYS.filter((d) => d.date !== "2026-12-23").map(
      (d) =>
        `<option value="${d.id}" ${ui.map.dayId === d.id ? "selected" : ""}>${d.date.slice(5).replace("-", "/")}（${d.weekday}）${esc(CITY_META[d.cityId].short || CITY_META[d.cityId].label)}</option>`
    ),
  ].join("");

  const layerDefs = [
    ["selectedHotels", "已選飯店", counts.selectedHotels, "sw-hotel-sel"],
    ["candidateHotels", "全部候選飯店", counts.candidateHotels, "sw-hotel-cand"],
    ["checkedActs", "已排景點", counts.checkedActs, "sw-act"],
    ["optionalActs", "未勾選選配", counts.optionalActs, "sw-act-dim"],
    ["assignedRests", "已排餐廳", counts.assignedRests, "sw-rest"],
    ["allRests", "全部收錄餐廳", counts.allRests, "sw-rest-dim"],
    ["ztl", "ZTL 車庫", counts.ztl, "sw-ztl"],
  ];

  const layerPills = layerDefs
    .map(([k, label, cnt, swCls]) => {
      const active = !!ui.map.layers[k];
      return `<button type="button" class="pill-btn map-layer-pill ${active ? "is-active" : ""}" data-map-layer="${k}">
        <span class="map-swatch ${swCls}" aria-hidden="true"></span>${esc(label)}（${cnt}）
      </button>`;
    })
    .join("");

  const listHtml = items.length
    ? items
        .map(
          (it) => `
          <button type="button" class="map-list-item" data-map-focus="${esc(it.key)}">
            <div class="map-list-head">
              <span class="map-pin map-pin-sm ${esc(it.pinClass)}">${esc(it.pinText)}</span>
              <strong class="map-list-title">${esc(it.title)}</strong>
            </div>
            <span class="muted map-list-sub">${esc(it.subtitle)}</span>
            ${it.badges.length ? `<div class="card-meta" style="margin-top:3px;">${it.badges.slice(0, 3).map((b) => `<span class="tag">${esc(b)}</span>`).join("")}</div>` : ""}
          </button>`
        )
        .join("")
    : `<div class="empty-state" style="padding:18px;">目前篩選條件下無符合地點，請切換圖層或清空關鍵字。</div>`;

  return `
    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">全行程互動地圖總覽</h2>
        <span class="section-desc">涵蓋全部 ${Object.keys(HOTEL_OPTION_PLACES).length} 項住宿選項、${RESTAURANTS.length} 筆餐廳、歐洲實體景點與 ${ZTL_GARAGES.length} 處 ZTL／管制停車場｜點擊列表或標記可看詳情並一鍵開 Google Maps</span>
      </div>

      <div class="map-toolbar card">
        <div class="map-region-pills">${regionBtns}</div>
        <div class="map-controls-row">
          <div class="filter-group">
            <label for="mapDaySel">單日路線聚焦</label>
            <select id="mapDaySel">${dayOpts}</select>
          </div>
          <div class="filter-group">
            <label for="mapSearchInput">搜尋地名／飯店／餐廳</label>
            <input type="search" id="mapSearchInput" placeholder="輸入 Tivoli、莫蘭迪、Savini..." value="${esc(ui.map.q)}" />
          </div>
          <div class="filter-group" style="flex:0 0 auto; min-width:auto;">
            <label>底圖樣式</label>
            <button type="button" class="btn btn-outline" data-map-basemap>
              ${ui.map.basemap === "topo" ? "切換標準街道底圖" : "切換地形等高線底圖"}
            </button>
          </div>
        </div>
        <div class="map-layer-pills">${layerPills}</div>
      </div>

      <div class="map-workbench">
        <div class="map-stage">
          <div id="tripMapCanvas" class="trip-map-canvas" aria-label="德奧北義互動地圖"></div>
          <div class="map-legend">
            <span><span class="map-swatch sw-hotel-sel"></span> 已選飯店 (S1–S5)</span>
            <span><span class="map-swatch sw-hotel-cand"></span> 候選飯店（<strong>F</strong>＝FHR / <strong>T</strong>＝THC）</span>
            <span><span class="map-swatch sw-act"></span> 景點（<strong>莫</strong>莫蘭迪・<strong>地</strong>地下・<strong>泉</strong>溫泉・<strong>杯</strong>市集）</span>
            <span><span class="map-swatch sw-rest"></span> 餐廳</span>
            <span><span class="map-swatch sw-ztl"></span> ZTL 車庫</span>
          </div>
        </div>
        <aside class="map-side-panel card">
          <div class="meal-head" style="margin-bottom:8px;">
            <strong>目前顯示地點（${items.length}）</strong>
            <span class="muted" style="font-size:0.76rem;">點擊移至標記</span>
          </div>
          <div class="map-side-list">${listHtml}</div>
        </aside>
      </div>
    </section>
  `;
}

// ---------- VIEW 4: 行程方案 (範本 / 5 段住宿 / 交通 / 未選項目與取捨) ----------
function renderPlanView() {
  const presetsHtml = PRESETS.map((p) => {
    const isCur = state.presetId === p.id;
    let total = 0;
    let unknownNights = 0;
    let hilton = 0;
    let marriott = 0;
    let thermal = 0;
    let gha = 0;
    let thirdParty = 0;
    let fhr = 0;
    let thc = 0;
    let lounge = 0;
    for (const [segId, hid] of Object.entries(p.hotels)) {
      const opt = findHotelOption(segId, hid);
      if (opt) {
        total += opt.totalPrice || 0;
        if (opt.totalPrice == null) unknownNights += opt.nights;
        hilton += opt.hiltonNights;
        marriott += opt.marriottNights || 0;
        thermal += opt.thermalNights;
        gha += opt.ghaNights;
        thirdParty += opt.thirdPartyNights || 0;
        if (opt.fhr) fhr += 1;
        if (opt.thc) thc += 1;
        if (opt.hiltonLounge) lounge += 1;
      }
    }
    return `
      <article class="card preset-card ${isCur ? "is-selected" : ""}">
        <div>
          <h3 class="card-title">${esc(p.name)}</h3>
          <p class="card-sub" style="margin-top:4px;">${esc(p.summary)}</p>
          <div class="card-meta">
            <span class="tag tabular">${fmtEuro(total)}${unknownNights ? `＋${unknownNights}晚待確認` : ""}</span>
            <span class="tag">Hilton ${hilton} 晚</span>
            <span class="tag">萬豪 ${marriott} 晚</span>
            <span class="tag">GHA ${gha} 晚</span>
            <span class="tag">第三方 ${thirdParty} 晚</span>
            <span class="tag">真地熱溫泉 ${thermal} 晚</span>
            ${lounge > 0 ? `<span class="badge-lounge">★ 行政酒廊 ${lounge} 段</span>` : ""}
            ${fhr > 0 ? `<span class="tag">Amex FHR</span>` : ""}
            ${thc > 0 ? `<span class="tag">Amex THC</span>` : ""}
          </div>
        </div>
        <div class="card-actions">
          <button type="button" class="btn btn-sm ${isCur ? "btn-outline" : "btn-primary"}" data-preview-preset="${p.id}">
            ${isCur ? "重新套用此範本" : "預覽差異並套用"}
          </button>
        </div>
      </article>`;
  }).join("");

  const transportHtml = TRANSPORT_MODES.map((t) => {
    const active = state.transport === t.id;
    return `
      <button type="button" class="hotel-option ${active ? "is-selected" : ""}" data-select-transport="${t.id}">
        <span class="card-title">${active ? "● " : "○ "}${esc(t.label)}</span>
        <span class="muted">${esc(t.summary)}</span>
      </button>`;
  }).join("");

  const segsHtml = HOTEL_SEGMENTS.map((seg) => {
    const curHotelId = state.hotels[seg.id];
    const segStatus = state.bookingStatus[`hotel_${seg.id}`]?.status || "none";
    const segChannel = state.hotelChannels?.[seg.id] === "third_party" ? "third_party" : "default";
    const optsHtml = seg.options
      .map((opt) => {
        const selected = curHotelId === opt.id;
        return `
          <div class="hotel-option ${selected ? "is-selected" : ""} ${selected && segStatus === "booked" ? "is-locked" : ""}" role="button" tabindex="0" data-select-hotel="${seg.id}|${opt.id}">
            <div class="card-title-row" style="width:100%;">
              <strong style="font-size:0.93rem;">${selected ? "● " : "○ "}${esc(opt.name)}</strong>
              <span class="hotel-price">${fmtEuro(opt.totalPrice)}</span>
            </div>
            <span class="muted">${esc(opt.city)} · ${esc(opt.program)}</span>
            <div class="card-meta" style="margin-top:2px;">
              ${opt.hiltonNights ? `<span class="tag">Hilton ${opt.hiltonNights}n</span>` : ""}
              ${opt.marriottNights ? `<span class="tag">萬豪 ${opt.marriottNights}n</span>` : ""}
              ${opt.ghaNights ? `<span class="tag">GHA ${opt.ghaNights}n</span>` : ""}
              ${opt.radissonNights ? `<span class="tag">Radisson ${opt.radissonNights}n</span>` : ""}
              ${opt.thirdPartyNights ? `<span class="tag">第三方 ${opt.thirdPartyNights}n</span>` : ""}
              ${renderWaterBadge(opt.waterType)}
              ${renderLoungeBadge(opt)}
              ${opt.fhr ? `<span class="tag">Amex FHR</span>` : ""}${opt.thc ? `<span class="tag">Amex THC</span>` : ""}
              ${opt.availability ? `<span class="badge-snap ${/售罄/.test(opt.availability) ? "stop" : /剩|需重查|需確認|限連住|僅積分/.test(opt.availability) ? "wait" : "ok"}">${esc(opt.availability)}</span>` : ""}
            </div>
            ${opt.loungeNote ? `<span class="lounge-line">${esc(opt.loungeNote)}</span>` : ""}
            <div class="hotel-opt-foot">
              <span class="muted" style="font-size:0.78rem;">${esc(opt.breakfast)}</span>
              <button type="button" class="btn btn-sm btn-ghost map-inline-btn" data-focus-map-entity="hotel|${esc(seg.id)}|${esc(opt.id)}|${esc(seg.cityId)}">在地圖看</button>
            </div>
          </div>`;
      })
      .join("");

    return `
      <section class="section-block">
        <div class="section-head">
          <div>
            <h3 class="section-title">${esc(seg.label)}（${esc(seg.dates)}，${seg.nights} 晚｜${seg.options.length} 間選項）</h3>
            ${seg.soldOutNote ? `<p class="muted" style="font-size:0.78rem; margin-top:2px;">${esc(seg.soldOutNote)}</p>` : ""}
          </div>
          <div class="flex-row">
            <select class="status-select" data-hotel-channel="${seg.id}" aria-label="${esc(seg.label)} 訂房管道">
              <option value="default" ${segChannel === "default" ? "selected" : ""}>管道：依飯店預設</option>
              <option value="third_party" ${segChannel === "third_party" ? "selected" : ""}>管道：改計第三方 OTA</option>
            </select>
            ${renderProgressPill(`hotel_${seg.id}`)}
            ${renderProgressSelect(`hotel_${seg.id}`, segStatus)}
          </div>
        </div>
        <div class="hotel-seg-grid">${optsHtml}</div>
      </section>`;
  }).join("");

  const deferredHtml = `
    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">未選項目與取捨（${DEFERRED_ITEMS.length} 項，供未來行程參考）</h2>
        <span class="section-desc">以下均於 2026-12-18 至 2026-12-22 實查確認本趟冬休、售罄、封路或航班重疊</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>類別</th><th>地點／節目</th><th>本趟無法納入原因</th><th>下次建議季節與預訂時程</th></tr></thead>
          <tbody>
            ${DEFERRED_ITEMS.map(
              (it) => `<tr><td><span class="tag">${esc(it.cat)}</span></td><td><strong>${esc(it.name)}</strong></td><td>${esc(it.reason)}</td><td>${esc(it.next)}</td></tr>`
            ).join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;

  return `
    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">一鍵範本快選（${PRESETS.length} 組）</h2>
        <span class="section-desc">套用前顯示費用與 Hilton 晚數差異，並預設保護已標記「已訂妥」的住宿段</span>
      </div>
      <div class="grid-2">${presetsHtml}</div>
    </section>

    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">中段交通模式（12/28–01/02 三選一）</h2>
        <span class="section-desc">選「12/27 未決」時日頁會並列雙分支；選「免自駕」會提示需自駕之選配</span>
      </div>
      <div class="grid-3">${transportHtml}</div>
    </section>

    <section class="section-block">
      <div class="section-head">
        <h2 class="section-title">五段住宿自選（13 晚，查核基準 ${DATA_META.hotelCheckDate}）</h2>
        <button type="button" class="btn btn-sm btn-outline" id="btnResetDefault">重設為預設值</button>
      </div>
      ${segsHtml}
    </section>

    ${deferredHtml}
  `;
}

// ---------- Print Summary ----------
function renderPrintSummary(evalResult) {
  const hotelsRows = evalResult.hotelTotals.chosen
    .map(({ seg, opt }) => {
      const st = getProgressMeta(state.bookingStatus[`hotel_${seg.id}`]?.status).label;
      return `<tr><td>${esc(seg.dates)}</td><td>${esc(opt.name)}</td><td>${opt.nights}</td><td>${fmtEuro(opt.totalPrice)}</td><td>${st}</td><td>${esc(opt.ztlNote)}</td></tr>`;
    })
    .join("");

  const daysHtml = DAYS.map((day) => {
    const acts = [...day.core, ...day.optional].filter((a) => state.activities[a.id]);
    const lunch = findRestaurant(state.meals[day.id]?.lunch);
    const dinner = findRestaurant(state.meals[day.id]?.dinner);
    return `
      <div class="print-day">
        <strong>${day.date}（${day.weekday}）｜${esc(day.cityLabel)}</strong>
        <ul style="margin:4px 0 0; padding-left:18px;">
          ${acts.map((a) => `<li>${esc(a.time || "彈性")}｜${esc(a.title)}</li>`).join("")}
          ${lunch ? `<li>午餐：${esc(lunch.name)}${lunch.phone ? `（${esc(lunch.phone)}）` : ""}｜${esc(lunch.address || "")}</li>` : ""}
          ${dinner ? `<li>晚餐：${esc(dinner.name)}${dinner.phone ? `（${esc(dinner.phone)}）` : ""}｜${esc(dinner.address || "")}</li>` : ""}
        </ul>
      </div>`;
  }).join("");

  els.printSummary.innerHTML = `
    <h2 style="margin-bottom:6px;">住宿定案表（預估小計 ${fmtEuro(evalResult.hotelTotals.totalPrice)}${evalResult.hotelTotals.unknownPriceNights ? `＋${evalResult.hotelTotals.unknownPriceNights}晚待確認` : ""}，未扣 GHA D$｜Hilton ${evalResult.hotelTotals.hiltonNights} 晚｜萬豪 ${evalResult.hotelTotals.marriottNights} 晚｜GHA ${evalResult.hotelTotals.ghaNights} 晚${evalResult.hotelTotals.radissonNights ? `｜Radisson ${evalResult.hotelTotals.radissonNights} 晚` : ""}｜第三方 ${evalResult.hotelTotals.thirdPartyNights} 晚）</h2>
    <table class="print-table">
      <thead><tr><th>日期</th><th>飯店</th><th>晚數</th><th>價格</th><th>狀態</th><th>交通／ZTL</th></tr></thead>
      <tbody>${hotelsRows}</tbody>
    </table>
    <h2 style="margin:12px 0 6px;">15 日逐日行程與聯絡電話</h2>
    ${daysHtml}
  `;
}

// ---------- Modals ----------
function openModal(title, bodyHtml, footHtml = "") {
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = bodyHtml;
  els.modalFoot.innerHTML = footHtml;
  els.modalBackdrop.hidden = false;
  els.btnModalClose.focus();
}

function closeModal() {
  els.modalBackdrop.hidden = true;
}

function openPresetDiffModal(presetId) {
  const preset = PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  const diff = computePresetDiff(state, preset, findHotelOption);
  const changesHtml = diff.changes.length
    ? `<ul>${diff.changes
        .map(
          (c) =>
            `<li>${esc(c.segId.toUpperCase())}：${esc(c.curName)} → <strong>${esc(c.nextName)}</strong>（差額 ${c.delta == null ? "待確認" : `${c.delta >= 0 ? "+" : ""}${fmtEuro(c.delta)}`}）</li>`
        )
        .join("")}</ul>`
    : `<p class="muted">無未鎖定住宿需變更。</p>`;

  const protHtml = diff.protectedSegs.length
    ? `<div class="alert-box info"><strong>已保護「已訂妥」住宿段（不會被覆蓋）：</strong><ul>${diff.protectedSegs.map((p) => `<li>${esc(p.segId.toUpperCase())}：保留 ${esc(p.curName)}（略過 ${esc(p.nextName)}）</li>`).join("")}</ul></div>`
    : "";

  const transHtml = diff.transportChanged
    ? `<p style="margin-top:8px;"><strong>交通模式變更：</strong>${esc(state.transport)} → <strong>${esc(preset.transport)}</strong></p>`
    : "";

  openModal(
    `套用範本預覽｜${preset.name}`,
    `<p>${esc(preset.summary)}</p><hr class="divider"/><strong>住宿差異：</strong>${changesHtml}${protHtml}${transHtml}`,
    `<button type="button" class="btn btn-outline" id="mCancel">取消</button>
     <button type="button" class="btn btn-primary" id="mConfirmPreset">確認套用（可復原）</button>`
  );

  document.getElementById("mCancel").onclick = closeModal;
  document.getElementById("mConfirmPreset").onclick = () => {
    pushUndo(`套用範本「${preset.name}」`);
    for (const [segId, nextHotelId] of Object.entries(preset.hotels)) {
      if (state.bookingStatus[`hotel_${segId}`]?.status !== "booked") {
        state.hotels[segId] = nextHotelId;
        if (!state.hotelChannels) state.hotelChannels = {};
        state.hotelChannels[segId] = "default";
      }
    }
    state.transport = preset.transport;
    state.presetId = preset.id;
    commitState(null, { full: true });
    closeModal();
    renderAll();
    showToast(`已套用「${preset.name}」`);
  };
}

function openCollabModal() {
  const info = cloudSync.getStatus();
  const isConn = cloudSync.isConnected();
  const nick = cloudSync.getEditorName();
  const roomUrl = isConn ? getCollabShareUrl(info.roomId) : "";

  const bodyHtml = isConn
    ? `<p><strong>目前狀態：</strong>${info.status === "synced" ? "● 雲端即時共編中" : info.status === "error" ? `⚠ ${esc(info.error)}` : "◌ 連線／同步中"}${info.updatedAt ? `（最後同步：${esc(formatSyncTime(info.updatedAt))}${info.updatedBy ? ` · ${esc(info.updatedBy)}` : ""}）` : ""}</p>
       <p class="muted" style="margin-top:6px;">將下方專屬共編連結存到 LINE Keep／備忘錄或傳給旅伴；<strong>換手機、換電腦甚至 Safari 私密瀏覽</strong>，只要點這條連結都會即時雙向同步（打勾、飯店、餐廳、訂位狀態與筆記皆同步）。</p>
       <div class="code-block" style="margin-top:8px;">${esc(roomUrl)}</div>
       <div class="collab-row">
         <button type="button" class="btn btn-primary" id="mCopyCollabUrl">複製專屬共編連結</button>
       </div>
       <hr class="divider"/>
       <label for="mNickInput"><strong>我的顯示名稱（選填，方便分辨誰更新）</strong></label>
       <div class="collab-row">
         <input type="text" id="mNickInput" class="collab-input" maxlength="24" placeholder="例如：Brian、旅伴" value="${esc(nick)}" />
         <button type="button" class="btn btn-outline" id="mSaveNick">儲存名稱</button>
       </div>
       <hr class="divider"/>
       <label for="mJoinRoomInput"><strong>切換至其他共編房號</strong></label>
       <div class="collab-row">
         <input type="text" id="mJoinRoomInput" class="collab-input" placeholder="貼上 20 字元以上房號或完整共編連結" />
         <button type="button" class="btn btn-outline" id="mJoinRoomBtn">加入房間</button>
       </div>`
    : `<p>開啟雲端共編後，系統會產生一條私密共編連結（資料存於加密安全規則保護之 Firestore，公開網址無法窮舉）。所有打開該連結的手機與電腦（含私密瀏覽）皆可即時雙向共編。</p>
       <div class="collab-row" style="margin-top:12px;">
         <button type="button" class="btn btn-primary" id="mCreateRoomBtn">建立新共編房間（上傳目前畫面）</button>
       </div>
       <hr class="divider"/>
       <label for="mJoinRoomInput"><strong>或加入既有的共編房間</strong></label>
       <div class="collab-row">
         <input type="text" id="mJoinRoomInput" class="collab-input" placeholder="貼上房號（eu27_...）或完整共編連結" />
         <button type="button" class="btn btn-outline" id="mJoinRoomBtn">加入房間</button>
       </div>`;

  const footHtml = isConn
    ? `<button type="button" class="btn btn-outline" id="mLeaveRoom">切換回僅本機模式</button>
       <button type="button" class="btn btn-outline" id="mClose">關閉</button>`
    : `<button type="button" class="btn btn-outline" id="mClose">關閉</button>`;

  openModal("雲端即時共編設定", bodyHtml, footHtml);
  document.getElementById("mClose").onclick = closeModal;

  const parseRoomInput = (raw) => {
    const trimmed = String(raw || "").trim();
    const match = trimmed.match(/room=([A-Za-z0-9_-]{20,64})/);
    return match ? match[1] : trimmed;
  };

  const copyBtn = document.getElementById("mCopyCollabUrl");
  if (copyBtn) {
    copyBtn.onclick = () => copyText(roomUrl, "已複製專屬共編連結");
  }
  const saveNickBtn = document.getElementById("mSaveNick");
  if (saveNickBtn) {
    saveNickBtn.onclick = () => {
      const val = document.getElementById("mNickInput")?.value || "";
      cloudSync.setEditorName(val);
      showToast(val.trim() ? `顯示名稱已設為「${val.trim()}」` : "已清除顯示名稱");
    };
  }
  const createBtn = document.getElementById("mCreateRoomBtn");
  if (createBtn) {
    createBtn.onclick = async () => {
      const newId = generateRoomId();
      const ok = await cloudSync.connect(newId, () => state);
      if (ok) {
        syncViewHash();
        openCollabModal();
        showToast("已建立雲端共編房間，請複製連結保存");
      }
    };
  }
  const joinBtn = document.getElementById("mJoinRoomBtn");
  if (joinBtn) {
    joinBtn.onclick = async () => {
      const target = parseRoomInput(document.getElementById("mJoinRoomInput")?.value || "");
      if (!isValidRoomId(target)) {
        showToast("房號格式不正確，請貼上完整的 eu27_ 房號或共編連結");
        return;
      }
      const ok = await cloudSync.connect(target, () => state);
      if (ok) {
        syncViewHash();
        closeModal();
        showToast("已連線至雲端共編房間");
      }
    };
  }
  const leaveBtn = document.getElementById("mLeaveRoom");
  if (leaveBtn) {
    leaveBtn.onclick = () => {
      cloudSync.disconnect({ forgetSaved: true });
      syncViewHash();
      closeModal();
      showToast("已切回僅本機瀏覽器模式");
    };
  }
}

function openShareModal() {
  const encoded = encodeSharePayload(state);
  const url = `${window.location.origin}${window.location.pathname}#plan=${encoded}`;
  openModal(
    "旅伴分享連結（一次性快照）",
    `<p class="muted" style="margin-bottom:8px;">說明：此連結僅編碼「飯店、交通、勾選景點、餐廳與聖誕杯」之選項 ID，<strong>自動排除個人筆記與訂位狀態</strong>。純靜態網頁不具備自動同步，對方開啟時會先看到差異預覽再決定是否套用。</p>
     <div class="code-block">${esc(url)}</div>`,
    `<button type="button" class="btn btn-outline" id="mClose">關閉</button>
     <button type="button" class="btn btn-primary" id="mCopyUrl">複製分享連結</button>`
  );
  document.getElementById("mClose").onclick = closeModal;
  document.getElementById("mCopyUrl").onclick = () => copyText(url, "已複製旅伴分享連結");
}

function openShareImportModal(decoded) {
  let diffHotels = 0;
  const hotelLines = HOTEL_SEGMENTS.map((seg) => {
    const cur = findHotelOption(seg.id, state.hotels[seg.id]);
    const inc = findHotelOption(seg.id, decoded.hotels[seg.id]);
    if (cur?.id !== inc?.id) {
      diffHotels += 1;
      return `<li>${esc(seg.label)}：${esc(cur?.name)} → <strong>${esc(inc?.name)}</strong></li>`;
    }
    return "";
  })
    .filter(Boolean)
    .join("");

  openModal(
    "偵測到旅伴分享方案（差異預覽）",
    `<p>匯入前請確認差異；本機的「個人備註」與「訂位狀態」將完整保留不受覆蓋。</p>
     <hr class="divider"/>
     <p><strong>住宿變更段數：</strong>${diffHotels} 段</p>
     ${hotelLines ? `<ul>${hotelLines}</ul>` : `<p class="muted">五段住宿與本機相同。</p>`}
     <p style="margin-top:8px;"><strong>交通模式：</strong>${esc(decoded.transport)}</p>`,
    `<button type="button" class="btn btn-outline" id="mIgnoreShare">保留本機資料</button>
     <button type="button" class="btn btn-primary" id="mApplyShare">確認匯入分享選擇</button>`
  );

  document.getElementById("mIgnoreShare").onclick = () => {
    syncViewHash();
    closeModal();
  };
  document.getElementById("mApplyShare").onclick = () => {
    pushUndo("匯入旅伴分享方案");
    state.presetId = decoded.presetId;
    state.hotels = decoded.hotels;
    state.hotelChannels = decoded.hotelChannels || {};
    state.transport = decoded.transport;
    state.activities = decoded.activities;
    state.meals = decoded.meals;
    state.mugs = decoded.mugs;
    commitState(null, { full: true });
    syncViewHash();
    closeModal();
    renderAll();
    showToast("已匯入旅伴方案（保留個人備註）");
  };
}

function openInquiryEmailModal(restId, date, meal) {
  const rest = findRestaurant(restId);
  if (!rest) return;
  const mail = buildInquiryEmail(rest, date, meal);
  const mailto = `mailto:${encodeURIComponent(rest.email)}?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(mail.body)}`;

  openModal(
    `訂位信範本｜${rest.name}`,
    `<p class="muted" style="margin-bottom:8px;">${esc(mail.langLabel)}｜${esc(mail.note)}</p>
     <p style="margin-bottom:6px;"><strong>收件人：</strong>${esc(rest.email)}</p>
     <p style="margin-bottom:6px;"><strong>主旨：</strong>${esc(mail.subject)}</p>
     <div class="code-block">${esc(mail.body)}</div>
     <p class="muted" style="margin-top:8px;">寄出前請記得將 <code>[Ihr Name / Il vostro nome]</code> 與電話欄位替換為您的真實聯絡資訊。</p>`,
    `<button type="button" class="btn btn-outline" id="mCopyMail">複製內文</button>
     <a class="btn btn-primary" href="${esc(mailto)}" data-track-id="rest_${esc(rest.id)}" data-track-label="${esc(rest.name)}" data-track-action="mailto" id="mOpenMailto">開啟 Email 寄信</a>`
  );
  document.getElementById("mCopyMail").onclick = () => copyText(`${mail.subject}\n\n${mail.body}`, "已複製訂位信主旨與內文");
}

function openExportSummaryModal() {
  const evalResult = evaluateTrip(state);
  const md = buildMarkdownSummary(state, evalResult);
  openModal(
    "匯出／列印我的最終定案總表",
    `<p class="muted" style="margin-bottom:8px;">可直接複製 Markdown 貼進筆記，或點「列印／存 PDF」輸出乾淨排版（自動隱藏按鈕與篩選列）。</p>
     <div class="code-block">${esc(md)}</div>`,
    `<button type="button" class="btn btn-outline" id="mCopyMd">複製 Markdown</button>
     <button type="button" class="btn btn-primary" id="mPrint">列印／存 PDF</button>`
  );
  document.getElementById("mCopyMd").onclick = () => copyText(md, "已複製最終 Markdown 行程表");
  document.getElementById("mPrint").onclick = () => {
    closeModal();
    setTimeout(() => window.print(), 120);
  };
}

function openBackupModal() {
  openModal(
    "JSON 完整備份與還原",
    `<p class="muted" style="margin-bottom:10px;">此備份包含您的所有選項、個人訂位進度與本機備註，建議跨裝置前下載保存（localStorage 僅存在目前瀏覽器）。</p>
     <p>目前儲存鍵名：<code>eu2027_trip_planner_v1</code></p>`,
    `<button type="button" class="btn btn-outline" id="mImportJson">匯入 JSON 檔案</button>
     <button type="button" class="btn btn-primary" id="mDownloadJson">下載 JSON 備份</button>`
  );
  document.getElementById("mDownloadJson").onclick = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `eu-2027-trip-${getEuropeToday()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("已下載 JSON 備份");
  };
  document.getElementById("mImportJson").onclick = () => {
    closeModal();
    els.jsonFileInput.click();
  };
}

// ---------- 外連回頁即問 (visibilitychange) ----------
function showPendingReturnPrompt() {
  if (!ui.pendingReturn) return;
  const { itemId, label, action } = ui.pendingReturn;
  const actionZh = action === "mailto" ? "寄信" : action === "tel" ? "撥號" : "開啟訂位頁";
  els.returnBanner.innerHTML = `
    <span>剛才已為「<strong>${esc(label)}</strong>」${actionZh}，要更新進度嗎？</span>
    <div class="undo-actions">
      <button type="button" class="btn btn-sm btn-ok" data-ret-set="${esc(itemId)}|booked">● 已訂妥</button>
      <button type="button" class="btn btn-sm btn-outline" data-ret-set="${esc(itemId)}|contacted">◐ 已寄信／待覆</button>
      <button type="button" class="btn btn-sm btn-ghost" id="btnRetDismiss">未成功／略過</button>
    </div>`;
  els.returnBanner.hidden = false;
}

// ---------- Main Render ----------
function renderAll() {
  destroyMaps();
  const evalResult = evaluateTrip(state);
  renderRouteRibbon(evalResult);
  renderKpiBar(evalResult);
  renderNavState();
  renderPrintSummary(evalResult);

  if (ui.view === "todos") {
    els.mainContent.innerHTML = renderTodosView(evalResult);
  } else if (ui.view === "daily") {
    els.mainContent.innerHTML = renderDailyView(evalResult);
  } else if (ui.view === "map") {
    els.mainContent.innerHTML = renderMapView();
  } else if (ui.view === "restaurants") {
    els.mainContent.innerHTML = renderRestaurantsView();
  } else {
    els.mainContent.innerHTML = renderPlanView();
  }

  syncViewHash();

  requestAnimationFrame(() => {
    if (ui.view === "map") {
      const canvas = document.getElementById("tripMapCanvas");
      if (canvas) {
        const keepCam = ui.map.preserveCamera;
        const focusKey = ui.map.pendingFocusKey;
        ui.map.preserveCamera = false;
        ui.map.pendingFocusKey = null;
        mountFullMap(canvas, state, ui.map, keepCam);
        if (focusKey) {
          setTimeout(() => focusFullMapItem(focusKey), 180);
        }
      }
    } else if (ui.view === "daily") {
      const miniEl = document.getElementById("dailyMiniMap");
      const curDay = DAYS.find((d) => d.id === ui.selectedDayId);
      if (miniEl && curDay) {
        mountDailyMiniMap(miniEl, curDay, state, ui.dailyMiniShowOptional);
        const det = document.getElementById("dailyMapDetails");
        if (det) {
          det.addEventListener("toggle", () => {
            if (det.open) invalidateMiniMap();
          });
        }
      }
    }
  });
}

// ---------- Event Binding ----------
function bindEvents() {
  els.btnJumpToday.addEventListener("click", () => {
    ui.view = "daily";
    ui.dailyTheme = "all";
    ui.selectedDayId = findInitialDayId();
    renderAll();
    if (!isDuringTrip(europeToday)) {
      showToast(`目前歐洲日期為 ${europeToday}（尚未出發），已跳至 Day 2 慕尼黑`);
    }
  });

  els.btnCollab.addEventListener("click", openCollabModal);
  els.btnShare.addEventListener("click", openShareModal);
  els.btnBackup.addEventListener("click", openBackupModal);
  els.btnExportSummary.addEventListener("click", openExportSummaryModal);

  els.btnRibbonToggle.addEventListener("click", () => {
    ui.ribbonOpen = !ui.ribbonOpen;
    els.routeRibbon.parentElement.classList.toggle("is-open", ui.ribbonOpen);
    els.btnRibbonToggle.setAttribute("aria-expanded", String(ui.ribbonOpen));
  });

  els.btnMobileZtl.addEventListener("click", () => {
    ui.view = "daily";
    ui.dailyTheme = "thermal";
    renderAll();
  });

  els.btnModalClose.addEventListener("click", closeModal);
  els.modalBackdrop.addEventListener("click", (e) => {
    if (e.target === els.modalBackdrop) closeModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.modalBackdrop.hidden) closeModal();
  });

  els.btnUndoAction.addEventListener("click", () => {
    if (!ui.undoSnapshot) return;
    Object.assign(state, migrateState(ui.undoSnapshot));
    commitState(null, { full: true });
    ui.undoSnapshot = null;
    els.undoBanner.hidden = true;
    renderAll();
    showToast("已復原上一步變更");
  });
  els.btnDismissUndo.addEventListener("click", () => {
    els.undoBanner.hidden = true;
  });

  els.jsonFileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      pushUndo("匯入 JSON 備份");
      Object.assign(state, migrateState(parsed));
      commitState(null, { full: true });
      renderAll();
      showToast("已還原 JSON 備份");
    } catch {
      showToast("JSON 格式無法讀取，未修改現有資料");
    } finally {
      els.jsonFileInput.value = "";
    }
  });

  // 全域事件委派
  document.addEventListener("click", (e) => {
    const viewBtn = e.target.closest("[data-view]");
    if (viewBtn) {
      ui.view = viewBtn.dataset.view;
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const viewJump = e.target.closest("[data-view-jump]");
    if (viewJump) {
      ui.view = viewJump.dataset.viewJump;
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const dayJump = e.target.closest("[data-jump-day]");
    if (dayJump) {
      ui.view = "daily";
      ui.dailyTheme = "all";
      ui.selectedDayId = dayJump.dataset.jumpDay;
      if (ui.ribbonOpen) {
        ui.ribbonOpen = false;
        els.routeRibbon.parentElement.classList.remove("is-open");
      }
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const themeBtn = e.target.closest("[data-daily-theme]");
    if (themeBtn) {
      ui.dailyTheme = themeBtn.dataset.dailyTheme;
      renderAll();
      return;
    }

    const filterRestBtn = e.target.closest("[data-filter-rest-date]");
    if (filterRestBtn) {
      ui.view = "restaurants";
      ui.restFilter.date = filterRestBtn.dataset.filterRestDate;
      ui.restFilter.city = filterRestBtn.dataset.filterRestCity || "all";
      ui.restFilter.channel = "all";
      ui.restFilter.snapshot = "all";
      ui.restFilter.progress = "all";
      ui.restFilter.q = "";
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const assignBtn = e.target.closest("[data-assign-meal]");
    if (assignBtn) {
      const [dayId, mealKey, restId] = assignBtn.dataset.assignMeal.split("|");
      if (!state.meals[dayId]) state.meals[dayId] = { lunch: "", dinner: "" };
      state.meals[dayId][mealKey] = restId;
      commitState({ [`meals.${dayId}.${mealKey}`]: restId });
      renderAll();
      showToast("已更換該時段餐廳");
      return;
    }

    const focusEntityBtn = e.target.closest("[data-focus-map-entity]");
    if (focusEntityBtn) {
      e.stopPropagation();
      const parts = focusEntityBtn.dataset.focusMapEntity.split("|");
      const kind = parts[0];
      ui.view = "map";
      ui.map.dayId = "all";
      ui.map.q = "";
      ui.map.preserveCamera = false;
      if (kind === "hotel") {
        const [, segId, optId, cityId] = parts;
        ui.map.region = cityId && REGION_VIEWS[cityId] ? cityId : "all";
        if (state.hotels[segId] === optId) {
          ui.map.layers.selectedHotels = true;
          const pk = HOTEL_OPTION_PLACES[optId]?.[0] || "";
          ui.map.pendingFocusKey = pk ? `hsel_${segId}_${pk}` : null;
        } else {
          ui.map.layers.candidateHotels = true;
          ui.map.pendingFocusKey = `hcand_${segId}_${optId}`;
        }
      } else if (kind === "rest") {
        const [, restId, cityId] = parts;
        ui.map.region = cityId && REGION_VIEWS[cityId] ? cityId : "all";
        const isAssigned = DAYS.some((d) => state.meals[d.id]?.lunch === restId || state.meals[d.id]?.dinner === restId);
        if (isAssigned) ui.map.layers.assignedRests = true;
        else ui.map.layers.allRests = true;
        ui.map.pendingFocusKey = `rest_${restId}`;
      }
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const openMapDayBtn = e.target.closest("[data-open-map-day]");
    if (openMapDayBtn) {
      const did = openMapDayBtn.dataset.openMapDay;
      const d = DAYS.find((x) => x.id === did);
      ui.view = "map";
      ui.map.dayId = did;
      ui.map.region = d?.cityId || "all";
      ui.map.layers.selectedHotels = true;
      ui.map.layers.checkedActs = true;
      ui.map.layers.assignedRests = true;
      ui.map.layers.optionalActs = ui.dailyMiniShowOptional;
      ui.map.preserveCamera = false;
      ui.map.pendingFocusKey = null;
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const mapRegionBtn = e.target.closest("[data-map-region]");
    if (mapRegionBtn) {
      ui.map.region = mapRegionBtn.dataset.mapRegion;
      ui.map.dayId = "all";
      ui.map.preserveCamera = false;
      ui.map.pendingFocusKey = null;
      renderAll();
      return;
    }

    const mapLayerBtn = e.target.closest("[data-map-layer]");
    if (mapLayerBtn) {
      const lk = mapLayerBtn.dataset.mapLayer;
      ui.map.layers[lk] = !ui.map.layers[lk];
      ui.map.preserveCamera = true;
      renderAll();
      return;
    }

    if (e.target.closest("[data-map-basemap]")) {
      ui.map.basemap = ui.map.basemap === "topo" ? "osm" : "topo";
      ui.map.preserveCamera = true;
      renderAll();
      return;
    }

    if (e.target.closest("[data-toggle-daily-mini-collapse]")) {
      ui.dailyMiniOpen = !ui.dailyMiniOpen;
      renderAll();
      return;
    }

    const mapFocusBtn = e.target.closest("[data-map-focus]");
    if (mapFocusBtn) {
      focusFullMapItem(mapFocusBtn.dataset.mapFocus);
      return;
    }

    const mapToggleActBtn = e.target.closest("[data-map-toggle-act]");
    if (mapToggleActBtn) {
      const actId = mapToggleActBtn.dataset.mapToggleAct;
      const nextChecked = !state.activities[actId];
      state.activities[actId] = nextChecked;
      commitState({ [`activities.${actId}`]: nextChecked });
      ui.map.preserveCamera = true;
      renderAll();
      return;
    }

    const mapJumpRestBtn = e.target.closest("[data-map-jump-rest]");
    if (mapJumpRestBtn) {
      const rid = mapJumpRestBtn.dataset.mapJumpRest;
      const rest = findRestaurant(rid);
      ui.view = "restaurants";
      ui.restFilter.city = "all";
      ui.restFilter.date = "all";
      ui.restFilter.channel = "all";
      ui.restFilter.snapshot = "all";
      ui.restFilter.progress = "all";
      ui.restFilter.q = rest ? rest.name.split("（")[0] : "";
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }

    const hotelBtn = e.target.closest("[data-select-hotel]");
    if (hotelBtn) {
      const [segId, optId] = hotelBtn.dataset.selectHotel.split("|");
      state.hotels[segId] = optId;
      state.presetId = "custom";
      commitState({ [`hotels.${segId}`]: optId, presetId: "custom" });
      if (ui.view === "map") ui.map.preserveCamera = true;
      renderAll();
      return;
    }

    const transBtn = e.target.closest("[data-select-transport]");
    if (transBtn) {
      state.transport = transBtn.dataset.selectTransport;
      state.presetId = "custom";
      commitState({ transport: state.transport, presetId: "custom" });
      renderAll();
      return;
    }

    const presetBtn = e.target.closest("[data-preview-preset]");
    if (presetBtn) {
      openPresetDiffModal(presetBtn.dataset.previewPreset);
      return;
    }

    const emailBtn = e.target.closest("[data-open-email]");
    if (emailBtn) {
      const [rid, date, meal] = emailBtn.dataset.openEmail.split("|");
      openInquiryEmailModal(rid, date, meal);
      return;
    }

    if (e.target.id === "btnResetDefault") {
      pushUndo("重設為預設共識版");
      Object.assign(state, createDefaultState());
      commitState(null, { full: true });
      renderAll();
      showToast("已重設為預設共識 5 館版");
      return;
    }

    const retBtn = e.target.closest("[data-ret-set]");
    if (retBtn) {
      const [itemId, st] = retBtn.dataset.retSet.split("|");
      ui.pendingReturn = null;
      els.returnBanner.hidden = true;
      setBookingStatus(itemId, st);
      showToast(`已更新為「${getProgressMeta(st).label}」`);
      return;
    }

    if (e.target.id === "btnRetDismiss") {
      ui.pendingReturn = null;
      els.returnBanner.hidden = true;
      return;
    }

    const trackLink = e.target.closest("[data-track-id]");
    if (trackLink) {
      ui.pendingReturn = {
        itemId: trackLink.dataset.trackId,
        label: trackLink.dataset.trackLabel,
        action: trackLink.dataset.trackAction || "link",
      };
    }
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-prog-id]")) {
      setBookingStatus(t.dataset.progId, t.value);
      return;
    }
    if (t.matches("[data-daily-hotel-select]")) {
      const segId = t.dataset.dailyHotelSelect;
      state.hotels[segId] = t.value;
      state.presetId = "custom";
      commitState({ [`hotels.${segId}`]: t.value, presetId: "custom" });
      renderAll();
      const opt = findHotelOption(segId, t.value);
      showToast(`已更換住宿為「${opt ? opt.name : t.value}」`);
      return;
    }
    if (t.matches("[data-hotel-channel]")) {
      if (!state.hotelChannels) state.hotelChannels = {};
      state.hotelChannels[t.dataset.hotelChannel] = t.value;
      commitState({ [`hotelChannels.${t.dataset.hotelChannel}`]: t.value });
      renderAll();
      return;
    }
    if (t.matches("[data-act-id]")) {
      state.activities[t.dataset.actId] = t.checked;
      commitState({ [`activities.${t.dataset.actId}`]: t.checked });
      renderAll();
      return;
    }
    if (t.matches("[data-mug-id]")) {
      state.mugs[t.dataset.mugId] = t.checked;
      commitState({ [`mugs.${t.dataset.mugId}`]: t.checked });
      renderAll();
      return;
    }
    if (t.matches("[data-meal-slot]")) {
      const [dayId, mealKey] = t.dataset.mealSlot.split("|");
      if (!state.meals[dayId]) state.meals[dayId] = { lunch: "", dinner: "" };
      state.meals[dayId][mealKey] = t.value;
      commitState({ [`meals.${dayId}.${mealKey}`]: t.value });
      renderAll();
      return;
    }
    if (t.matches("[data-toggle-daily-mini-opt]")) {
      ui.dailyMiniShowOptional = t.checked;
      renderAll();
      return;
    }
    if (t.id === "mapDaySel") {
      ui.map.dayId = t.value;
      if (t.value !== "all") {
        const d = DAYS.find((x) => x.id === t.value);
        if (d) ui.map.region = d.cityId;
      }
      ui.map.preserveCamera = false;
      renderAll();
      return;
    }
    if (t.id === "todoFilterSel") {
      ui.todoFilter = t.value;
      renderAll();
      return;
    }
    if (t.id === "todoGroupSel") {
      ui.todoGroup = t.value;
      renderAll();
      return;
    }
    if (t.id === "rfCity") { ui.restFilter.city = t.value; renderAll(); return; }
    if (t.id === "rfDate") { ui.restFilter.date = t.value; renderAll(); return; }
    if (t.id === "rfChannel") { ui.restFilter.channel = t.value; renderAll(); return; }
    if (t.id === "rfSnap") { ui.restFilter.snapshot = t.value; renderAll(); return; }
    if (t.id === "rfProg") { ui.restFilter.progress = t.value; renderAll(); return; }
  });

  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "mapSearchInput") {
      const pos = t.selectionStart;
      ui.map.q = t.value;
      ui.map.preserveCamera = true;
      renderAll();
      const nf = document.getElementById("mapSearchInput");
      if (nf) { nf.focus(); nf.setSelectionRange(pos, pos); }
      return;
    }
    if (t.id === "rfQ") {
      const pos = t.selectionStart;
      ui.restFilter.q = t.value;
      renderAll();
      const nf = document.getElementById("rfQ");
      if (nf) { nf.focus(); nf.setSelectionRange(pos, pos); }
      return;
    }
    if (t.matches("[data-note-day]")) {
      const dayKey = t.dataset.noteDay;
      const val = t.value;
      state.notes[dayKey] = val;
      saveState(state);
      if (cloudSync.isConnected()) {
        clearTimeout(noteSyncTimers.get(dayKey));
        noteSyncTimers.set(
          dayKey,
          setTimeout(() => {
            cloudSync.pushPatch({ [`notes.${dayKey}`]: val }, state);
          }, 600)
        );
      }
    }
  });

  window.addEventListener("hashchange", () => {
    const hash = window.location.hash || "";
    if (!hash.startsWith("#")) return;
    const params = new URLSearchParams(hash.slice(1));
    const nextRoom = params.get("room") || "";
    if (isValidRoomId(nextRoom) && nextRoom !== cloudSync.getRoomId()) {
      cloudSync.connect(nextRoom, () => state);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && ui.pendingReturn) {
      showPendingReturnPrompt();
    }
  });
}

function init() {
  els.routeRibbon = document.getElementById("routeRibbon");
  els.ribbonMobileLabel = document.getElementById("ribbonMobileLabel");
  els.btnRibbonToggle = document.getElementById("btnRibbonToggle");
  els.transportBadgeText = document.getElementById("transportBadgeText");
  els.kpiBar = document.getElementById("kpiBar");
  els.navCountTodos = document.getElementById("navCountTodos");
  els.navCountRestaurants = document.getElementById("navCountRestaurants");
  els.navCountConflicts = document.getElementById("navCountConflicts");
  els.mainContent = document.getElementById("mainContent");
  els.printSummary = document.getElementById("printSummary");
  els.returnBanner = document.getElementById("returnBanner");
  els.undoBanner = document.getElementById("undoBanner");
  els.undoText = document.getElementById("undoText");
  els.btnUndoAction = document.getElementById("btnUndoAction");
  els.btnDismissUndo = document.getElementById("btnDismissUndo");
  els.btnCollab = document.getElementById("btnCollab");
  els.storageModeMeta = document.getElementById("storageModeMeta");
  els.btnJumpToday = document.getElementById("btnJumpToday");
  els.btnShare = document.getElementById("btnShare");
  els.btnBackup = document.getElementById("btnBackup");
  els.btnExportSummary = document.getElementById("btnExportSummary");
  els.btnMobileZtl = document.getElementById("btnMobileZtl");
  els.modalBackdrop = document.getElementById("modalBackdrop");
  els.modalTitle = document.getElementById("modalTitle");
  els.modalBody = document.getElementById("modalBody");
  els.modalFoot = document.getElementById("modalFoot");
  els.btnModalClose = document.getElementById("btnModalClose");
  els.toast = document.getElementById("toast");
  els.jsonFileInput = document.getElementById("jsonFileInput");

  applyHashFiltersOnBoot();
  bindEvents();
  renderCollabIndicator();
  renderAll();
}

init();
