// 版本化狀態持久化、安全套用範本、復原與 URL fragment Base64URL 分享（排除個人備註）
import { PRESETS, DAYS, MUGS, TODO_ITEMS } from "./data.js?v=20261228a";

export const STORAGE_KEY = "eu2027_trip_planner_v1";
export const SCHEMA_VERSION = 7;

const V7_ON_ACTIVITIES = [
  "act_1228_miramonti",
  "act_1231_juliet",
  "act_0101_corona",
  "act_0103_lin_return",
];
const V7_OFF_ACTIVITIES = [
  "act_1225_erding",
  "act_1227_decide",
];
const V7_NOT_NEEDED_TODOS = [
  "todo_snow_1227",
  "todo_iceman",
  "todo_rest_1224",
];

const ANCHOR_MIGRATION_V2_ON = [
  "act_1224_mkt",
  "act_1224_isartor",
  "act_1225_erding",
  "act_1225_muc_airport",
  "act_1226_mkt",
  "act_1227_mine",
  "act_1228_train",
  "act_1229_seceda",
  "act_0105_scala",
];
const ANCHOR_MIGRATION_V2_MUGS = ["mug_muc_main", "mug_muc_isartor", "mug_muc_airport", "mug_ibk_2026"];

export function createDefaultState() {
  const preset = PRESETS[0];
  const activities = {};
  const meals = {};
  const mugs = {};
  const bookingStatus = {};

  for (const day of DAYS) {
    for (const act of day.core) activities[act.id] = true;
    for (const act of day.optional) activities[act.id] = false;
    meals[day.id] = {
      lunch: day.defaultLunchId || "",
      dinner: day.defaultDinnerId || "",
    };
  }

  // 預設勾選核心主線 9 款（支線與自駕選配預設不勾選，可自由加選）
  for (const mug of MUGS) {
    mugs[mug.id] = !mug.requiresCar && !mug.optional;
  }

  for (const todo of TODO_ITEMS) {
    bookingStatus[todo.id] = { status: "none", updatedAt: null };
  }
  bookingStatus.hotel_seg1 = { status: "booked", updatedAt: "2026-12-23T06:37:26Z" };
  bookingStatus.hotel_seg2 = { status: "booked", updatedAt: "2026-12-23T10:41:05Z" };
  bookingStatus.hotel_seg3 = { status: "booked", updatedAt: "2026-12-26T12:25:58Z" };
  bookingStatus.todo_laurin = { status: "booked", updatedAt: "2026-12-26T12:25:58Z" };
  bookingStatus.hotel_seg4 = { status: "none", updatedAt: null };
  bookingStatus.hotel_seg5 = { status: "none", updatedAt: null };
  bookingStatus.todo_avis = { status: "booked", updatedAt: "2026-12-28T07:00:00Z" };
  bookingStatus.todo_hilton = { status: "booked", updatedAt: "2026-12-28T07:00:00Z" };
  bookingStatus.todo_erding = { status: "skipped", updatedAt: "2026-12-25T10:00:00Z" };
  for (const id of V7_NOT_NEEDED_TODOS) {
    bookingStatus[id] = { status: "not_needed", updatedAt: "2026-12-28T07:00:00Z" };
  }
  for (const id of V7_ON_ACTIVITIES) activities[id] = true;
  for (const id of V7_OFF_ACTIVITIES) activities[id] = false;

  return {
    schemaVersion: SCHEMA_VERSION,
    presetId: preset.id,
    hotels: { ...preset.hotels },
    hotelChannels: {},
    transport: preset.transport,
    activities,
    meals,
    mugs,
    bookingStatus,
    notes: {},
    updatedAt: new Date().toISOString(),
  };
}

export function migrateState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== "object") return base;

  const merged = {
    ...base,
    presetId: typeof raw.presetId === "string" ? raw.presetId : base.presetId,
    hotels: { ...base.hotels, ...(raw.hotels && typeof raw.hotels === "object" ? raw.hotels : {}) },
    hotelChannels: raw.hotelChannels && typeof raw.hotelChannels === "object" ? { ...raw.hotelChannels } : {},
    transport: ["undecided_1227", "self_drive", "no_drive"].includes(raw.transport) ? raw.transport : base.transport,
    activities: { ...base.activities, ...(raw.activities && typeof raw.activities === "object" ? raw.activities : {}) },
    meals: { ...base.meals },
    mugs: { ...base.mugs, ...(raw.mugs && typeof raw.mugs === "object" ? raw.mugs : {}) },
    bookingStatus: { ...base.bookingStatus, ...(raw.bookingStatus && typeof raw.bookingStatus === "object" ? raw.bookingStatus : {}) },
    notes: raw.notes && typeof raw.notes === "object" ? { ...raw.notes } : {},
    updatedAt: raw.updatedAt || base.updatedAt,
    schemaVersion: SCHEMA_VERSION,
  };

  if ((raw.schemaVersion || 1) < 2) {
    for (const id of ANCHOR_MIGRATION_V2_ON) merged.activities[id] = true;
    merged.activities.act_1225_glyp = false;
    for (const mugId of ANCHOR_MIGRATION_V2_MUGS) merged.mugs[mugId] = true;
  }
  if ((raw.schemaVersion || 1) < 3) {
    merged.hotels.seg1 = "hilton_muc_city";
    merged.bookingStatus.hotel_seg1 = { status: "booked", updatedAt: "2026-12-23T06:37:26Z" };
  }
  if ((raw.schemaVersion || 1) < 4) {
    merged.hotels.seg2 = "hgi_innsbruck";
    merged.bookingStatus.hotel_seg2 = { status: "booked", updatedAt: "2026-12-23T10:41:05Z" };
  }

  if ((raw.schemaVersion || 1) < 5) {
    merged.hotels.seg3 = "miramonti_saltus_s3";
    merged.hotels.seg4 = "undecided_seg4";
    merged.hotels.seg5 = "undecided_seg5";
    merged.bookingStatus.hotel_seg4 = { status: "none", updatedAt: null };
    merged.bookingStatus.hotel_seg5 = { status: "none", updatedAt: null };
    delete merged.hotelChannels.seg4;
    delete merged.hotelChannels.seg5;
    merged.bookingStatus.hotel_seg3 = { status: "booked", updatedAt: "2026-12-26T12:25:58Z" };
    merged.bookingStatus.todo_laurin = { status: "booked", updatedAt: "2026-12-26T12:25:58Z" };
    delete merged.hotelChannels.seg3;
    merged.transport = "undecided_1227";
    merged.activities.act_1231_verona = true;
    merged.activities.act_0102_brixia = true;
    merged.activities.act_1231_catullo = false;
    merged.activities.act_1231_spa = false;
  }

  if ((raw.schemaVersion || 1) < 6 && merged.transport === "no_drive") {
    merged.transport = "undecided_1227";
  }

  const needsV7 = (raw.schemaVersion || 1) < 7;
  if (needsV7) {
    merged.transport = "self_drive";
    for (const id of V7_ON_ACTIVITIES) merged.activities[id] = true;
    for (const id of V7_OFF_ACTIVITIES) merged.activities[id] = false;
    merged.bookingStatus.todo_avis = { status: "booked", updatedAt: "2026-12-28T07:00:00Z" };
    merged.bookingStatus.todo_hilton = { status: "booked", updatedAt: "2026-12-28T07:00:00Z" };
    if (!raw.bookingStatus?.todo_erding?.status || raw.bookingStatus.todo_erding.status === "none") {
      merged.bookingStatus.todo_erding = { status: "skipped", updatedAt: "2026-12-25T10:00:00Z" };
    }
    for (const id of V7_NOT_NEEDED_TODOS) {
      if (!raw.bookingStatus?.[id]?.status || raw.bookingStatus[id].status === "none") {
        merged.bookingStatus[id] = { status: "not_needed", updatedAt: "2026-12-28T07:00:00Z" };
      }
    }
  }

  if (raw.meals && typeof raw.meals === "object") {
    for (const day of DAYS) {
      if (raw.meals[day.id] && typeof raw.meals[day.id] === "object") {
        merged.meals[day.id] = {
          lunch: typeof raw.meals[day.id].lunch === "string" ? raw.meals[day.id].lunch : base.meals[day.id].lunch,
          dinner: typeof raw.meals[day.id].dinner === "string" ? raw.meals[day.id].dinner : base.meals[day.id].dinner,
        };
      }
    }
  }
  if (needsV7) {
    if (merged.meals.d08?.dinner === "la_speranzina") merged.meals.d08.dinner = "";
    if (merged.meals.d09?.dinner === "la_speranzina") merged.meals.d09.dinner = "";
  }
  return merged;
}

export function loadState() {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    if (!text) return createDefaultState();
    return migrateState(JSON.parse(text));
  } catch {
    return createDefaultState();
  }
}

export function saveState(state) {
  state.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

// URL Base64URL 編解碼（只編碼選項 ID，嚴格排除 notes 個人筆記與個資）
function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function encodeSharePayload(state) {
  const compact = {
    v: SCHEMA_VERSION,
    p: state.presetId,
    h: state.hotels,
    c: state.hotelChannels || {},
    t: state.transport,
    a: Object.keys(state.activities).filter((k) => state.activities[k]),
    m: state.meals,
    g: Object.keys(state.mugs).filter((k) => state.mugs[k]),
  };
  const json = JSON.stringify(compact);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function decodeSharePayload(encoded) {
  try {
    if (!encoded || typeof encoded !== "string") return null;
    const bytes = base64UrlToBytes(encoded);
    const json = new TextDecoder().decode(bytes);
    const compact = JSON.parse(json);
    if (!compact || typeof compact !== "object") return null;

    const base = createDefaultState();
    const activities = {};
    for (const key of Object.keys(base.activities)) activities[key] = false;
    if (Array.isArray(compact.a)) {
      for (const id of compact.a) {
        if (typeof id === "string") activities[id] = true;
      }
    }
    const mugs = {};
    for (const key of Object.keys(base.mugs)) mugs[key] = false;
    if (Array.isArray(compact.g)) {
      for (const id of compact.g) {
        if (typeof id === "string") mugs[id] = true;
      }
    }
    return {
      presetId: typeof compact.p === "string" ? compact.p : "custom",
      hotels: { ...base.hotels, ...(compact.h && typeof compact.h === "object" ? compact.h : {}) },
      hotelChannels: compact.c && typeof compact.c === "object" ? { ...compact.c } : {},
      transport: ["undecided_1227", "self_drive", "no_drive"].includes(compact.t) ? compact.t : base.transport,
      activities,
      meals: migrateState({ meals: compact.m }).meals,
      mugs,
    };
  } catch {
    return null;
  }
}

export function computePresetDiff(currentState, preset, hotelFinder) {
  const changes = [];
  const protectedSegs = [];
  for (const [segId, nextHotelId] of Object.entries(preset.hotels)) {
    const curHotelId = currentState.hotels[segId];
    if (curHotelId === nextHotelId) continue;
    const isBooked = currentState.bookingStatus[`hotel_${segId}`]?.status === "booked";
    const curOpt = hotelFinder(segId, curHotelId);
    const nextOpt = hotelFinder(segId, nextHotelId);
    if (isBooked) {
      protectedSegs.push({ segId, curName: curOpt?.name || curHotelId, nextName: nextOpt?.name || nextHotelId });
    } else {
      changes.push({ segId, curName: curOpt?.name || curHotelId, nextName: nextOpt?.name || nextHotelId, delta: nextOpt?.totalPrice == null || curOpt?.totalPrice == null ? null : nextOpt.totalPrice - curOpt.totalPrice });
    }
  }
  const transportChanged = currentState.transport !== preset.transport;
  return { changes, protectedSegs, transportChanged };
}
