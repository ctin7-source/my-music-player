import { detectAudioMimeType, fetchDriveFileBuffer } from "./googleDrive";

const IDB_NAME = "music-player-offline-db";
const IDB_VERSION = 1;
const AUDIO_STORE = "audio_files";

// Кэш обложек в Cache API для быстрого отображения миниатюр
const COVER_CACHE = "music-player-covers-v1";

let dbPromise = null;
let persistGranted = false;

/**
 * Возвращает список прямых/резервных ссылок Google Drive для воспроизведения
 * и скачивания без требования браузерного OAuth-токена.
 */
export function getDirectDriveAudioUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
    `https://drive.google.com/uc?export=download&id=${id}&confirm=t`,
    `https://docs.google.com/uc?export=download&id=${id}`,
  ];
}

/**
 * Возвращает прямые ссылки на миниатюру/обложку Google Drive без OAuth-токена.
 */
export function getDirectDriveCoverUrls(driveFileId) {
  if (!driveFileId) return [];
  const id = encodeURIComponent(driveFileId);
  return [
    `https://drive.google.com/thumbnail?id=${id}&sz=w512`,
    `https://lh3.googleusercontent.com/d/${id}=w512`,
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

export async function isAudioCached(trackId) {
  const blob = await getCachedAudio(trackId);
  return Boolean(blob);
}

export async function getCachedAudioIds() {
  const ids = await getAllCachedTrackIds();
  return new Set(ids);
}

/**
 * Пытается скачать аудио Blob напрямую по резервным ссылкам Google Drive без OAuth-токена.
 * Возвращает { blob, mimeType } при успехе или null, если файл приватный / заблокирован CORS.
 */
export async function fetchDirectDriveAudioBlob(driveAudioId) {
  const urls = getDirectDriveAudioUrls(driveAudioId);
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const contentType = (res.headers.get("Content-Type") || "").toLowerCase();
      // Если Google Drive вернул HTML-страницу входа (приватный файл) — пропускаем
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
 * Скачивает аудиофайл в постоянное хранилище IndexedDB:
 * 1) Сначала всегда пробует прямые/резервные ссылки Google Drive без OAuth-токена;
 * 2) Если они недоступны (приватный файл или CORS) и есть accessToken — использует Drive API;
 * 3) Если доступа нет (401/403) — выбрасывает DRIVE_PRIVATE_ACCESS_DENIED.
 */
export async function downloadAndCacheAudio(trackId, driveAudioId, accessToken) {
  if (!trackId || !driveAudioId) {
    throw new Error("Не указан ID трека или файла на Google Диске");
  }

  await requestPersistentStorage();

  // 1. Сначала пробуем прямые ссылки без OAuth
  const direct = await fetchDirectDriveAudioBlob(driveAudioId);
  if (direct) {
    await saveCachedAudio(trackId, direct.blob, direct.mimeType);
    return direct.blob;
  }

  // 2. Фоллбэк на OAuth API (только если токен уже есть, без автоматических всплывающих окон)
  if (!accessToken) {
    throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
  }

  try {
    const { buffer, contentType } = await fetchDriveFileBuffer(
      driveAudioId,
      accessToken
    );
    const mimeType = detectAudioMimeType(buffer, contentType);
    const blob = new Blob([buffer], { type: mimeType });
    await saveCachedAudio(trackId, blob, mimeType);
    return blob;
  } catch (err) {
    const msg = String(err?.message || "");
    if (
      msg === "AUTH_REQUIRED" ||
      msg === "AUTH_EXPIRED" ||
      msg.includes("401") ||
      msg.includes("403")
    ) {
      throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
    }
    throw err;
  }
}

/**
 * Возвращает blob: URL для воспроизведения трека (IndexedDB -> прямые ссылки -> OAuth при наличии токена).
 */
export async function getAudioObjectUrl(trackId, driveAudioId, accessToken) {
  if (trackId) {
    const localBlob = await getCachedAudio(trackId);
    if (localBlob) {
      return URL.createObjectURL(localBlob);
    }
  }

  if (driveAudioId) {
    const direct = await fetchDirectDriveAudioBlob(driveAudioId);
    if (direct) {
      return URL.createObjectURL(direct.blob);
    }
  }

  if (!accessToken) {
    throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
  }

  try {
    const { buffer, contentType } = await fetchDriveFileBuffer(
      driveAudioId,
      accessToken
    );
    const mimeType = detectAudioMimeType(buffer, contentType);
    const blob = new Blob([buffer], { type: mimeType });
    return URL.createObjectURL(blob);
  } catch (err) {
    const msg = String(err?.message || "");
    if (
      msg === "AUTH_REQUIRED" ||
      msg === "AUTH_EXPIRED" ||
      msg.includes("401") ||
      msg.includes("403")
    ) {
      throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
    }
    throw err;
  }
}

function coverKey(fileId) {
  return new Request(`https://local-cache.internal/cover/${fileId}`);
}

const coverMemoryUrls = new Map();

/**
 * Возвращает URL обложки трека:
 * 1) Из памяти или Cache API;
 * 2) Если в кэше нет — пробует прямую ссылку Google Drive (без требования OAuth);
 * 3) При наличии токена — кэширует через Drive API.
 */
export async function getCoverObjectUrl(fileId, accessToken) {
  if (!fileId) return null;
  if (coverMemoryUrls.has(fileId)) return coverMemoryUrls.get(fileId);

  const key = coverKey(fileId);

  if ("caches" in window) {
    try {
      const cache = await caches.open(COVER_CACHE);
      const cached = await cache.match(key);
      if (cached) {
        const buffer = await cached.arrayBuffer();
        const mimeType = cached.headers.get("Content-Type") || "image/jpeg";
        const blob = new Blob([buffer], { type: mimeType });
        const url = URL.createObjectURL(blob);
        coverMemoryUrls.set(fileId, url);
        return url;
      }

      if (accessToken) {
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
          coverMemoryUrls.set(fileId, url);
          return url;
        } catch {
          // Если токен истёк — переходим к прямой ссылке без OAuth
        }
      }
    } catch {
      // Переходим к прямой ссылке
    }
  }

  // Прямая ссылка миниатюры Google Drive (работает в <img> без OAuth-токена)
  const directCover = getDirectDriveCoverUrls(fileId)[0] || null;
  if (directCover) {
    coverMemoryUrls.set(fileId, directCover);
  }
  return directCover;
}