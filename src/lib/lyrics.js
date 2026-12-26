import { supabase } from "./supabase";

/**
 * Разбирает LRC-строку формата [mm:ss.xx] Текст в массив [{ time, text }]
 */
export function parseLrc(lrcString) {
  if (!lrcString) return { synced: false, lines: [] };

  const rawLines = lrcString.split(/\r?\n/);
  const parsed = [];
  const timeRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const line of rawLines) {
    const matches = [...line.matchAll(timeRegex)];
    const text = line.replace(timeRegex, "").trim();

    if (matches.length > 0 && text) {
      for (const match of matches) {
        const min = parseInt(match[1], 10);
        const sec = parseInt(match[2], 10);
        const msStr = match[3] || "0";
        const ms =
          msStr.length === 3
            ? parseInt(msStr, 10) / 1000
            : parseInt(msStr, 10) / 100;
        parsed.push({
          time: min * 60 + sec + ms,
          text,
        });
      }
    }
  }

  if (parsed.length > 0) {
    parsed.sort((a, b) => a.time - b.time);
    return { synced: true, lines: parsed };
  }

  // Если меток времени нет — возвращаем обычный текст построчно
  const plainLines = rawLines
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text) => ({ time: -1, text }));

  return { synced: false, lines: plainLines };
}

/**
 * Сохраняет введённый вручную текст в колонку lyrics таблицы tracks
 */
export async function saveTrackLyrics(trackId, lyricsText) {
  const cleaned = (lyricsText || "").trim();
  const valueToSave = cleaned.length > 0 ? cleaned : null;

  const { error } = await supabase
    .from("tracks")
    .update({ lyrics: valueToSave })
    .eq("id", trackId);

  if (error) {
    throw new Error(error.message);
  }

  return valueToSave;
}

/**
 * Сначала проверяет колонку lyrics, иначе ищет на lrclib.net и сохраняет в Supabase
 */
export async function fetchAndSaveLyrics(track) {
  if (track.lyrics && track.lyrics.trim().length > 0) {
    return track.lyrics;
  }

  const cleanTitle = track.title
    .replace(/\(official.*?\)|\[official.*?\]|\(lyrics.*?\)/gi, "")
    .trim();
  const cleanArtist =
    track.artist === "Неизвестный исполнитель" ? "" : track.artist.trim();

  let foundLrc = null;

  try {
    if (cleanArtist) {
      const params = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        foundLrc = data.syncedLyrics || data.plainLyrics || null;
      }
    }

    if (!foundLrc) {
      const q = [cleanArtist, cleanTitle].filter(Boolean).join(" ");
      const searchRes = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`
      );
      if (searchRes.ok) {
        const results = await searchRes.json();
        if (Array.isArray(results) && results.length > 0) {
          const withSynced = results.find((r) => r.syncedLyrics);
          foundLrc =
            withSynced?.syncedLyrics ||
            results[0]?.syncedLyrics ||
            results[0]?.plainLyrics ||
            null;
        }
      }
    }
  } catch (err) {
    console.error("Ошибка запроса lrclib.net:", err);
    return null;
  }

  if (foundLrc) {
    await supabase
      .from("tracks")
      .update({ lyrics: foundLrc })
      .eq("id", track.id);
  }

  return foundLrc;
}
