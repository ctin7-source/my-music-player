from pathlib import Path

LYRICS_LIB = r'''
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
'''

LYRICS_VIEW = r'''
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Minimize2, Pencil, Check, X } from "lucide-react";
import { fetchAndSaveLyrics, parseLrc, saveTrackLyrics } from "../lib/lyrics";

export default function LyricsView({
  track,
  currentTime,
  onSeek,
  onClose,
  onLyricsLoaded,
}) {
  const [loading, setLoading] = useState(false);
  const [rawLyrics, setRawLyrics] = useState(track?.lyrics || null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const activeLineRef = useRef(null);

  useEffect(() => {
    let active = true;
    if (!track) return;

    setIsEditing(false);
    setSaveError("");

    // 1. В первую очередь показываем текст из колонки lyrics в Supabase
    if (track.lyrics && track.lyrics.trim().length > 0) {
      setRawLyrics(track.lyrics);
      setLoading(false);
      return;
    }

    // 2. Если в базе пусто — ищем на lrclib.net и сохраняем в lyrics
    setLoading(true);
    setRawLyrics(null);
    fetchAndSaveLyrics(track).then((found) => {
      if (!active) return;
      setRawLyrics(found);
      setLoading(false);
      if (found) onLyricsLoaded(track.id, found);
    });

    return () => {
      active = false;
    };
  }, [track?.id]);

  const parsed = useMemo(() => parseLrc(rawLyrics), [rawLyrics]);

  const activeIndex = useMemo(() => {
    if (!parsed.synced || parsed.lines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < parsed.lines.length; i++) {
      if (currentTime >= parsed.lines[i].time) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [parsed, currentTime]);

  useEffect(() => {
    if (!isEditing && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [activeIndex, isEditing]);

  const handleOpenEditor = () => {
    setDraftText(rawLyrics || "");
    setSaveError("");
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setSaveError("");
  };

  const handleSave = async () => {
    if (!track) return;
    setIsSaving(true);
    setSaveError("");

    try {
      const saved = await saveTrackLyrics(track.id, draftText);
      setRawLyrics(saved);
      onLyricsLoaded(track.id, saved);
      setIsEditing(false);
    } catch (err) {
      setSaveError("Не удалось сохранить в Supabase: " + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0F0F0F] flex flex-col">
      {/* Верхняя панель: трек + кнопка редактирования / сохранения */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 md:px-6 py-3.5 border-b border-[#2A2A2A] bg-[#0F0F0F]">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-[#FFFFFF] truncate">
            {track?.title}
          </div>
          <div className="text-xs text-[#8A8A8A] truncate">{track?.artist}</div>
        </div>

        {!isEditing ? (
          <button
            type="button"
            onClick={handleOpenEditor}
            className="flex items-center gap-2 px-3 py-2 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors shrink-0"
          >
            <Pencil size={14} strokeWidth={1.75} />
            <span>Редактировать / Добавить текст</span>
          </button>
        ) : (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] disabled:opacity-40 transition-colors"
            >
              <X size={14} strokeWidth={1.75} />
              <span>Отмена</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#FFFFFF] text-[#0F0F0F] hover:bg-[#E0E0E0] disabled:opacity-40 transition-colors"
            >
              <Check size={14} strokeWidth={2} />
              <span>{isSaving ? "Сохранение..." : "Сохранить"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Режим редактирования текста */}
      {isEditing ? (
        <div className="flex-1 flex flex-col px-4 md:px-16 py-6 max-w-4xl w-full mx-auto min-h-0">
          {saveError && (
            <div className="mb-3 px-3 py-2 bg-[#181818] border border-[#2A2A2A] text-xs text-[#FFFFFF]">
              {saveError}
            </div>
          )}

          <div className="text-xs text-[#8A8A8A] mb-2">
            Можно вставить обычный текст или LRC с таймкодами вида [00:15.00] Строка.
          </div>

          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="Вставь или введи текст песни..."
            autoFocus
            className="flex-1 w-full p-4 bg-[#181818] border border-[#2A2A2A] text-sm md:text-base text-[#F5F5F5] placeholder-[#666666] leading-relaxed resize-none focus:outline-none focus:border-[#8A8A8A] font-mono"
          />

          <div className="flex items-center justify-end gap-2 mt-4 pb-14">
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={isSaving}
              className="px-4 py-2 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] disabled:opacity-40 transition-colors"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="px-5 py-2 text-xs font-medium bg-[#FFFFFF] text-[#0F0F0F] hover:bg-[#E0E0E0] disabled:opacity-40 transition-colors"
            >
              {isSaving ? "Сохранение..." : "Сохранить"}
            </button>
          </div>
        </div>
      ) : (
        /* Режим просмотра чистого крупного текста (без обложки) */
        <div className="flex-1 overflow-y-auto px-6 md:px-16 py-12">
          {loading && (
            <div className="text-lg text-[#8A8A8A]">Поиск текста песни...</div>
          )}

          {!loading && parsed.lines.length === 0 && (
            <div className="max-w-xl space-y-4">
              <div className="text-lg text-[#8A8A8A]">
                Текст для этого трека не найден на lrclib.net.
              </div>
              <button
                type="button"
                onClick={handleOpenEditor}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#FFFFFF] hover:bg-[#202020] transition-colors"
              >
                <Pencil size={14} strokeWidth={1.75} />
                <span>Добавить текст вручную</span>
              </button>
            </div>
          )}

          {!loading && parsed.lines.length > 0 && (
            <div className="max-w-3xl mx-auto space-y-5 pb-32">
              {parsed.lines.map((line, idx) => {
                const isCurrent = parsed.synced && idx === activeIndex;
                const isPast = parsed.synced && idx < activeIndex;
                return (
                  <p
                    key={`${idx}-${line.time}`}
                    ref={isCurrent ? activeLineRef : null}
                    onClick={() =>
                      parsed.synced && line.time >= 0 && onSeek(line.time)
                    }
                    className={`text-2xl md:text-4xl leading-snug font-semibold transition-colors ${
                      parsed.synced ? "cursor-pointer" : ""
                    } ${
                      isCurrent
                        ? "text-[#FFFFFF]"
                        : isPast
                        ? "text-[#4A4A4A] hover:text-[#8A8A8A]"
                        : parsed.synced
                        ? "text-[#666666] hover:text-[#A0A0A0]"
                        : "text-[#D4D4D4]"
                    }`}
                  >
                    {line.text}
                  </p>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Кнопка сворачивания текста в правом нижнем углу */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Свернуть текст"
        title="Вернуться к списку треков"
        className="fixed bottom-6 right-6 w-12 h-12 flex items-center justify-center bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#2A2A2A] hover:text-[#FFFFFF] transition-colors"
      >
        <Minimize2 size={20} strokeWidth={1.75} />
      </button>
    </div>
  );
}
'''


def main():
    cwd = Path.cwd()
    lib_path = cwd / "src" / "lib" / "lyrics.js"
    view_path = cwd / "src" / "components" / "LyricsView.jsx"
    app_path = cwd / "src" / "App.jsx"

    if not app_path.exists():
        raise SystemExit("Ошибка: запусти скрипт внутри папки music-player-pwa.")

    lib_path.write_text(LYRICS_LIB.lstrip("\n"), encoding="utf-8")
    print(f"Обновлён файл: {lib_path}")

    view_path.write_text(LYRICS_VIEW.lstrip("\n"), encoding="utf-8")
    print(f"Обновлён файл: {view_path}")

    # Обновляем поле lyrics_lrc -> lyrics в App.jsx, чтобы локальный стейт не терял текст
    app_code = app_path.read_text(encoding="utf-8")
    updated_app = app_code.replace("lyrics_lrc", "lyrics")
    if updated_app != app_code:
        app_path.write_text(updated_app, encoding="utf-8")
        print(f"Обновлён файл: {app_path} (lyrics_lrc -> lyrics)")
    else:
        print(f"Файл {app_path} уже использует колонку lyrics.")

    print("\nГотово! Перезапусти npm run dev (или запушь изменения на GitHub для Vercel).")


if __name__ == "__main__":
    main()