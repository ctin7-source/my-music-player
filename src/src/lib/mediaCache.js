import { detectAudioMimeType, fetchDriveFileBuffer } from "./googleDrive";

const AUDIO_CACHE = "music-player-audio-v1";
const COVER_CACHE = "music-player-covers-v1";

function audioKey(fileId) {
  return new Request(`https://local-cache.internal/audio/${fileId}`);
}

function coverKey(fileId) {
  return new Request(`https://local-cache.internal/cover/${fileId}`);
}

export async function isAudioCached(fileId) {
  if (!("caches" in window) || !fileId) return false;
  const cache = await caches.open(AUDIO_CACHE);
  const match = await cache.match(audioKey(fileId));
  return Boolean(match);
}

export async function getCachedAudioIds(fileIds) {
  if (!("caches" in window)) return new Set();
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  const cachedUrls = new Set(keys.map((k) => k.url));
  const result = new Set();
  for (const id of fileIds) {
    if (cachedUrls.has(`https://local-cache.internal/audio/${id}`)) {
      result.add(id);
    }
  }
  return result;
}

/**
 * Возвращает blob: URL с гарантированно правильным аудио MIME-типом.
 * Сначала ищет в Cache API (играет офлайн даже без токена Google).
 */
export async function getAudioObjectUrl(fileId, accessToken) {
  const key = audioKey(fileId);

  if ("caches" in window) {
    const cache = await caches.open(AUDIO_CACHE);
    const cached = await cache.match(key);
    if (cached) {
      const buffer = await cached.arrayBuffer();
      const mimeType = detectAudioMimeType(
        buffer,
        cached.headers.get("Content-Type") || ""
      );
      const blob = new Blob([buffer], { type: mimeType });
      return URL.createObjectURL(blob);
    }

    if (!accessToken) {
      throw new Error("AUTH_REQUIRED");
    }

    const { buffer, contentType } = await fetchDriveFileBuffer(
      fileId,
      accessToken
    );
    const mimeType = detectAudioMimeType(buffer, contentType);
    const blob = new Blob([buffer], { type: mimeType });

    await cache.put(
      key,
      new Response(blob, {
        headers: { "Content-Type": mimeType },
      })
    );
    return URL.createObjectURL(blob);
  }

  if (!accessToken) throw new Error("AUTH_REQUIRED");
  const { buffer, contentType } = await fetchDriveFileBuffer(
    fileId,
    accessToken
  );
  const mimeType = detectAudioMimeType(buffer, contentType);
  const blob = new Blob([buffer], { type: mimeType });
  return URL.createObjectURL(blob);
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
      const mimeType =
        cached.headers.get("Content-Type") || "image/jpeg";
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
