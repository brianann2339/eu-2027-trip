// 純函式規則與衝突檢查引擎（無 DOM 依賴，便於 Node 單元測試）
import { DATA_META, HOTEL_SEGMENTS, RESTAURANTS, DAYS, MUGS, UNDERGROUND_SITES, MORANDI_STOPS, PROGRESS_META } from "./data.js?v=20261228a";
import { HOTEL_OPTION_PLACES } from "./coords.js?v=20261228a";

export function getEuropeToday(now = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: DATA_META.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(now); // YYYY-MM-DD
}

export function isDuringTrip(europeToday) {
  return europeToday >= DATA_META.tripStart && europeToday <= DATA_META.tripEnd;
}

export function getSnapshotAgeDays(now = new Date()) {
  const todayStr = getEuropeToday(now);
  const t1 = Date.parse(`${DATA_META.restaurantCheckDate}T00:00:00Z`);
  const t2 = Date.parse(`${todayStr}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.max(0, Math.round((t2 - t1) / 86400000));
}

export function findHotelOption(segId, hotelId) {
  const seg = HOTEL_SEGMENTS.find((s) => s.id === segId);
  if (!seg) return null;
  return seg.options.find((o) => o.id === hotelId) || seg.options[0];
}

export function findRestaurant(id) {
  return RESTAURANTS.find((r) => r.id === id) || null;
}

export function checkRestaurantForSlot(restaurant, date, meal) {
  if (!restaurant) return { allowed: true, severity: "ok", reason: "", alternatives: [] };

  const rules = restaurant.rules || {};
  const alternatives = RESTAURANTS.filter(
    (r) =>
      r.id !== restaurant.id &&
      r.cityId === restaurant.cityId &&
      !r.rules?.wholeTripUnavailable &&
      !(r.rules?.closedDates || []).includes(date) &&
      (!r.rules?.allowedMeals || r.rules.allowedMeals.includes(meal)) &&
      !r.rules?.fullSlots?.[date]?.[meal]
  ).slice(0, 3);

  if (rules.wholeTripUnavailable) {
    return {
      allowed: false,
      severity: "stop",
      reason: `${rules.unavailableReason}（12/20 實測）`,
      alternatives,
    };
  }

  if (Array.isArray(rules.closedDates) && rules.closedDates.includes(date)) {
    return {
      allowed: false,
      severity: "stop",
      reason: `${date.slice(5)} 公休或未開放｜12/20 實測`,
      alternatives,
    };
  }

  if (Array.isArray(rules.allowedMeals) && !rules.allowedMeals.includes(meal)) {
    return {
      allowed: false,
      severity: "stop",
      reason: rules.mealReason || `此時段（${meal === "lunch" ? "午餐" : "晚餐"}）未營業｜12/20 實測`,
      alternatives,
    };
  }

  if (Array.isArray(rules.weekdaysLunchOnly) && meal === "lunch") {
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (!rules.weekdaysLunchOnly.includes(dow)) {
      return {
        allowed: false,
        severity: "stop",
        reason: `平日無午餐服務（僅週末午間開放）｜12/20 實測`,
        alternatives,
      };
    }
  }

  const fullReason = rules.fullSlots?.[date]?.[meal];
  if (fullReason) {
    return {
      allowed: false,
      severity: "wait",
      reason: fullReason,
      alternatives,
    };
  }

  if (rules.operaConflictDate === date && meal === "dinner") {
    return {
      allowed: true,
      severity: "wait",
      reason: "該日 20:00 有斯卡拉《奧賽羅》歌劇，南郊往返時間衝突，建議改排 1/2 或 1/3。",
      alternatives,
    };
  }

  if (rules.tueClose2300 && date === "2027-01-05" && meal === "dinner") {
    return {
      allowed: true,
      severity: "wait",
      reason: "週二實際 23:00 打烊：建議排歌劇前 17:45 或 18:00；散場後（23:00–24:00）迴廊內僅一樓 Café Cracco 營業。",
      alternatives,
    };
  }

  return { allowed: true, severity: "ok", reason: "", alternatives: [] };
}

export function getHotelTotals(selectedHotels, hotelChannels = {}) {
  let totalPrice = 0;
  let unknownPriceNights = 0;
  let hiltonNights = 0;
  let marriottNights = 0;
  let ghaNights = 0;
  let radissonNights = 0;
  let thirdPartyNights = 0;
  let thermalNights = 0;
  let fhrCount = 0;
  let thcCount = 0;
  let loungeSegs = 0;
  const chosen = [];

  for (const seg of HOTEL_SEGMENTS) {
    const opt = findHotelOption(seg.id, selectedHotels[seg.id]);
    if (!opt) continue;
    const isThirdPartyOverride = hotelChannels?.[seg.id] === "third_party";
    const effectiveChannel = isThirdPartyOverride ? "third_party" : "default";
    chosen.push({ seg, opt, effectiveChannel });
    totalPrice += opt.totalPrice || 0;
    if (opt.totalPrice == null) unknownPriceNights += opt.nights || seg.nights;
    if (isThirdPartyOverride) {
      thirdPartyNights += opt.nights || 0;
    } else {
      hiltonNights += opt.hiltonNights || 0;
      marriottNights += opt.marriottNights || 0;
      ghaNights += opt.ghaNights || 0;
      radissonNights += opt.radissonNights || 0;
      thirdPartyNights += opt.thirdPartyNights || 0;
    }
    thermalNights += opt.thermalNights || 0;
    if (opt.fhr) fhrCount += 1;
    if (opt.thc) thcCount += 1;
    if (opt.hiltonLounge) loungeSegs += 1;
  }

  // 換宿次數：依時序攤平實體飯店序列（相鄰同館如 Villa dei Cedri 跨 seg4/seg5 連住不重複計次；未定段各計 1 個佔位）
  const placeSeq = [];
  let fallbackExtra = 0;
  for (const { seg, opt } of chosen) {
    const pks = HOTEL_OPTION_PLACES[opt.id];
    if (Array.isArray(pks) && pks.length > 0) {
      for (const pk of pks) placeSeq.push(pk);
    } else {
      placeSeq.push(`__undecided_${seg.id}`);
      if (opt.name.includes("＋")) fallbackExtra += 1;
    }
  }
  let switches = fallbackExtra;
  for (let i = 1; i < placeSeq.length; i += 1) {
    if (placeSeq[i] !== placeSeq[i - 1]) switches += 1;
  }

  return { totalPrice, unknownPriceNights, hiltonNights, marriottNights, ghaNights, radissonNights, thirdPartyNights, thermalNights, fhrCount, thcCount, loungeSegs, switches, chosen };
}

export function evaluateTrip(state) {
  const hotelTotals = getHotelTotals(state.hotels, state.hotelChannels);
  const conflicts = [];

  // 統計選取之活動、地下古蹟、莫蘭迪
  const selectedUgIds = new Set();
  const selectedMorandi = new Set();
  let selectedActCount = 0;

  for (const day of DAYS) {
    const allActs = [...day.core, ...day.optional];
    for (const act of allActs) {
      if (state.activities[act.id]) {
        selectedActCount += 1;
        if (act.undergroundId) selectedUgIds.add(act.undergroundId);
        if (act.morandiOrder) selectedMorandi.add(act.morandiOrder);
        if (act.requiresCar && state.transport === "no_drive") {
          conflicts.push({
            date: day.date,
            severity: "wait",
            scope: "交通",
            message: `${day.date.slice(5)} 已勾選「${act.title}」，但目前設為「全程免自駕」模式（請改評估大眾運輸或刪除該選配）。`,
          });
        }
      }
    }

    const mealPick = state.meals[day.id] || {};
    for (const meal of ["lunch", "dinner"]) {
      const restId = mealPick[meal];
      if (!restId) continue;
      const rest = findRestaurant(restId);
      const check = checkRestaurantForSlot(rest, day.date, meal);
      if (check.severity === "stop" || check.severity === "wait") {
        conflicts.push({
          date: day.date,
          severity: check.severity,
          scope: "餐廳",
          message: `${day.date.slice(5)} ${meal === "lunch" ? "午餐" : "晚餐"}「${rest.name}」：${check.reason}`,
        });
      }
    }
  }

  if (state.transport === "undecided_1227") {
    conflicts.push({
      date: "2026-12-27",
      severity: "wait",
      scope: "決策",
      message: "12/28–1/2 交通目前為「租車優先（路線待定）」，日頁將並列自駕與免自駕兩分支。",
    });
  }

  const collectedMugs = Object.keys(state.mugs).filter((id) => state.mugs[id]).length;
  const todoStats = { none: 0, contacted: 0, booked: 0, not_needed: 0, skipped: 0 };
  for (const val of Object.values(state.bookingStatus)) {
    const st = val?.status || "none";
    if (todoStats[st] !== undefined) todoStats[st] += 1;
  }

  return {
    hotelTotals,
    selectedActCount,
    selectedUgCount: selectedUgIds.size,
    selectedUgIds,
    totalUgCount: UNDERGROUND_SITES.length,
    selectedMorandiCount: selectedMorandi.size,
    selectedMorandi,
    totalMorandiCount: MORANDI_STOPS.length,
    collectedMugs,
    totalCatalogMugs: MUGS.length,
    conflicts,
    todoStats,
  };
}

export function buildInquiryEmail(restaurant, date, meal = "dinner") {
  const mealZh = meal === "lunch" ? "午餐" : "晚餐";
  const dateDisplay = date || restaurant.targetDates?.[0] || "2026-12-30";
  const timeHint = meal === "lunch" ? "12:30" : "19:30";

  if (restaurant.lang === "de") {
    const subject = `Tischreservierung für 2 Personen – ${dateDisplay} (${timeHint})`;
    const body = `Sehr geehrte Damen und Herren,

wir möchten gerne einen Tisch für 2 Erwachsene am ${dateDisplay} gegen ${timeHint} Uhr (${meal === "lunch" ? "Mittagessen" : "Abendessen"}) reservieren.

Sollte diese Uhrzeit bereits belegt sein, sind wir auch für eine alternative Uhrzeit am selben Tag flexibel.
Vielen Dank für eine kurze schriftliche Bestätigung.

Mit freundlichen Grüßen
[Ihr Name]
[Telefonnummer]`;
    return { langLabel: "德文（含中文說明）", note: `適用：${restaurant.name}｜${dateDisplay} ${mealZh}（2 位）`, subject, body };
  }

  const cellarNote =
    restaurant.id === "nombra_de_vin"
      ? "\nSe possibile, preferiremmo un tavolo nella storica cantina sotterranea (ancient cellar).\n"
      : "";
  const holidayNote =
    restaurant.id === "della_pesa"
      ? "\nGentilmente confermateci anche la vostra apertura regolare nei primi giorni di gennaio 2027.\n"
      : "";

  const subject = `Prenotazione tavolo per 2 persone – ${dateDisplay} (${timeHint})`;
  const body = `Gentile staff di ${restaurant.name},

vorremmo gentilmente prenotare un tavolo per 2 persone per il giorno ${dateDisplay} alle ore ${timeHint} (${meal === "lunch" ? "pranzo" : "cena"}).${cellarNote}${holidayNote}
In caso di indisponibilità a quell'orario, siamo flessibili anche per un altro turno nella stessa giornata.
Restiamo in attesa di una vostra cortese conferma.

Cordiali saluti,
[Il vostro nome]
[Numero di telefono]`;
  return { langLabel: "義大利文（含中文說明）", note: `適用：${restaurant.name}｜${dateDisplay} ${mealZh}（2 位）`, subject, body };
}

export function getProgressMeta(status) {
  return PROGRESS_META[status] || PROGRESS_META.none;
}

export function countOpenTodos(todoItems, bookingStatus) {
  let open = 0;
  for (const item of todoItems) {
    const st = bookingStatus[item.id]?.status || "none";
    if (st === "none" || st === "contacted") open += 1;
  }
  return open;
}

export function buildMarkdownSummary(state, evalResult) {
  const lines = [];
  lines.push("# 2026/12/23–2027/01/06 德奧北義冬季行程定案表");
  lines.push(`- 飯店基準：${DATA_META.hotelCheckDate}｜餐廳實測基準：${DATA_META.restaurantCheckDate}`);
  const amexParts = [];
  if (evalResult.hotelTotals.loungeSegs > 0) amexParts.push(`Hilton 行政酒廊 ${evalResult.hotelTotals.loungeSegs} 段`);
  if (evalResult.hotelTotals.fhrCount > 0) amexParts.push(`FHR ${evalResult.hotelTotals.fhrCount} 段`);
  if (evalResult.hotelTotals.thcCount > 0) amexParts.push(`THC ${evalResult.hotelTotals.thcCount} 段`);
  const amexNote = amexParts.length ? `｜${amexParts.join("・")}` : "";
  lines.push(`- 預估飯店總額：€${evalResult.hotelTotals.totalPrice.toLocaleString("en-US")}${evalResult.hotelTotals.unknownPriceNights ? `（不含 ${evalResult.hotelTotals.unknownPriceNights} 晚待確認房價）` : ""}（未扣 GHA D$）｜Hilton ${evalResult.hotelTotals.hiltonNights} 晚｜萬豪 ${evalResult.hotelTotals.marriottNights} 晚｜GHA ${evalResult.hotelTotals.ghaNights} 晚${evalResult.hotelTotals.radissonNights ? `｜Radisson ${evalResult.hotelTotals.radissonNights} 晚` : ""}｜第三方 ${evalResult.hotelTotals.thirdPartyNights} 晚｜真溫泉 ${evalResult.hotelTotals.thermalNights} 晚${amexNote}｜換宿 ${evalResult.hotelTotals.switches} 次`);
  lines.push(`- 聖誕杯：已選 ${evalResult.collectedMugs}/${evalResult.totalCatalogMugs}｜地下古蹟：${evalResult.selectedUgCount}/${evalResult.totalUgCount}｜莫蘭迪：${evalResult.selectedMorandiCount}/${evalResult.totalMorandiCount}`);
  lines.push(`- 交通模式：${state.transport === "self_drive" ? "自駕（12/28 14:00 波札諾 → 01/03 14:00 米蘭 LIN）" : state.transport === "no_drive" ? "全程免自駕" : "租車優先（路線待定）"}`);
  lines.push("");
  lines.push("## 住宿清單（13 晚）");
  for (const { seg, opt, effectiveChannel } of evalResult.hotelTotals.chosen) {
    const st = getProgressMeta(state.bookingStatus[`hotel_${seg.id}`]?.status).label;
    const chNote = effectiveChannel === "third_party" ? "，改計第三方 OTA" : "";
    lines.push(`- ${seg.dates}｜${opt.name}（${opt.nights} 晚，${opt.totalPrice == null ? "房價待確認" : `€${opt.totalPrice.toLocaleString("en-US")}`}，${st}${chNote}）`);
  }
  lines.push("");
  lines.push("## 15 日行程明細");
  for (const day of DAYS) {
    const picks = [...day.core, ...day.optional].filter((a) => state.activities[a.id]);
    const lunch = findRestaurant(state.meals[day.id]?.lunch);
    const dinner = findRestaurant(state.meals[day.id]?.dinner);
    lines.push(`### ${day.date}（${day.weekday}）｜${day.cityLabel}`);
    for (const a of picks) {
      lines.push(`- [${a.time || "彈性"}] ${a.title}`);
    }
    if (lunch) lines.push(`- 午餐：${lunch.name}（${lunch.phone || lunch.bookingUrl}）`);
    if (dinner) lines.push(`- 晚餐：${dinner.name}（${dinner.phone || dinner.bookingUrl}）`);
    if (state.notes[day.id]?.trim()) {
      lines.push(`- 備註：${state.notes[day.id].trim()}`);
    }
  }
  if (evalResult.conflicts.length > 0) {
    lines.push("");
    lines.push("## 目前衝突與提醒");
    for (const c of evalResult.conflicts) {
      lines.push(`- [${c.scope}] ${c.message}`);
    }
  }
  return lines.join("\n");
}
