// Leaflet 互動地圖控制器（全線地圖總覽 + 每日迷你地圖）
import { HOTEL_SEGMENTS, RESTAURANTS, DAYS, ZTL_GARAGES } from "./data.js?v=20261228a";
import {
  REGION_VIEWS,
  HOTEL_PLACES,
  HOTEL_OPTION_PLACES,
  RESTAURANT_COORDS,
  ACTIVITY_COORDS,
  ZTL_GARAGE_COORDS,
} from "./coords.js?v=20261228a";
import { findHotelOption, findRestaurant } from "./rules.js?v=20261228a";

let fullMap = null;
let miniMap = null;
let markerIndex = new Map();
let lastCamera = null;

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtEuro(n) {
  return `€${Number(n || 0).toLocaleString("en-US")}`;
}

function googleMapsUrl(coords, label) {
  const q = coords ? `${coords[0]},${coords[1]}` : label;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

function waterShort(wt) {
  const map = {
    geothermal: "真天然地熱溫泉",
    cold_mineral_heated: "高山冷礦泉加熱",
    mixed_geothermal: "後1n真地熱／前2n加熱池",
    heated_pool: "一般加熱泳池（非溫泉）",
  };
  return map[wt] || "";
}

function actStyle(act) {
  if (act.morandiOrder) return { cls: "pin-act-morandi", text: `莫${act.morandiOrder}`, tag: "莫蘭迪" };
  if (act.undergroundId || act.category === "地下") return { cls: "pin-act-ug", text: "地", tag: "地下古蹟" };
  if (act.category === "溫泉") return { cls: "pin-act-thermal", text: "泉", tag: "溫泉" };
  if (act.category === "市集") return { cls: "pin-act-mkt", text: "杯", tag: "聖誕市集" };
  if (act.category === "音樂") return { cls: "pin-act-other", text: "樂", tag: "音樂／歌劇" };
  if (act.category === "古蹟") return { cls: "pin-act-ug", text: "古", tag: "古蹟" };
  return { cls: "pin-act-other", text: "景", tag: act.category || "景點" };
}

function matchRegion(cityId, region) {
  if (!region || region === "all") return true;
  return cityId === region;
}

function garageRegion(cityLabel) {
  if (/梅拉諾|特倫托|布雷薩諾內|波札諾/.test(cityLabel)) return "bzo";
  if (/維洛納|布雷西亞|懸崖教堂|Spiazzi/.test(cityLabel)) return "sirm";
  if (/米蘭/.test(cityLabel)) return "mil";
  return "bzo";
}

function makeDivIcon(html, cls, size = [28, 28]) {
  return window.L.divIcon({
    className: "map-div-icon-wrap",
    html: `<div class="map-pin ${cls}">${html}</div>`,
    iconSize: size,
    iconAnchor: [size[0] / 2, size[1] / 2],
    popupAnchor: [0, -(size[1] / 2) - 2],
  });
}

function attachTileLayer(map, basemap = "osm") {
  const osmUrl = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const osmAttr = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const topoUrl = "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png";
  const topoAttr = 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>';

  if (basemap === "topo") {
    return window.L.tileLayer(topoUrl, {
      maxZoom: 17,
      subdomains: "abc",
      attribution: topoAttr,
    }).addTo(map);
  }

  return window.L.tileLayer(osmUrl, { maxZoom: 19, attribution: osmAttr }).addTo(map);
}

export function destroyMaps() {
  if (fullMap) {
    fullMap.remove();
    fullMap = null;
  }
  if (miniMap) {
    miniMap.remove();
    miniMap = null;
  }
  markerIndex.clear();
}

export function buildMapItems(state, mapUi) {
  const region = mapUi.region || "all";
  const dayId = mapUi.dayId || "all";
  const layers = mapUi.layers || {};
  const q = (mapUi.q || "").trim().toLowerCase();
  const focusDay = dayId !== "all" ? DAYS.find((d) => d.id === dayId) || null : null;

  const counts = {
    selectedHotels: 0,
    candidateHotels: 0,
    checkedActs: 0,
    optionalActs: 0,
    assignedRests: 0,
    allRests: 0,
    ztl: 0,
  };

  const selectedPlaceKeys = new Set();
  const candidateSeenKeys = new Set();
  const items = [];
  const routeCoords = [];

  const matchesSearch = (text) => {
    if (!q) return true;
    return String(text || "").toLowerCase().includes(q);
  };

  // 1. 已選飯店（S1–S5）
  HOTEL_SEGMENTS.forEach((seg, segIdx) => {
    if (focusDay && focusDay.hotelSegId !== seg.id) return;
    const opt = findHotelOption(seg.id, state.hotels[seg.id]);
    if (!opt) return;
    const nightlyPlace = focusDay && opt.stays?.find((stay) => stay.date === focusDay.date)?.place;
    const placeKeys = nightlyPlace ? [nightlyPlace] : HOTEL_OPTION_PLACES[opt.id] || [];
    placeKeys.forEach((pk, pIdx) => {
      const place = HOTEL_PLACES[pk];
      if (!place) return;
      if (!focusDay && selectedPlaceKeys.has(pk)) return;
      selectedPlaceKeys.add(pk);
      const inRegion = focusDay ? true : matchRegion(place.cityId, region);
      if (!inRegion) return;
      counts.selectedHotels += 1;
      const item = {
        key: `hsel_${seg.id}_${pk}`,
        kind: "hotel_sel",
        pinClass: "pin-hotel-sel",
        pinText: `S${segIdx + 1}`,
        pinSize: [30, 30],
        zIndex: 900,
        coords: place.coords,
        cityId: place.cityId,
        title: opt.stays ? place.name : placeKeys.length > 1 ? `${place.name}（${opt.name.split("（")[0]} ${pIdx + 1}/${placeKeys.length}）` : opt.name,
        subtitle: `${seg.dates}（${seg.nights} 晚）｜${opt.program}`,
        badges: [
          `已選 ${seg.id.toUpperCase()}`,
          `${fmtEuro(opt.pricePerNight)}/晚`,
          opt.hiltonLounge ? "★ 希爾頓行政酒廊" : "",
          opt.fhr ? "Amex FHR" : "",
          opt.thc ? "Amex THC" : "",
          waterShort(opt.waterType),
        ].filter(Boolean),
        note: `${opt.availability || ""}｜${opt.breakfast || ""}${opt.loungeNote ? `｜${opt.loungeNote}` : ""}`,
        segId: seg.id,
        optId: opt.id,
        isSelected: true,
        layer: "selectedHotels",
      };
      if (layers.selectedHotels && matchesSearch(`${item.title} ${item.subtitle} ${item.note} ${place.name}`)) {
        items.push(item);
        if (!focusDay) routeCoords.push(place.coords);
      }
    });
  });

  // 2. 全部候選飯店（依實體館去重，優先對應單館選項）
  if (layers.candidateHotels) {
    const primaryOptionByPlace = new Map();
    for (const seg of HOTEL_SEGMENTS) {
      if (focusDay && focusDay.hotelSegId !== seg.id) continue;
      for (const opt of seg.options) {
        const placeKeys = HOTEL_OPTION_PLACES[opt.id] || [];
        if (placeKeys.length !== 1) continue;
        const pk = placeKeys[0];
        if (!primaryOptionByPlace.has(pk)) {
          primaryOptionByPlace.set(pk, { seg, opt });
        }
      }
    }
    for (const [pk, { seg, opt }] of primaryOptionByPlace.entries()) {
      if (selectedPlaceKeys.has(pk)) continue;
      const place = HOTEL_PLACES[pk];
      if (!place) continue;
      if (!focusDay && !matchRegion(place.cityId, region)) continue;
      if (candidateSeenKeys.has(pk)) continue;
      candidateSeenKeys.add(pk);
      counts.candidateHotels += 1;
      const tierCls = opt.fhr ? "pin-fhr" : opt.thc ? "pin-thc" : "";
      const item = {
        key: `hcand_${seg.id}_${opt.id}`,
        kind: "hotel_cand",
        pinClass: `pin-hotel-cand ${tierCls}`.trim(),
        pinText: opt.fhr ? "F" : opt.thc ? "T" : "館",
        pinSize: [24, 24],
        zIndex: opt.fhr || opt.thc ? 360 : 300,
        coords: place.coords,
        cityId: place.cityId,
        title: opt.name,
        subtitle: `${seg.label}（${seg.dates}）｜${opt.program}`,
        badges: [
          `${fmtEuro(opt.pricePerNight)}/晚`,
          opt.hiltonLounge ? "★ 希爾頓行政酒廊" : "",
          opt.fhr ? "Amex FHR" : "",
          opt.thc ? "Amex THC" : "",
          waterShort(opt.waterType),
          opt.availability || "",
        ].filter(Boolean),
        note: `${opt.breakfast || ""} ${opt.loungeNote || ""} ${opt.priceNote || ""}`.trim(),
        segId: seg.id,
        optId: opt.id,
        isSelected: false,
        layer: "candidateHotels",
      };
      if (matchesSearch(`${item.title} ${item.subtitle} ${item.note} ${place.name}`)) {
        items.push(item);
      }
    }
  } else {
    // 只計算數量供切換鈕顯示
    const tmp = new Set();
    for (const seg of HOTEL_SEGMENTS) {
      if (focusDay && focusDay.hotelSegId !== seg.id) continue;
      for (const opt of seg.options) {
        const pks = HOTEL_OPTION_PLACES[opt.id] || [];
        if (pks.length !== 1) continue;
        const pk = pks[0];
        if (selectedPlaceKeys.has(pk)) continue;
        const place = HOTEL_PLACES[pk];
        if (!place) continue;
        if (!focusDay && !matchRegion(place.cityId, region)) continue;
        tmp.add(pk);
      }
    }
    counts.candidateHotels = tmp.size;
  }

  // 3. 餐廳（已排入 vs 全部收錄）
  const assignedMap = new Map();
  for (const d of DAYS) {
    for (const mealKey of ["lunch", "dinner"]) {
      const rid = state.meals[d.id]?.[mealKey];
      if (!rid) continue;
      if (!assignedMap.has(rid)) assignedMap.set(rid, []);
      assignedMap.get(rid).push({ dayId: d.id, date: d.date, meal: mealKey === "lunch" ? "午餐" : "晚餐" });
    }
  }

  for (const r of RESTAURANTS) {
    const coords = RESTAURANT_COORDS[r.id];
    if (!coords) continue;
    const slots = assignedMap.get(r.id) || [];
    const daySlots = focusDay ? slots.filter((s) => s.dayId === focusDay.id) : slots;
    const isAssigned = daySlots.length > 0;
    const inScope = focusDay ? isAssigned || r.cityId === focusDay.cityId : matchRegion(r.cityId, region);
    if (!inScope) continue;

    if (isAssigned) counts.assignedRests += 1;
    else counts.allRests += 1;

    const shouldShow = isAssigned ? layers.assignedRests : layers.allRests;
    if (!shouldShow) continue;

    const slotLabel = isAssigned ? daySlots.map((s) => `${s.date.slice(5).replace("-", "/")}${s.meal}`).join("、") : "尚未排入";
    const item = {
      key: `rest_${r.id}`,
      kind: "restaurant",
      pinClass: isAssigned ? "pin-rest" : "pin-rest-dim",
      pinText: "餐",
      pinSize: isAssigned ? [26, 26] : [22, 22],
      zIndex: isAssigned ? 560 : 350,
      coords,
      cityId: r.cityId,
      title: r.name,
      subtitle: `${r.city} · ${r.category}｜${slotLabel}`,
      badges: [isAssigned ? "已排入" : "候選餐廳", r.snapshotLabel || ""].filter(Boolean),
      note: `${r.spaceFeature || ""}｜${r.priceRule || ""}`,
      restId: r.id,
      bookingUrl: r.bookingUrl || "",
      dayJumpId: isAssigned ? daySlots[0].dayId : "",
      layer: isAssigned ? "assignedRests" : "allRests",
    };
    if (matchesSearch(`${item.title} ${item.subtitle} ${item.note} ${r.address || ""}`)) {
      items.push(item);
    }
  }

  // 4. 景點與活動
  const seenActCoords = new Set();
  for (const d of DAYS) {
    if (focusDay && d.id !== focusDay.id) continue;
    for (const act of [...d.core, ...d.optional]) {
      const coords = ACTIVITY_COORDS[act.id];
      if (!coords) continue;
      if (!focusDay && !matchRegion(d.cityId, region)) continue;
      const checked = !!state.activities[act.id];
      if (checked) counts.checkedActs += 1;
      else counts.optionalActs += 1;

      const shouldShow = checked ? layers.checkedActs : layers.optionalActs;
      if (!shouldShow) continue;

      // 總覽模式下相同座標且同標題關鍵字避免重疊（如 MUC 機場與 Isartor 備案）
      const dedupKey = `${coords[0]},${coords[1]}|${act.category}`;
      if (!focusDay && !checked && seenActCoords.has(dedupKey)) continue;
      seenActCoords.add(dedupKey);

      const st = actStyle(act);
      const item = {
        key: `act_${act.id}`,
        kind: "activity",
        pinClass: `${st.cls} ${checked ? "" : "pin-dim"}`.trim(),
        pinText: st.text,
        pinSize: checked ? [26, 26] : [22, 22],
        zIndex: checked ? 640 : 410,
        coords,
        cityId: d.cityId,
        title: act.title,
        subtitle: `${d.date.slice(5).replace("-", "/")}（${d.weekday}）${act.time || "彈性"}｜${st.tag}`,
        badges: [
          act.userAnchor ? "★ 已鎖定必去" : "",
          checked ? "已勾選" : "未勾選選配",
          act.era || "",
          act.price || "",
          waterShort(act.waterType),
        ].filter(Boolean),
        note: act.desc || act.bookingRule || "",
        actId: act.id,
        checked,
        dayId: d.id,
        layer: checked ? "checkedActs" : "optionalActs",
      };
      if (matchesSearch(`${item.title} ${item.subtitle} ${item.note}`)) {
        items.push(item);
      }
    }
  }

  // 5. ZTL 外圍車庫
  ZTL_GARAGES.forEach((g, idx) => {
    const coords = ZTL_GARAGE_COORDS[idx];
    if (!coords) return;
    const gReg = garageRegion(g.city);
    if (!focusDay && !matchRegion(gReg, region)) return;
    if (focusDay && focusDay.cityId !== gReg) return;
    counts.ztl += 1;
    if (!layers.ztl) return;
    const item = {
      key: `ztl_${idx}`,
      kind: "ztl",
      pinClass: "pin-ztl",
      pinText: "P",
      pinSize: [24, 24],
      zIndex: 430,
      coords,
      cityId: gReg,
      title: `${g.garage}（${g.city}）`,
      subtitle: `ZTL 外圍車庫｜步行 ${g.walk}`,
      badges: ["ZTL 車庫"],
      note: g.target,
      layer: "ztl",
    };
    if (matchesSearch(`${item.title} ${item.subtitle} ${item.note}`)) {
      items.push(item);
    }
  });

  // 單日檢視時：將該日已選飯店、活動與已排餐廳依序連成路徑
  if (focusDay) {
    for (const it of items) {
      if (it.kind === "hotel_sel" || (it.kind === "activity" && it.checked) || (it.kind === "restaurant" && it.layer === "assignedRests")) {
        routeCoords.push(it.coords);
      }
    }
  }

  return { items, counts, routeCoords };
}

function buildPopupHtml(item) {
  const badgesHtml = item.badges.map((b) => `<span class="mp-tag">${esc(b)}</span>`).join("");
  const actions = [];
  actions.push(
    `<a class="btn btn-sm btn-outline" href="${esc(googleMapsUrl(item.coords, item.title))}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>`
  );
  if (item.kind === "hotel_cand") {
    actions.push(
      `<button type="button" class="btn btn-sm btn-primary" data-select-hotel="${esc(item.segId)}|${esc(item.optId)}">改選入住此館</button>`
    );
  }
  if (item.kind === "activity") {
    actions.push(
      `<button type="button" class="btn btn-sm ${item.checked ? "btn-outline" : "btn-primary"}" data-map-toggle-act="${esc(item.actId)}">${item.checked ? "取消勾選" : "加入行程"}</button>`
    );
    actions.push(
      `<button type="button" class="btn btn-sm btn-ghost" data-jump-day="${esc(item.dayId)}">看該日 →</button>`
    );
  }
  if (item.kind === "restaurant") {
    actions.push(
      `<button type="button" class="btn btn-sm btn-outline" data-map-jump-rest="${esc(item.restId)}">在餐廳頁查看</button>`
    );
    if (item.dayJumpId) {
      actions.push(
        `<button type="button" class="btn btn-sm btn-ghost" data-jump-day="${esc(item.dayJumpId)}">看該日 →</button>`
      );
    }
  }

  return `
    <div class="mp-popup">
      <div class="mp-title">${esc(item.title)}</div>
      <div class="mp-sub">${esc(item.subtitle)}</div>
      ${badgesHtml ? `<div class="mp-badges">${badgesHtml}</div>` : ""}
      ${item.note ? `<div class="mp-note">${esc(item.note)}</div>` : ""}
      <div class="mp-actions">${actions.join("")}</div>
    </div>`;
}

export function mountFullMap(containerEl, state, mapUi, preserveCamera = false) {
  if (!containerEl) return;
  if (fullMap) {
    fullMap.remove();
    fullMap = null;
  }
  markerIndex.clear();

  if (typeof window.L === "undefined") {
    containerEl.innerHTML = `<div class="empty-state" style="height:100%; display:flex; align-items:center; justify-content:center;">地圖函式庫（Leaflet）暫時無法載入，請確認網路連線後重試，或於各卡片點擊 Google Maps ↗ 開啟。</div>`;
    return;
  }

  fullMap = window.L.map(containerEl, { scrollWheelZoom: true, zoomControl: true });
  attachTileLayer(fullMap, mapUi.basemap || "osm");

  const { items, routeCoords } = buildMapItems(state, mapUi);

  if (routeCoords.length >= 2) {
    window.L.polyline(routeCoords, {
      color: "#1E1B18",
      weight: 2.5,
      dashArray: "6 6",
      opacity: 0.65,
    }).addTo(fullMap);
  }

  const allCoords = [];
  for (const it of items) {
    allCoords.push(it.coords);
    const marker = window.L.marker(it.coords, {
      icon: makeDivIcon(it.pinText, it.pinClass, it.pinSize),
      zIndexOffset: it.zIndex,
      title: it.title,
    }).addTo(fullMap);
    marker.bindPopup(buildPopupHtml(it), { maxWidth: 290, autoPanPadding: [24, 24] });
    markerIndex.set(it.key, { marker, coords: it.coords });
  }

  if (preserveCamera && lastCamera) {
    fullMap.setView(lastCamera.center, lastCamera.zoom, { animate: false });
  } else {
    const view = REGION_VIEWS[mapUi.region || "all"];
    if (mapUi.dayId && mapUi.dayId !== "all" && allCoords.length > 0) {
      if (allCoords.length === 1) fullMap.setView(allCoords[0], 15);
      else fullMap.fitBounds(window.L.latLngBounds(allCoords), { padding: [36, 36], maxZoom: 15 });
    } else if (view?.bounds) {
      fullMap.fitBounds(view.bounds, { padding: [24, 24] });
    } else if (view?.center) {
      fullMap.setView(view.center, view.zoom);
    } else if (allCoords.length > 0) {
      fullMap.fitBounds(window.L.latLngBounds(allCoords), { padding: [36, 36], maxZoom: 15 });
    } else {
      fullMap.fitBounds(REGION_VIEWS.all.bounds, { padding: [24, 24] });
    }
  }

  fullMap.on("moveend", () => {
    if (!fullMap) return;
    lastCamera = { center: fullMap.getCenter(), zoom: fullMap.getZoom() };
  });

  setTimeout(() => {
    fullMap?.invalidateSize();
  }, 60);
}

export function focusFullMapItem(key) {
  const entry = markerIndex.get(key);
  if (!fullMap || !entry) return false;
  fullMap.flyTo(entry.coords, Math.max(fullMap.getZoom(), 15), { duration: 0.45 });
  setTimeout(() => {
    entry.marker.openPopup();
  }, 220);
  return true;
}

export function mountDailyMiniMap(containerEl, day, state, showOptional = false) {
  if (!containerEl || !day) return;
  if (miniMap) {
    miniMap.remove();
    miniMap = null;
  }

  if (typeof window.L === "undefined") {
    containerEl.innerHTML = `<div class="empty-state" style="padding:18px;">地圖暫時無法載入（請確認網路連線）。</div>`;
    return;
  }

  miniMap = window.L.map(containerEl, { scrollWheelZoom: false, zoomControl: true });
  attachTileLayer(miniMap, "osm");

  const pts = [];
  const linePts = [];

  // 當日已選飯店
  if (day.hotelSegId) {
    const opt = findHotelOption(day.hotelSegId, state.hotels[day.hotelSegId]);
    if (opt) {
      const nightlyPlace = opt.stays?.find((stay) => stay.date === day.date)?.place;
      const pks = nightlyPlace ? [nightlyPlace] : HOTEL_OPTION_PLACES[opt.id] || [];
      pks.forEach((pk, idx) => {
        const place = HOTEL_PLACES[pk];
        if (!place) return;
        pts.push(place.coords);
        linePts.push(place.coords);
        window.L.marker(place.coords, {
          icon: makeDivIcon("住", "pin-hotel-sel", [26, 26]),
          zIndexOffset: 900,
          title: place.name,
        })
          .addTo(miniMap)
          .bindPopup(
            `<div class="mp-popup"><div class="mp-title">${esc(place.name)}</div><div class="mp-sub">今晚住宿${pks.length > 1 ? ` (${idx + 1}/2)` : ""}</div><div class="mp-actions"><a class="btn btn-sm btn-outline" href="${esc(googleMapsUrl(place.coords, place.name))}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a></div></div>`
          );
      });
    }
  }

  // 當日景點
  for (const act of [...day.core, ...day.optional]) {
    const coords = ACTIVITY_COORDS[act.id];
    if (!coords) continue;
    const checked = !!state.activities[act.id];
    if (!checked && !showOptional) continue;
    const st = actStyle(act);
    pts.push(coords);
    if (checked) linePts.push(coords);
    window.L.marker(coords, {
      icon: makeDivIcon(st.text, `${st.cls} ${checked ? "" : "pin-dim"}`.trim(), checked ? [24, 24] : [20, 20]),
      zIndexOffset: checked ? 640 : 400,
      title: act.title,
    })
      .addTo(miniMap)
      .bindPopup(
        `<div class="mp-popup"><div class="mp-title">${esc(act.title)}</div><div class="mp-sub">${esc(act.time || "彈性")}｜${esc(st.tag)}</div><div class="mp-actions"><a class="btn btn-sm btn-outline" href="${esc(googleMapsUrl(coords, act.title))}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a></div></div>`
      );
  }

  // 當日已排午晚餐
  for (const mealKey of ["lunch", "dinner"]) {
    const rid = state.meals[day.id]?.[mealKey];
    if (!rid) continue;
    const r = findRestaurant(rid);
    const coords = RESTAURANT_COORDS[rid];
    if (!r || !coords) continue;
    pts.push(coords);
    linePts.push(coords);
    window.L.marker(coords, {
      icon: makeDivIcon("餐", "pin-rest", [24, 24]),
      zIndexOffset: 560,
      title: r.name,
    })
      .addTo(miniMap)
      .bindPopup(
        `<div class="mp-popup"><div class="mp-title">${esc(r.name)}</div><div class="mp-sub">${mealKey === "lunch" ? "午餐" : "晚餐"}｜${esc(r.category)}</div><div class="mp-actions"><a class="btn btn-sm btn-outline" href="${esc(googleMapsUrl(coords, r.name))}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a></div></div>`
      );
  }

  if (linePts.length >= 2) {
    window.L.polyline(linePts, {
      color: "#1E1B18",
      weight: 2,
      dashArray: "5 5",
      opacity: 0.55,
    }).addTo(miniMap);
  }

  if (pts.length === 1) {
    miniMap.setView(pts[0], 14);
  } else if (pts.length > 1) {
    miniMap.fitBounds(window.L.latLngBounds(pts), { padding: [26, 26], maxZoom: 15 });
  } else {
    const v = REGION_VIEWS[day.cityId] || REGION_VIEWS.all;
    if (v.center) miniMap.setView(v.center, v.zoom);
    else miniMap.fitBounds(v.bounds, { padding: [20, 20] });
  }

  setTimeout(() => {
    miniMap?.invalidateSize();
  }, 80);
}

export function invalidateMiniMap() {
  setTimeout(() => {
    miniMap?.invalidateSize();
  }, 80);
}
