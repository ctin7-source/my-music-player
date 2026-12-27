import { detectAudioMimeType, fetchDriveFileBuffer } from "./googleDrive";

const IDB_NAME = "music-player-offline-db";
const IDB_VERSION = 1;
const AUDIO_STORE = "audio_files";

// Кэш обложек оставляем в Cache API для быстрого отображения миниатюр
const COVER_CACHE = "music-player-covers-v1";

let dbPromise = null;
let persistGranted = false;

/**
 * Запрашивает у браузера постоянное хранилище (Persistent Storage),
 * чтобы на Android и ПК система не удаляла кэш аудиофайлов автоматически.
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
 * Гарантирует корректный MIME-тип для стабильного воспроизведения на Android Chrome.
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

    // Запасной вариант, если старый движок вернул ArrayBuffer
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

  // При сохранении дополнительно запрашиваем Persistent Storage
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
 * Проверяет наличие конкретного трека в IndexedDB.
 */
export async function isAudioCached(trackId) {
  const blob = await getCachedAudio(trackId);
  return Boolean(blob);
}

/**
 * Совместимость со старым вызовом: возвращает Set сохранённых trackId из IndexedDB.
 */
export async function getCachedAudioIds() {
  const ids = await getAllCachedTrackIds();
  return new Set(ids);
}

/**
 * Скачивает аудиофайл с Google Диска, выставляет правильный MIME-тип
 * и сохраняет его в постоянное хранилище IndexedDB.
 */
export async function downloadAndCacheAudio(trackId, driveAudioId, accessToken) {
  if (!trackId || !driveAudioId) {
    throw new Error("Не указан ID трека или файла на Google Диске");
  }
  if (!accessToken) {
    throw new Error("AUTH_REQUIRED");
  }

  await requestPersistentStorage();

  const { buffer, contentType } = await fetchDriveFileBuffer(
    driveAudioId,
    accessToken
  );
  const mimeType = detectAudioMimeType(buffer, contentType);
  const blob = new Blob([buffer], { type: mimeType });

  await saveCachedAudio(trackId, blob, mimeType);
  return blob;
}

/**
 * Возвращает blob: URL для воспроизведения трека.
 * 1. Сначала проверяет IndexedDB (getCachedAudio) — мгновенный офлайн-запуск без Google Диска.
 * 2. Если трек не скачан — загружает поток с Google Диска и создаёт Blob с правильным MIME-типом.
 */
export async function getAudioObjectUrl(trackId, driveAudioId, accessToken) {
  if (trackId) {
    const localBlob = await getCachedAudio(trackId);
    if (localBlob) {
      return URL.createObjectURL(localBlob);
    }
  }

  if (!accessToken) {
    throw new Error("AUTH_REQUIRED");
  }

  const { buffer, contentType } = await fetchDriveFileBuffer(
    driveAudioId,
    accessToken
  );
  const mimeType = detectAudioMimeType(buffer, contentType);
  const blob = new Blob([buffer], { type: mimeType });
  return URL.createObjectURL(blob);
}

function coverKey(fileId) {
  return new Request(`https://local-cache.internal/cover/${fileId}`);
}

const coverMemoryUrls = new Map();

export async function getCoverObjectUrl(fileId, accessToken) {
  if (!fileId) return null;
  if (coverMemoryUrls.has(fileId)) return coverMemoryUrls.get(fileId);

  const key = coverKey(fileId);
  if ("caches" in window) {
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

    if (!accessToken) return null;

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
        new Response(blob, {
          headers: { "Content-Type": mimeType },
        })
      );
      const url = URL.createObjectURL(blob);
      coverMemoryUrls.set(fileId, url);
      return url;
    } catch {
      return null;
    }
  }

  return null;
}