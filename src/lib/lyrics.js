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

  // Убираем внешние японские или обычные кавычки, если вся строка обёрнута в них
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

  // Срезаем ведущие и висящие дефисы, тире, точки-разделители и слэши
  result = result
    .replace(/^[\s\-–—~•·|/\\:]+/, "")
    .replace(/[\s\-–—~•·|/\\:]+$/, "")
    .replace(/\s+/g, " ")
    .trim();

  return result;
}

/**
 * Очищает имя автора от канальных приписок (Ch. hololive, hololive3期生, [MV], Official, Topic и т.д.).
 */
function cleanArtistName(rawArtist) {
  let artist = stripAllBracketTags(rawArtist || "");

  // Отрезаем хвост после || или |
  const pipeParts = artist.split(/\|\||[|｜]/);
  if (pipeParts[0] && pipeParts[0].trim()) {
    artist = pipeParts[0];
  }

  // Удаляем канальные приписки YouTube / VTuber / агрегаторов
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
    // Суффиксы серий: - Part 1 of 11, Part 2, Pt. 1, Часть 1 из 5
    .replace(/\s*[-–—]?\s*\b(?:part|pt\.?)\s*\d+(?:\s*of\s*\d+)?\b/gi, " ")
    .replace(/\s*[-–—]?\s*часть\s*\d+(?:\s*из\s*\d+)?/gi, " ")
    // Русские и английские клиповые хвосты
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
 * Возвращает { title, artist } с очищенными значениями.
 */
export function cleanTrackMetadata(rawTitle, rawArtist) {
  const originalTitle = String(rawTitle || "").trim();
  let artist = cleanArtistName(rawArtist);

  // 1. Удаляем теги в [...], (...), 【...】, （...）
  let title = stripAllBracketTags(originalTitle);

  // 2. Отрезаем хвосты после || и | (сохраняем левую часть, если она не пуста)
  const pipeParts = title.split(/\|\||[|｜]/);
  if (pipeParts[0] && pipeParts[0].trim()) {
    title = pipeParts[0];
  } else {
    title = title.replace(/\|\||[|｜]/g, " ");
  }

  // 3. Удаляем суффиксы серий и клипов (- Part 1 of 11, Музыкальный клип и т.д.)
  title = stripClipAndSeriesSuffixes(title);

  // 4. Срезаем ведущие и висящие дефисы до проверки разделителей «Автор - Название»
  title = trimEdgesAndSpaces(title);

  // 5. Извлечение реального автора из «Исполнитель -- Название» / «Исполнитель - Название»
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
    // 6. Извлечение реального автора из «Название by Исполнитель» (например, «My Demons by Starset»)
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

  // Финальная зачистка краёв
  title = trimEdgesAndSpaces(title);

  // Запасной вариант, если исходное название состояло только из скобок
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

  // Учитываем глобальное смещение [offset:±ms], если оно указано в LRC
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

  // Если таймкодов нет — возвращаем обычный текст построчно (сохраняя пустые строки между куплетами как разделители)
  const plainLines = rawLines
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text) => ({ time: -1, text }));

  return { synced: false, lines: plainLines };
}

/**
 * Выбирает лучший результат из массива ответов lrclib.net /api/search,
 * отдавая строгий приоритет syncedLyrics и близости по длительности трека.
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

// Чтобы в рамках одной сессии не зацикливать повторные пустые запросы к lrclib.net для того же трека
const searchedTrackIdsInSession = new Set();

/**
 * Ищет текст на lrclib.net по очищенным метаданным (с приоритетом syncedLyrics)
 * и сразу сохраняет результат в колонку lyrics таблицы tracks в Supabase.
 */
export async function fetchAndSaveLyrics(track, { force = false } = {}) {
  if (!track) return null;

  const existingLyrics =
    typeof track.lyrics === "string" && track.lyrics.trim().length > 0
      ? track.lyrics
      : null;

  // 1. Если в Supabase уже сохранены синхронизированные LRC-таймкоды [mm:ss] — используем сразу
  if (!force && existingLyrics && hasLrcTimestamps(existingLyrics)) {
    return existingLyrics;
  }

  // Если в этой сессии мы уже пытались найти LRC и у трека уже есть обычный текст — возвращаем его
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
  let bestSynced = null;
  let bestPlain = null;

  try {
    // Шаг 1: Точный запрос /api/get по очищенным track_name и artist_name
    if (cleanArtist) {
      const getParams = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      const getRes = await fetch(
        `https://lrclib.net/api/get?${getParams.toString()}`
      );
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

    // Шаг 2: Структурированный поиск /api/search по track_name + artist_name
    if (!bestSynced && cleanArtist) {
      const structuredParams = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      const res = await fetch(
        `https://lrclib.net/api/search?${structuredParams.toString()}`
      );
      if (res.ok) {
        const results = await res.json();
        const picked = pickBestLrclibResult(results, targetDuration);
        if (picked.synced) bestSynced = picked.synced;
        if (!bestPlain && picked.plain) bestPlain = picked.plain;
      }
    }

    // Шаг 3: Общий поиск /api/search?q=artist+title
    if (!bestSynced) {
      const fullQuery = [cleanArtist, cleanTitle].filter(Boolean).join(" ");
      const searchRes = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(fullQuery)}`
      );
      if (searchRes.ok) {
        const results = await searchRes.json();
        const picked = pickBestLrclibResult(results, targetDuration);
        if (picked.synced) bestSynced = picked.synced;
        if (!bestPlain && picked.plain) bestPlain = picked.plain;
      }
    }

    // Шаг 4: Запасной поиск только по очищенному названию трека (если автор в YouTube не совпадал)
    if (!bestSynced && cleanArtist) {
      const titleOnlyParams = new URLSearchParams({ track_name: cleanTitle });
      const titleRes = await fetch(
        `https://lrclib.net/api/search?${titleOnlyParams.toString()}`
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

  // Приоритет: найденный syncedLyrics -> уже существующий текст из Supabase -> найденный plainLyrics
  const finalLyrics = bestSynced || existingLyrics || bestPlain || null;

  // Сохраняем в Supabase, если нашли новый текст или обновили обычный текст до синхронизированного LRC
  const shouldSave =
    Boolean(finalLyrics) && finalLyrics !== existingLyrics;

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