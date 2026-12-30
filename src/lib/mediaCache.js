import {
  detectAudioMimeType,
  fetchDriveFileBuffer,
  getSavedSession,
  requestGoogleToken,
} from "./googleDrive";

const IDB_NAME = "music-player-offline-db";
const IDB_VERSION = 1;
const AUDIO_STORE = "audio_files";
const COVER_CACHE = "music-player-covers-v1";

const DRIVE_UC_HOST = ["drive", "usercontent", "google", "com"].join(".");
const DRIVE_MAIN_HOST = ["drive", "google", "com"].join(".");
const DOCS_MAIN_HOST = ["docs", "google", "com"].join(".");
const LH3_HOST = ["lh3", "googleusercontent", "com"].join(".");
const GAPI_HOST = ["www", "googleapis", "com"].join(".");

let dbPromise = null;
let persistGranted = false;

export function getDirectDriveAudioUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    `https://${DRIVE_UC_HOST}/download?id=${id}&export=download&confirm=t`,
    `https://${DRIVE_MAIN_HOST}/uc?export=download&id=${id}&confirm=t`,
    `https://${DOCS_MAIN_HOST}/uc?export=download&id=${id}`,
  ];
}

export function getDirectDriveVideoUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    `https://${DRIVE_UC_HOST}/download?id=${id}&export=download&confirm=t`,
    `https://${DRIVE_MAIN_HOST}/uc?export=download&id=${id}&confirm=t`,
    `https://${DOCS_MAIN_HOST}/uc?export=download&id=${id}`,
  ];
}

export function getDirectDriveCoverUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    `https://${DRIVE_MAIN_HOST}/thumbnail?id=${id}&sz=w512`,
    `https://${LH3_HOST}/d/${id}=w512`,
  ];
}

export async function requestPersistentStorage() {
  if (persistGranted) return true;
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return false;
  }
  try {
    if (navigator.storage.persisted) {
      const alreadyPersisted = await navigator.storage.persisted();
      if (alreadyPersisted) {
        persistGranted = true;
        return true;
      }
    }
    const granted = await navigator.storage.persist();
    if (granted) persistGranted = true;
    return granted;
  } catch {
    return false;
  }
}

function openOfflineDB() {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB не поддерживается браузером"));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, IDB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE)) {
        db.createObjectStore(AUDIO_STORE, { keyPath: "trackId" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error("Не удалось открыть IndexedDB"));
    };
  });

  return dbPromise;
}

export async function getCachedAudio(trackId) {
  if (!trackId) return null;
  const key = String(trackId);
  try {
    const db = await openOfflineDB();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, "readonly");
      const store = tx.objectStore(AUDIO_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!record || !record.blob) return null;
    const storedBlob = record.blob;
    const savedMime = (record.mimeType || "").trim();
    if (storedBlob instanceof Blob) {
      if (storedBlob.type && storedBlob.type.startsWith("audio/")) {
        return storedBlob;
      }
      const mimeType = savedMime.startsWith("audio/") ? savedMime : "audio/mp4";
      return new Blob([storedBlob], { type: mimeType });
    }
    if (storedBlob instanceof ArrayBuffer) {
      const mimeType = detectAudioMimeType(storedBlob, savedMime);
      return new Blob([storedBlob], { type: mimeType });
    }
    return null;
  } catch (err) {
    console.warn("Ошибка чтения аудио из IndexedDB:", err);
    return null;
  }
}
export async function saveCachedAudio(trackId, blob, mimeType = "") {
  if (!trackId || !blob) return;
  const key = String(trackId);
  const resolvedMime =
    (mimeType && mimeType.startsWith("audio/") && mimeType) ||
    (blob.type && blob.type.startsWith("audio/") && blob.type) ||
    "audio/mp4";
  const typedBlob =
    blob.type === resolvedMime ? blob : new Blob([blob], { type: resolvedMime });

  requestPersistentStorage();
  const db = await openOfflineDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readwrite");
    const store = tx.objectStore(AUDIO_STORE);
    const req = store.put({
      trackId: key,
      blob: typedBlob,
      mimeType: resolvedMime,
      size: typedBlob.size,
      savedAt: Date.now(),
    });
    req.onsuccess = () => resolve();
    req.onerror = () =>
      reject(req.error || new Error("Ошибка записи в IndexedDB"));
  });
}

export async function removeCachedAudio(trackId) {
  if (!trackId) return;
  const key = String(trackId);
  const db = await openOfflineDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readwrite");
    const store = tx.objectStore(AUDIO_STORE);
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getAllCachedTrackIds() {
  try {
    const db = await openOfflineDB();
    const keys = await new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, "readonly");
      const store = tx.objectStore(AUDIO_STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    return keys.map((k) => String(k));
  } catch (err) {
    console.warn("Ошибка получения списка кэшированных треков:", err);
    return [];
  }
}

export async function isAudioCached(trackId) {
  const blob = await getCachedAudio(trackId);
  return Boolean(blob);
}

export async function getCachedAudioIds() {
  const ids = await getAllCachedTrackIds();
  return new Set(ids);
}

export async function fetchAuthorizedDriveMediaBlob(fileId, accessToken, defaultMime = "audio/mp4") {
  if (!fileId || !accessToken) throw new Error("AUTH_REQUIRED");
  const apiUrl = `https://${GAPI_HOST}/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await fetch(apiUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401 || res.status === 403) throw new Error("AUTH_EXPIRED");
  if (!res.ok) throw new Error(`Ошибка Google Drive API (${res.status})`);
  const contentType = (res.headers.get("Content-Type") || "").toLowerCase();
  if (contentType.includes("text/html")) throw new Error("AUTH_EXPIRED");
  const buffer = await res.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) throw new Error("Пустой медиафайл с Google Диска");
  const mimeType = defaultMime.startsWith("video/")
    ? "video/mp4"
    : detectAudioMimeType(buffer, contentType);
  return { blob: new Blob([buffer], { type: mimeType }), mimeType };
}

export async function fetchAuthorizedDriveAudioBlob(fileId, accessToken) {
  return fetchAuthorizedDriveMediaBlob(fileId, accessToken, "audio/mp4");
}

export async function fetchAuthorizedDriveVideoBlob(fileId, accessToken) {
  return fetchAuthorizedDriveMediaBlob(fileId, accessToken, "video/mp4");
}

export async function fetchDirectDriveAudioBlob(driveAudioId) {
  for (const url of getDirectDriveAudioUrls(driveAudioId)) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const ct = (res.headers.get("Content-Type") || "").toLowerCase();
      if (ct.includes("text/html")) continue;
      const buffer = await res.arrayBuffer();
      if (!buffer || buffer.byteLength === 0) continue;
      const mimeType = detectAudioMimeType(buffer, ct);
      return { blob: new Blob([buffer], { type: mimeType }), mimeType };
    } catch {}
  }
  return null;
}

export async function downloadAndCacheTrack(
  trackId,
  driveAudioId,
  accessToken,
  { ownerEmail = "", onTokenUpdated = null, allowAuthPrompt = true } = {}
) {
  if (!trackId || !driveAudioId) throw new Error("Не указан ID трека или файла");
  await requestPersistentStorage();
  const savedSession = getSavedSession();
  let activeToken = accessToken || savedSession.accessToken || null;
  const emailHint = ownerEmail || savedSession.userEmail || "";
  if (activeToken) {
    try {
      const { blob, mimeType } = await fetchAuthorizedDriveAudioBlob(driveAudioId, activeToken);
      await saveCachedAudio(trackId, blob, mimeType);
      return blob;
    } catch (err) {
      if (err?.message !== "AUTH_EXPIRED" && err?.message !== "AUTH_REQUIRED") throw err;
      activeToken = null;
    }
  }
  if (allowAuthPrompt) {
    const freshToken = await requestGoogleToken({ prompt: "select_account", hint: emailHint, timeoutMs: 60_000 });
    if (onTokenUpdated) onTokenUpdated(freshToken);
    const { blob, mimeType } = await fetchAuthorizedDriveAudioBlob(driveAudioId, freshToken);
    await saveCachedAudio(trackId, blob, mimeType);
    return blob;
  }
  const direct = await fetchDirectDriveAudioBlob(driveAudioId);
  if (direct) {
    await saveCachedAudio(trackId, direct.blob, direct.mimeType);
    return direct.blob;
  }
  throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
}

export const downloadAndCacheAudio = downloadAndCacheTrack;

const coverMemoryUrls = new Map();

export async function getCoverObjectUrl(fileId, accessToken) {
  if (!fileId) return null;
  if (coverMemoryUrls.has(fileId)) return coverMemoryUrls.get(fileId);
  const key = new Request(`https://local-cache.internal{fileId}`);
  if ("caches" in window) {
    try {
      const cache = await caches.open(COVER_CACHE);
      const cached = await cache.match(key);
      if (cached) {
        const buffer = await cached.arrayBuffer();
        const mimeType = cached.headers.get("Content-Type") || "image/jpeg";
        const url = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
        coverMemoryUrls.set(fileId, url);
        return url;
      }
      if (accessToken) {
        try {
          const { buffer, contentType } = await fetchDriveFileBuffer(fileId, accessToken);
          const mimeType = contentType.startsWith("image/") ? contentType.split(";")[0].trim() : "image/jpeg";
          const blob = new Blob([buffer], { type: mimeType });
          await cache.put(key, new Response(blob, { headers: { "Content-Type": mimeType } }));
          const url = URL.createObjectURL(blob);
          coverMemoryUrls.set(fileId, url);
          return url;
        } catch {}
      }
    } catch {}
  }
  const directCover = getDirectDriveCoverUrls(fileId)[0] || null;
  if (directCover) coverMemoryUrls.set(fileId, directCover);
  return directCover;
}
