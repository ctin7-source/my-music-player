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
const MAX_COVER_MEMORY_ENTRIES = 120;

let dbPromise = null;
let persistGranted = false;

/**
 * Возвращает список прямых/резервных ссылок Google Drive для потокового воспроизведения
 * через тег <audio> без требования браузерного OAuth-токена.
 */
export function getDirectDriveAudioUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    "https://drive.usercontent.google.com/download?id=" + id + "&export=download&confirm=t",
    "https://drive.google.com/uc?export=download&id=" + id + "&confirm=t",
    "https://docs.google.com/uc?export=download&id=" + id,
  ];
}

/**
 * Возвращает прямые ссылки на миниатюру/обложку Google Drive без OAuth-токена.
 */
export function getDirectDriveCoverUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    "https://drive.google.com/thumbnail?id=" + id + "&sz=w512",
    "https://lh3.googleusercontent.com/d/" + id + "=w512",
  ];
}

/**
 * Запрашивает у браузера постоянное хранилище (Persistent Storage),
 * чтобы система не удаляла скачанные в IndexedDB треки.
 */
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

/**
 * Открывает (или переиспользует) соединение с IndexedDB.
 */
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

/**
 * Возвращает сохранённый в IndexedDB аудио Blob по trackId или null.
 */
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

/**
 * Сохраняет аудио Blob в IndexedDB без ограничения по времени.
 */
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

/**
 * Удаляет трек из офлайн-хранилища IndexedDB по его ID.
 */
export async function removeCachedAudio(trackId) {
  if (!trackId) return;
  const key = String(trackId);

  try {
    const db = await openOfflineDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, "readwrite");
      const store = tx.objectStore(AUDIO_STORE);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("Ошибка удаления трека из IndexedDB:", err);
    throw err;
  }
}
/**
 * Возвращает массив ID всех треков, сохранённых в IndexedDB.
 */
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

/**
 * Скачивает аудиофайл через официальный CORS-совместимый Google Drive API v3
 * с Bearer-токеном.
 */
export async function fetchAuthorizedDriveAudioBlob(fileId, accessToken) {
  if (!fileId || !accessToken) {
    throw new Error("AUTH_REQUIRED");
  }

  const encodedId = encodeURIComponent(fileId);
  const apiBase = "https://" + "www.googleapis.com" + "/drive/v3/files/";
  const apiUrl = apiBase + encodedId + "?alt=media";

  const res = await fetch(apiUrl, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error("AUTH_EXPIRED");
  }

  if (!res.ok) {
    throw new Error(`Ошибка Google Drive API (${res.status})`);
  }

  const contentType = (res.headers.get("Content-Type") || "").toLowerCase();
  if (contentType.includes("text/html")) {
    throw new Error("AUTH_EXPIRED");
  }

  const buffer = await res.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) {
    throw new Error("Получен пустой аудиофайл с Google Диска");
  }

  const mimeType = detectAudioMimeType(buffer, contentType);
  return {
    blob: new Blob([buffer], { type: mimeType }),
    mimeType,
  };
}

/**
 * Пытается скачать аудио Blob по прямым ссылкам Google Drive без OAuth-токена.
 */
export async function fetchDirectDriveAudioBlob(driveAudioId) {
  const urls = getDirectDriveAudioUrls(driveAudioId);
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const contentType = (res.headers.get("Content-Type") || "").toLowerCase();
      if (contentType.includes("text/html")) continue;
      const buffer = await res.arrayBuffer();
      if (!buffer || buffer.byteLength === 0) continue;
      const mimeType = detectAudioMimeType(buffer, contentType);
      return {
        blob: new Blob([buffer], { type: mimeType }),
        mimeType,
      };
    } catch {
      // Переходим к следующей резервной ссылке
    }
  }
  return null;
}

/**
 * Скачивает трек на устройство в постоянное хранилище IndexedDB по клику пользователя.
 */
export async function downloadAndCacheTrack(
  trackId,
  driveAudioId,
  accessToken,
  { ownerEmail = "", onTokenUpdated = null, allowAuthPrompt = true } = {}
) {
  if (!trackId || !driveAudioId) {
    throw new Error("Не указан ID трека или файла на Google Диске");
  }

  await requestPersistentStorage();

  const savedSession = getSavedSession();
  let activeToken = accessToken || savedSession.accessToken || null;
  const emailHint = ownerEmail || savedSession.userEmail || "";

  if (activeToken) {
    try {
      const { blob, mimeType } = await fetchAuthorizedDriveAudioBlob(
        driveAudioId,
        activeToken
      );
      await saveCachedAudio(trackId, blob, mimeType);
      return blob;
    } catch (err) {
      if (err?.message !== "AUTH_EXPIRED" && err?.message !== "AUTH_REQUIRED") {
        throw err;
      }
      activeToken = null;
    }
  }

  if (allowAuthPrompt) {
    const freshToken = await requestGoogleToken({
      prompt: "select_account",
      hint: emailHint,
      timeoutMs: 60_000,
    });

    if (onTokenUpdated) {
      onTokenUpdated(freshToken);
    }

    const { blob, mimeType } = await fetchAuthorizedDriveAudioBlob(
      driveAudioId,
      freshToken
    );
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

function coverKey(fileId) {
  return new Request("https://" + "local-cache.internal/cover/" + fileId);
}

const coverMemoryUrls = new Map();
const coverInflight = new Map();

function rememberCoverMemoryUrl(fileId, url) {
  if (coverMemoryUrls.has(fileId)) {
    const prev = coverMemoryUrls.get(fileId);
    coverMemoryUrls.delete(fileId);
    if (prev && prev !== url && prev.startsWith("blob:")) {
      try {
        setTimeout(() => { try { setTimeout(() => { try { URL.revokeObjectURL(prev); } catch {} }, 10000); } catch {} }, 10000);
      } catch {
        // Игнорируем ошибку освобождения старого Blob URL
      }
    }
  }
  coverMemoryUrls.set(fileId, url);

  while (coverMemoryUrls.size > MAX_COVER_MEMORY_ENTRIES) {
    const oldestKey = coverMemoryUrls.keys().next().value;
    const oldestUrl = coverMemoryUrls.get(oldestKey);
    coverMemoryUrls.delete(oldestKey);
    if (oldestUrl && oldestUrl.startsWith("blob:")) {
      try {
        setTimeout(() => { try { setTimeout(() => { try { URL.revokeObjectURL(oldestUrl); } catch {} }, 10000); } catch {} }, 10000);
      } catch {
        // Игнорируем
      }
    }
  }
}

/**
 * Очищает оперативный LRU-кэш обложек и освобождает все blob: URL (вызывается при выходе).
 */
export function clearCoverMemoryCache() {
  for (const url of coverMemoryUrls.values()) {
    if (url && url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Игнорируем
      }
    }
  }
  coverMemoryUrls.clear();
}

/**
 * Возвращает URL обложки трека с LRU-защитой от утечки памяти.
 */
export async function getCoverObjectUrl(fileId, accessToken) {
  if (!fileId) return null;
  if (coverMemoryUrls.has(fileId)) {
    const cachedUrl = coverMemoryUrls.get(fileId);
    coverMemoryUrls.delete(fileId);
    coverMemoryUrls.set(fileId, cachedUrl);
    return cachedUrl;
  }

  if (coverInflight.has(fileId)) return coverInflight.get(fileId);
  const job = _loadCoverInternal(fileId, accessToken).finally(() => coverInflight.delete(fileId));
  coverInflight.set(fileId, job);
  return job;
}

async function _loadCoverInternal(fileId, accessToken) {
  const key = coverKey(fileId);

  if (typeof window !== "undefined" && "caches" in window) {
    try {
      const cache = await caches.open(COVER_CACHE);
      const cached = await cache.match(key);
      if (cached) {
        const buffer = await cached.arrayBuffer();
        const mimeType = cached.headers.get("Content-Type") || "image/jpeg";
        const blob = new Blob([buffer], { type: mimeType });
        const url = URL.createObjectURL(blob);
        rememberCoverMemoryUrl(fileId, url);
        return url;
      }

      if (false && accessToken) {
        try {
          const { buffer, contentType } = await fetchDriveFileBuffer(
            fileId,
            accessToken
          );
          const mimeType = contentType.startsWith("image/")
            ? contentType.split(";")[0].trim()
            : "image/jpeg";
          const blob = new Blob([buffer], { type: mimeType });
          await cache.put(
            key,
            new Response(blob, { headers: { "Content-Type": mimeType } })
          );
          const url = URL.createObjectURL(blob);
          rememberCoverMemoryUrl(fileId, url);
          return url;
        } catch {
          // Если токен истёк — переходим к прямой ссылке без OAuth
        }
      }
    } catch {
      // Переходим к прямой ссылке
    }
  }

  const directCover = getDirectDriveCoverUrls(fileId)[0] || null;
  if (directCover) {
    rememberCoverMemoryUrl(fileId, directCover);
  }
  return directCover;
}
