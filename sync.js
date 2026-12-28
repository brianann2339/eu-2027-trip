// 雲端即時共編同步模組（Firebase Firestore Free Tier / 原子欄位更新 + 離線降級）
// 僅依賴公開 API Key（限縮於 firestore.googleapis.com）與不可枚舉之 20+ 字元隨機房號。

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBKQX7Pfq6FWoBaj4rhDnGkiw4jILpKteE",
  projectId: "eu2027-trip-sync-2612",
};

const ROOM_STORAGE_KEY = "eu2027_trip_room_v1";
const NICK_STORAGE_KEY = "eu2027_trip_nick_v1";
const CLIENT_ID = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;

const FIREBASE_APP_URL = "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
const FIREBASE_FS_URL = "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

let sdkPromise = null;

async function loadFirebaseSdk() {
  if (!sdkPromise) {
    sdkPromise = Promise.all([import(FIREBASE_APP_URL), import(FIREBASE_FS_URL)])
      .then(([appMod, fsMod]) => {
        const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
        const db = fsMod.getFirestore(app);
        return { db, ...fsMod };
      })
      .catch((err) => {
        sdkPromise = null;
        throw err;
      });
  }
  return sdkPromise;
}

export function isValidRoomId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(id.trim());
}

export function generateRoomId() {
  const bytes = new Uint8Array(15);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  const token = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `eu27_${token}`;
}

export function getSavedRoomId() {
  try {
    const val = localStorage.getItem(ROOM_STORAGE_KEY) || "";
    return isValidRoomId(val) ? val : "";
  } catch {
    return "";
  }
}

export function setSavedRoomId(roomId) {
  try {
    if (roomId && isValidRoomId(roomId)) {
      localStorage.setItem(ROOM_STORAGE_KEY, roomId);
    } else {
      localStorage.removeItem(ROOM_STORAGE_KEY);
    }
  } catch {
    // 私密瀏覽或無痕模式無法持久化屬正常現象，仰賴 URL #room=... 保持連線
  }
}

export function getEditorName() {
  try {
    return (localStorage.getItem(NICK_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setEditorName(name) {
  try {
    const cleaned = String(name || "").trim().slice(0, 24);
    if (cleaned) localStorage.setItem(NICK_STORAGE_KEY, cleaned);
    else localStorage.removeItem(NICK_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function serializeForCloud(state, editorName) {
  return {
    schemaVersion: state.schemaVersion || 7,
    presetId: state.presetId || "custom",
    hotels: state.hotels || {},
    hotelChannels: state.hotelChannels || {},
    transport: state.transport || "undecided_1227",
    activities: state.activities || {},
    meals: state.meals || {},
    mugs: state.mugs || {},
    bookingStatus: state.bookingStatus || {},
    notes: state.notes || {},
    updatedAt: new Date().toISOString(),
    updatedBy: editorName || "旅伴",
    lastClientId: CLIENT_ID,
  };
}

export function createCloudSync({ onRemoteState, onStatusChange }) {
  let activeRoomId = "";
  let unsubscribe = null;
  let editorName = getEditorName();
  let status = "local"; // local | connecting | synced | saving | error
  let lastUpdatedAt = null;
  let lastUpdatedBy = "";
  let lastError = "";
  let pendingWrites = 0;

  function emitStatus(nextStatus, extra = {}) {
    status = nextStatus;
    if (extra.updatedAt !== undefined) lastUpdatedAt = extra.updatedAt;
    if (extra.updatedBy !== undefined) lastUpdatedBy = extra.updatedBy;
    if (extra.error !== undefined) lastError = extra.error;
    onStatusChange?.({
      status,
      roomId: activeRoomId,
      updatedAt: lastUpdatedAt,
      updatedBy: lastUpdatedBy,
      error: lastError,
    });
  }

  function disconnect({ forgetSaved = false } = {}) {
    if (unsubscribe) {
      try {
        unsubscribe();
      } catch {
        // ignore
      }
      unsubscribe = null;
    }
    activeRoomId = "";
    pendingWrites = 0;
    if (forgetSaved) setSavedRoomId("");
    emitStatus("local", { error: "" });
  }

  async function connect(rawRoomId, getCurrentState) {
    const roomId = String(rawRoomId || "").trim();
    if (!isValidRoomId(roomId)) {
      emitStatus("error", { error: "房號格式無效（需為 20–64 碼英數／底線／連字號）" });
      return false;
    }
    if (activeRoomId === roomId && unsubscribe) return true;

    disconnect();
    activeRoomId = roomId;
    setSavedRoomId(roomId);
    emitStatus("connecting", { error: "" });

    try {
      const sdk = await loadFirebaseSdk();
      if (activeRoomId !== roomId) return false;
      const ref = sdk.doc(sdk.db, "trips", roomId);

      unsubscribe = sdk.onSnapshot(
        ref,
        async (snap) => {
          if (activeRoomId !== roomId) return;
          if (!snap.exists()) {
            // 新房號：將目前畫面資料寫入作為初始雲端內容
            try {
              const payload = serializeForCloud(getCurrentState(), editorName);
              await sdk.setDoc(ref, payload);
              emitStatus("synced", { updatedAt: payload.updatedAt, updatedBy: payload.updatedBy, error: "" });
            } catch (err) {
              emitStatus("error", { error: `初始化雲端房間失敗：${err?.message || err}` });
            }
            return;
          }

          const data = snap.data();
          const isSelfEcho =
            data?.lastClientId === CLIENT_ID && (snap.metadata.hasPendingWrites || pendingWrites > 0);
          if (!isSelfEcho) {
            onRemoteState?.(data, {
              fromSelf: data?.lastClientId === CLIENT_ID,
              fromCache: snap.metadata.fromCache,
              updatedAt: data?.updatedAt || null,
              updatedBy: data?.updatedBy || "",
            });
          }
          emitStatus(pendingWrites > 0 ? "saving" : "synced", {
            updatedAt: data?.updatedAt || new Date().toISOString(),
            updatedBy: data?.updatedBy || "",
            error: "",
          });
        },
        (err) => {
          if (activeRoomId !== roomId) return;
          emitStatus("error", { error: `雲端連線中斷：${err?.code || err?.message || "網路異常"}` });
        }
      );
      return true;
    } catch (err) {
      emitStatus("error", { error: `無法載入雲端共編模組：${err?.message || err}` });
      return false;
    }
  }

  async function pushPatch(dotPathUpdates, fullStateFallback) {
    if (!activeRoomId) return;
    const targetRoom = activeRoomId;
    pendingWrites += 1;
    emitStatus("saving");
    const nowIso = new Date().toISOString();
    try {
      const sdk = await loadFirebaseSdk();
      if (activeRoomId !== targetRoom) return;
      const ref = sdk.doc(sdk.db, "trips", targetRoom);
      try {
        await sdk.updateDoc(ref, {
          ...dotPathUpdates,
          ...(fullStateFallback?.schemaVersion ? { schemaVersion: fullStateFallback.schemaVersion } : {}),
          updatedAt: nowIso,
          updatedBy: editorName || "旅伴",
          lastClientId: CLIENT_ID,
        });
      } catch (err) {
        if (err?.code === "not-found" && fullStateFallback) {
          await sdk.setDoc(ref, serializeForCloud(fullStateFallback, editorName));
        } else {
          throw err;
        }
      }
      pendingWrites = Math.max(0, pendingWrites - 1);
      emitStatus(pendingWrites > 0 ? "saving" : "synced", {
        updatedAt: nowIso,
        updatedBy: editorName || "旅伴",
        error: "",
      });
    } catch (err) {
      pendingWrites = Math.max(0, pendingWrites - 1);
      emitStatus("error", { error: `同步寫入失敗：${err?.code || err?.message || "離線"}` });
    }
  }

  async function pushFullState(fullState) {
    if (!activeRoomId) return;
    const targetRoom = activeRoomId;
    pendingWrites += 1;
    emitStatus("saving");
    const payload = serializeForCloud(fullState, editorName);
    try {
      const sdk = await loadFirebaseSdk();
      if (activeRoomId !== targetRoom) return;
      const ref = sdk.doc(sdk.db, "trips", targetRoom);
      await sdk.setDoc(ref, payload);
      pendingWrites = Math.max(0, pendingWrites - 1);
      emitStatus(pendingWrites > 0 ? "saving" : "synced", {
        updatedAt: payload.updatedAt,
        updatedBy: payload.updatedBy,
        error: "",
      });
    } catch (err) {
      pendingWrites = Math.max(0, pendingWrites - 1);
      emitStatus("error", { error: `整份同步失敗：${err?.code || err?.message || "離線"}` });
    }
  }

  return {
    connect,
    disconnect,
    pushPatch,
    pushFullState,
    isConnected: () => Boolean(activeRoomId),
    getRoomId: () => activeRoomId,
    getEditorName: () => editorName,
    setEditorName: (name) => {
      editorName = String(name || "").trim().slice(0, 24);
      setEditorName(editorName);
    },
    getStatus: () => ({ status, roomId: activeRoomId, updatedAt: lastUpdatedAt, updatedBy: lastUpdatedBy, error: lastError }),
  };
}
