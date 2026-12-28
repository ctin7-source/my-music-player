import { supabase } from "./supabase";

// Регулярное выражение для проверки наличия LRC-таймкодов вида [00:12.34] или [00:12]
const LRC_TIMESTAMP_TEST_REGEX = /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/;

// Слова, после которых «by» является частью названия песни (например, «Stand by Me», «Side by Side»), а не автором
const BY_SPLIT_STOP_WORDS = new Set([
  "me",
  "you",
  "us",
  "them",
  "him",
  "her",
  "it",
  "myself",
  "yourself",
  "ourselves",
  "themselves",
  "side",
  "step",
  "one",
  "day",
  "night",
  "time",
  "now",
  "then",
  "chance",
  "heart",
  "far",
  "all",
  "fire",
  "design",
  "mistake",
  "law",
  "force",
  "hand",
  "your",
  "my",
  "the",
  "a",
  "an",
]);

const UNKNOWN_ARTIST_VALUES = new Set([
  "",
  "неизвестный исполнитель",
  "unknown artist",
  "unknown",
  "various artists",
]);

/**
 * Удаляет любые теги в обычных (...), [...], а также японских широких скобках 【...】 и （...）.
 * Выполняет несколько проходов на случай вложенных скобок.
 */
function stripAllBracketTags(text) {
  let result = String(text || "");
  for (let i = 0; i < 4; i++) {
    const next = result
      .replace(/【[^【】]*】/g, " ")
      .replace(/\[[^[\]]*\]/g, " ")
      .replace(/\([^()]*\)/g, " ")
      .replace(/（[^（）]*）/g, " ");
    if (next === result) break;
    result = next;
  }
  return result;
}

/**
 * Удаляет ведущие/висящие дефисы, тире, вертикальные черты и лишние пробелы.
 */
function trimEdgesAndSpaces(text) {
  let result = String(text || "")
    .replace(/\s+/g, " ")
    .trim();

  const quotePairs = [
    ["「", "」"],
    ["『", "』"],
    ['"', '"'],
    ["'", "'"],
  ];
  for (const [open, close] of quotePairs) {
    if (result.startsWith(open) && result.endsWith(close) && result.length > 2) {
      result = result.slice(1, -1).trim();
    }
  }

  result = result
    .replace(/^[\s\-–—~•·|/\\:]+/, "")
    .replace(/[\s\-–—~•·|/\\:]+$/, "")
    .replace(/\s+/g, " ")
    .trim();

  return result;
}

/**
 * Очищает имя автора от канальных приписок (Ch. hololive, Topic, Official, VEVO и т.д.).
 */
function cleanArtistName(rawArtist) {
  let artist = stripAllBracketTags(rawArtist || "");

  const pipeParts = artist.split(/\|\||[|｜]/);
  if (pipeParts[0] && pipeParts[0].trim()) {
    artist = pipeParts[0];
  }

  artist = artist
    .replace(/\bCh\.?\s*hololive[^\s,|/]*/gi, " ")
    .replace(/hololive[^\s,|/]*/gi, " ")
    .replace(/[-–—]\s*Topic\b/gi, " ")
    .replace(/\bTopic\b/gi, " ")
    .replace(/\bOfficial\s*(Music|Channel|Video|Audio)?\b/gi, " ")
    .replace(/\bVEVO\b/gi, " ")
    .replace(/\bCh\.?(?=\s|$)/gi, " ")
    .replace(/\bM\/?V\b/gi, " ");

  artist = trimEdgesAndSpaces(artist);

  if (UNKNOWN_ARTIST_VALUES.has(artist.toLowerCase())) {
    return "";
  }
  return artist;
}

/**
 * Удаляет суффиксы серий и клипов из названия трека.
 */
function stripClipAndSeriesSuffixes(rawTitle) {
  return String(rawTitle || "")
    .replace(/\s*[-–—]?\s*\b(?:part|pt\.?)\s*\d+(?:\s*of\s*\d+)?\b/gi, " ")
    .replace(/\s*[-–—]?\s*часть\s*\d+(?:\s*из\s*\d+)?/gi, " ")
    .replace(/\bмузыкальный\s+клип\b/gi, " ")
    .replace(/\bофициальный\s+клип\b/gi, " ")
    .replace(/\bаниме\s+клип\b/gi, " ")
    .replace(/\bofficial\s+(?:music\s+|lyric\s+|3d\s+|hd\s+)?(?:video|audio|mv)\b/gi, " ")
    .replace(/\b(?:former\s+fan\s+)?lyric(?:s)?\s+video\b/gi, " ")
    .replace(/\bmood\s+video\b/gi, " ")
    .replace(/\boriginal\s+(?:3d\s+)?(?:mv|song)\b/gi, " ")
    .replace(/\s*[-–—]?\s*\bM\/?V\b\s*$/gi, " ");
}

/**
 * Умная очистка названия и автора трека для точного поиска на lrclib.net.
 */
export function cleanTrackMetadata(rawTitle, rawArtist) {
  const originalTitle = String(rawTitle || "").trim();
  let artist = cleanArtistName(rawArtist);

  let title = stripAllBracketTags(originalTitle);

  const pipeParts = title.split(/\|\||[|｜]/);
  if (pipeParts[0] && pipeParts[0].trim()) {
    title = pipeParts[0];
  } else {
    title = title.replace(/\|\||[|｜]/g, " ");
  }

  title = stripClipAndSeriesSuffixes(title);
  title = trimEdgesAndSpaces(title);

  const dashSplitMatch = title.match(/^(.+?)\s*(?:--+|\s[-–—]\s|[—–])\s*(.+)$/);
  if (dashSplitMatch) {
    const leftCandidate = cleanArtistName(dashSplitMatch[1]);
    const rightCandidate = trimEdgesAndSpaces(
      stripClipAndSeriesSuffixes(dashSplitMatch[2])
    );

    if (leftCandidate && rightCandidate) {
      artist = leftCandidate;
      title = rightCandidate;
    }
  } else {
    const bySplitMatch = title.match(/^(.+?)\s+\bby\b\s+(.+)$/i);
    if (bySplitMatch) {
      const leftTitle = trimEdgesAndSpaces(bySplitMatch[1]);
      const rightArtistRaw = trimEdgesAndSpaces(bySplitMatch[2]);
      const rightFirstWord = rightArtistRaw.split(/\s+/)[0]?.toLowerCase() || "";
      const isStopPhrase =
        rightArtistRaw.split(/\s+/).length === 1 &&
        BY_SPLIT_STOP_WORDS.has(rightFirstWord);

      if (leftTitle && rightArtistRaw && !isStopPhrase) {
        const cleanedExtractedArtist = cleanArtistName(rightArtistRaw);
        if (cleanedExtractedArtist) {
          artist = cleanedExtractedArtist;
          title = leftTitle;
        }
      }
    }
  }

  title = trimEdgesAndSpaces(title);

  if (!title && originalTitle) {
    title = trimEdgesAndSpaces(
      originalTitle.replace(/[[\]()【】（）]/g, " ")
    );
  }

  return {
    title,
    artist,
  };
}
/**
 * Проверяет, содержит ли текст синхронизированные LRC-таймкоды [mm:ss].
 */
export function hasLrcTimestamps(text) {
  return Boolean(text && LRC_TIMESTAMP_TEST_REGEX.test(text));
}

/**
 * Форматирует время в секундах в стандартный тег LRC вида [mm:ss.xx] (для разметки на Пробел).
 */
export function formatLrcTimestamp(seconds) {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalCentis = Math.round(safe * 100);
  const mins = Math.floor(totalCentis / 6000);
  const secs = Math.floor((totalCentis % 6000) / 100);
  const centis = totalCentis % 100;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  const xx = String(centis).padStart(2, "0");
  return `[${mm}:${ss}.${xx}]`;
}

/**
 * Очищает массив строк текста от существующих LRC-таймкодов и служебных тегов перед новой разметкой на Пробел.
 */
export function stripLrcTimestamps(rawText) {
  if (!rawText) return [];
  const timeRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const metaTagRegex = /^\[(?:ar|ti|al|au|by|length|re|ve|tool|id|offset):.*\]$/i;

  return String(rawText)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !metaTagRegex.test(line))
    .map((line) => line.replace(timeRegex, "").trim())
    .filter(Boolean);
}

/**
 * Парсер формата .lrc ([00:12.34] Строка текста).
 * Разбивает синхронизированный текст на [{ time: seconds, text }].
 * Если таймкодов нет — возвращает { synced: false, lines: [{ time: -1, text }] }.
 */
export function parseLrc(lrcString) {
  if (!lrcString) return { synced: false, lines: [] };

  const rawLines = String(lrcString).split(/\r?\n/);
  const parsed = [];
  const timeRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const metaTagRegex = /^\[(?:ar|ti|al|au|by|length|re|ve|tool|id):.*\]$/i;

  let offsetSec = 0;
  for (const line of rawLines) {
    const offsetMatch = line.trim().match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (offsetMatch) {
      offsetSec = parseInt(offsetMatch[1], 10) / 1000;
    }
  }

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed || metaTagRegex.test(trimmed) || /^\[offset:/i.test(trimmed)) {
      continue;
    }

    const matches = [...trimmed.matchAll(timeRegex)];
    const text = trimmed.replace(timeRegex, "").trim();

    if (matches.length > 0 && text) {
      for (const match of matches) {
        const min = parseInt(match[1], 10);
        const sec = parseInt(match[2], 10);
        const msStr = match[3] || "0";
        let fraction = 0;
        if (msStr.length === 3) {
          fraction = parseInt(msStr, 10) / 1000;
        } else if (msStr.length === 2) {
          fraction = parseInt(msStr, 10) / 100;
        } else if (msStr.length === 1) {
          fraction = parseInt(msStr, 10) / 10;
        }

        const time = Math.max(0, min * 60 + sec + fraction + offsetSec);
        parsed.push({ time, text });
      }
    }
  }

  if (parsed.length > 0) {
    parsed.sort((a, b) => a.time - b.time);
    return { synced: true, lines: parsed };
  }

  const plainLines = rawLines
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text) => ({ time: -1, text }));

  return { synced: false, lines: plainLines };
}

/**
 * Выбирает лучший результат из массива ответов lrclib.net /api/search.
 */
function pickBestLrclibResult(results, targetDuration = 0) {
  if (!Array.isArray(results) || results.length === 0) {
    return { synced: null, plain: null };
  }

  const sortByDuration = (items) => {
    if (!Number.isFinite(targetDuration) || targetDuration <= 0) return items;
    return [...items].sort((a, b) => {
      const diffA = Number.isFinite(a?.duration)
        ? Math.abs(a.duration - targetDuration)
        : 9999;
      const diffB = Number.isFinite(b?.duration)
        ? Math.abs(b.duration - targetDuration)
        : 9999;
      return diffA - diffB;
    });
  };

  const syncedCandidates = sortByDuration(
    results.filter((r) => hasLrcTimestamps(r?.syncedLyrics))
  );
  const plainCandidates = sortByDuration(
    results.filter((r) => typeof r?.plainLyrics === "string" && r.plainLyrics.trim())
  );

  return {
    synced: syncedCandidates[0]?.syncedLyrics || null,
    plain: plainCandidates[0]?.plainLyrics || null,
  };
}

/**
 * Интерактивный поиск вариантов текста на lrclib.net для модального редактора текстов.
 * Возвращает отсортированный список (сначала LRC с таймкодами, затем обычные тексты).
 */
export async function searchLrclibCandidates(query, targetDuration = 0) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) return [];

  const apiBase = "https://" + "lrclib.net/api/search?q=";
  const res = await fetch(apiBase + encodeURIComponent(cleanQuery));
  if (!res.ok) {
    throw new Error(`Ошибка LRCLIB (${res.status})`);
  }

  const results = await res.json();
  if (!Array.isArray(results)) return [];

  const valid = results.filter(
    (r) =>
      hasLrcTimestamps(r?.syncedLyrics) ||
      (typeof r?.plainLyrics === "string" && r.plainLyrics.trim().length > 0)
  );

  return valid
    .map((r) => {
      const isSynced = hasLrcTimestamps(r?.syncedLyrics);
      const dur = Number(r?.duration) || 0;
      const durDiff =
        targetDuration > 0 && dur > 0 ? Math.abs(dur - targetDuration) : 9999;
      return {
        id: r.id || `${r.artistName || ""}_${r.trackName || ""}_${dur}`,
        trackName: r.trackName || r.name || "Без названия",
        artistName: r.artistName || "Неизвестный исполнитель",
        albumName: r.albumName || "",
        duration: dur,
        isSynced,
        lyrics: isSynced ? r.syncedLyrics.trim() : r.plainLyrics.trim(),
        durDiff,
      };
    })
    .sort((a, b) => {
      if (a.isSynced !== b.isSynced) return a.isSynced ? -1 : 1;
      return a.durDiff - b.durDiff;
    })
    .slice(0, 15);
}
/**
 * Сохраняет текст песни в колонку lyrics таблицы tracks в Supabase.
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

const searchedTrackIdsInSession = new Set();

/**
 * Ищет текст на lrclib.net по очищенным метаданным (с приоритетом syncedLyrics)
 * и сохраняет результат в колонку lyrics таблицы tracks (если canSaveToDatabase === true).
 */
export async function fetchAndSaveLyrics(
  track,
  { force = false, canSaveToDatabase = true } = {}
) {
  if (!track) return null;

  const existingLyrics =
    typeof track.lyrics === "string" && track.lyrics.trim().length > 0
      ? track.lyrics
      : null;

  if (!force && existingLyrics && hasLrcTimestamps(existingLyrics)) {
    return existingLyrics;
  }

  const trackKey = String(track.id);
  if (!force && searchedTrackIdsInSession.has(trackKey)) {
    return existingLyrics;
  }
  searchedTrackIdsInSession.add(trackKey);

  const { title: cleanTitle, artist: cleanArtist } = cleanTrackMetadata(
    track.title,
    track.artist
  );

  if (!cleanTitle) {
    return existingLyrics;
  }

  const targetDuration = Number(track.duration) || 0;
  const lrclibBase = "https://" + "lrclib.net/api/";
  let bestSynced = null;
  let bestPlain = null;

  try {
    if (cleanArtist) {
      const getParams = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      const getRes = await fetch(lrclibBase + "get?" + getParams.toString());
      if (getRes.ok) {
        const data = await getRes.json();
        if (hasLrcTimestamps(data?.syncedLyrics)) {
          bestSynced = data.syncedLyrics;
        }
        if (data?.plainLyrics && data.plainLyrics.trim()) {
          bestPlain = data.plainLyrics;
        }
      }
    }

    if (!bestSynced && cleanArtist) {
      const structuredParams = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      const res = await fetch(
        lrclibBase + "search?" + structuredParams.toString()
      );
      if (res.ok) {
        const results = await res.json();
        const picked = pickBestLrclibResult(results, targetDuration);
        if (picked.synced) bestSynced = picked.synced;
        if (!bestPlain && picked.plain) bestPlain = picked.plain;
      }
    }

    if (!bestSynced) {
      const fullQuery = [cleanArtist, cleanTitle].filter(Boolean).join(" ");
      const searchRes = await fetch(
        lrclibBase + "search?q=" + encodeURIComponent(fullQuery)
      );
      if (searchRes.ok) {
        const results = await searchRes.json();
        const picked = pickBestLrclibResult(results, targetDuration);
        if (picked.synced) bestSynced = picked.synced;
        if (!bestPlain && picked.plain) bestPlain = picked.plain;
      }
    }

    if (!bestSynced && cleanArtist) {
      const titleOnlyParams = new URLSearchParams({ track_name: cleanTitle });
      const titleRes = await fetch(
        lrclibBase + "search?" + titleOnlyParams.toString()
      );
      if (titleRes.ok) {
        const results = await titleRes.json();
        const picked = pickBestLrclibResult(results, targetDuration);
        if (picked.synced) bestSynced = picked.synced;
        if (!bestPlain && picked.plain) bestPlain = picked.plain;
      }
    }
  } catch (err) {
    console.error("Ошибка запроса lrclib.net:", err);
    return existingLyrics;
  }

  const finalLyrics = bestSynced || existingLyrics || bestPlain || null;
  const shouldSave =
    canSaveToDatabase && Boolean(finalLyrics) && finalLyrics !== existingLyrics;

  if (shouldSave) {
    try {
      await supabase
        .from("tracks")
        .update({ lyrics: finalLyrics })
        .eq("id", track.id);
    } catch (err) {
      console.warn("Не удалось сохранить текст в Supabase:", err);
    }
  }

  return finalLyrics;
}
