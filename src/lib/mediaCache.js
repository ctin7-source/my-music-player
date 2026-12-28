import {
  detectAudioMimeType,
  fetchDriveFileBuffer,
  getSavedSession,
  requestGoogleToken,
} from "./googleDrive";

const IDB_NAME = "music-player-offline-db";
const IDB_VERSION = 1;
const AUDIO_STORE = "audio_files";

// Кэш обложек в Cache API для быстрого отображения миниатюр
const COVER_CACHE = "music-player-covers-v1";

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
 * Скачивает аудиофайл через официальный CORS-совместимый Google Drive API v3
 * (`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`) с Bearer-токеном.
 */
export async function fetchAuthorizedDriveAudioBlob(fileId, accessToken) {
  if (!fileId || !accessToken) {
    throw new Error("AUTH_REQUIRED");
  }

  const apiUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    fileId
  )}?alt=media`;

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
 * Используется только как резерв, когда интерактивный запрос токена отключён.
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
 * Скачивает трек на устройство в постоянное хранилище IndexedDB по клику пользователя:
 * 1) Сразу использует официальный Google Drive API (`drive/v3/files/{id}?alt=media` с `Authorization: Bearer ...`),
 *    чтобы избежать красных ошибок 403 Forbidden и CORS от `drive.google.com/uc` в консоли;
 * 2) Если токена нет или он истёк (401/403) — автоматически запрашивает свежий токен
 *    в рамках этого клика пользователя и сразу повторяет скачивание, чтобы оно срабатывало с первого раза.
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

  // 1. Если токен уже есть — сразу качаем через официальный Google Drive API без 403/CORS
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
      // Токен истёк — запросим свежий ниже в рамках клика пользователя
      activeToken = null;
    }
  }

  // 2. Если токена нет (или он истёк) — запрашиваем токен по клику пользователя и качаем через Drive API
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

  // 3. Неинтерактивный резерв (если allowAuthPrompt === false)
  const direct = await fetchDirectDriveAudioBlob(driveAudioId);
  if (direct) {
    await saveCachedAudio(trackId, direct.blob, direct.mimeType);
    return direct.blob;
  }

  throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
}

// Совместимый алиас для существующих импортов
export const downloadAndCacheAudio = downloadAndCacheTrack;

/**
 * Возвращает blob: URL для воспроизведения трека (IndexedDB -> Drive API при наличии токена -> прямые ссылки).
 */
export async function getAudioObjectUrl(trackId, driveAudioId, accessToken) {
  if (trackId) {
    const localBlob = await getCachedAudio(trackId);
    if (localBlob) {
      return URL.createObjectURL(localBlob);
    }
  }

  const token = accessToken || getSavedSession().accessToken || null;
  if (driveAudioId && token) {
    try {
      const { blob } = await fetchAuthorizedDriveAudioBlob(driveAudioId, token);
      return URL.createObjectURL(blob);
    } catch {
      // Переходим к резервному варианту
    }
  }

  if (driveAudioId) {
    const direct = await fetchDirectDriveAudioBlob(driveAudioId);
    if (direct) {
      return URL.createObjectURL(direct.blob);
    }
  }

  throw new Error("DRIVE_PRIVATE_ACCESS_DENIED");
}

function coverKey(fileId) {
  return new Request(`https://local-cache.internal/cover/${fileId}`);
}

const coverMemoryUrls = new Map();

/**
 * Возвращает URL обложки трека:
 * 1) Из памяти или Cache API;
 * 2) При наличии токена — кэширует через Drive API;
 * 3) Иначе — прямая ссылка миниатюры Google Drive без требования OAuth.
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

  const directCover = getDirectDriveCoverUrls(fileId)[0] || null;
  if (directCover) {
    coverMemoryUrls.set(fileId, directCover);
  }
  return directCover;
}