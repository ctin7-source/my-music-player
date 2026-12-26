import { fetchDriveFileBlob } from "./googleDrive";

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

export async function getAudioObjectUrl(fileId, accessToken) {
  const key = audioKey(fileId);
  if ("caches" in window) {
    const cache = await caches.open(AUDIO_CACHE);
    const cached = await cache.match(key);
    if (cached) {
      const blob = await cached.blob();
      return URL.createObjectURL(blob);
    }

    if (!accessToken) {
      throw new Error("AUTH_REQUIRED");
    }

    const blob = await fetchDriveFileBlob(fileId, accessToken);
    const response = new Response(blob, {
      headers: { "Content-Type": blob.type || "audio/mp4" },
    });
    await cache.put(key, response);
    return URL.createObjectURL(blob);
  }

  if (!accessToken) throw new Error("AUTH_REQUIRED");
  const blob = await fetchDriveFileBlob(fileId, accessToken);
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
      const blob = await cached.blob();
      const url = URL.createObjectURL(blob);
      coverMemoryUrls.set(fileId, url);
      return url;
    }

    if (!accessToken) return null;

    try {
      const blob = await fetchDriveFileBlob(fileId, accessToken);
      await cache.put(
        key,
        new Response(blob, {
          headers: { "Content-Type": blob.type || "image/jpeg" },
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
