import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Minimize2, Pencil, Check, X, Search } from "lucide-react";
import {
  cleanTrackMetadata,
  fetchAndSaveLyrics,
  hasLrcTimestamps,
  parseLrc,
  saveTrackLyrics,
} from "../lib/lyrics";

const MANUAL_SCROLL_PAUSE_MS = 4000;

export default function LyricsView({
  audioRef,
  isPlaying = false,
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
  const [liveTime, setLiveTime] = useState(currentTime || 0);

  const scrollContainerRef = useRef(null);
  const activeLineRef = useRef(null);
  const userScrollPauseUntilRef = useRef(0);
  const userScrollTimerRef = useRef(null);

  // Синхронизируем liveTime с внешним currentTime (при паузе, перемотке и смене трека)
  useEffect(() => {
    setLiveTime(currentTime || 0);
  }, [currentTime, track?.id]);

  // Высокоточная синхронизация времени караоке с <audio> во время воспроизведения
  useEffect(() => {
    if (!isPlaying || isEditing) return;
    let rafId = 0;

    const tick = () => {
      const audio = audioRef?.current;
      if (audio && Number.isFinite(audio.currentTime)) {
        setLiveTime(audio.currentTime);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, isEditing, audioRef]);

  // Загрузка текста: если в Supabase нет syncedLyrics с [mm:ss], ищем на lrclib.net по очищенным метаданным
  useEffect(() => {
    let active = true;
    if (!track) return;

    setIsEditing(false);
    setSaveError("");
    userScrollPauseUntilRef.current = 0;

    const existing =
      typeof track.lyrics === "string" && track.lyrics.trim().length > 0
        ? track.lyrics
        : null;

    // 1. Если в Supabase уже есть синхронизированный LRC — показываем мгновенно
    if (existing && hasLrcTimestamps(existing)) {
      setRawLyrics(existing);
      setLoading(false);
      return;
    }

    // Если есть обычный текст без таймкодов — сразу показываем его, а в фоне пробуем найти LRC
    setRawLyrics(existing);
    setLoading(!existing);

    fetchAndSaveLyrics(track).then((found) => {
      if (!active) return;
      if (found) {
        setRawLyrics(found);
        if (found !== existing) {
          onLyricsLoaded(track.id, found);
        }
      }
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [track?.id]);

  // Очистка таймера паузы автопрокрутки при размонтировании
  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current) {
        clearTimeout(userScrollTimerRef.current);
      }
    };
  }, []);

  const parsed = useMemo(() => parseLrc(rawLyrics), [rawLyrics]);

  // Поисковый запрос строим по очищенным названию и исполнителю
  const searchUrl = useMemo(() => {
    if (!track) return "https://www.google.com";
    const { title, artist } = cleanTrackMetadata(track.title, track.artist);
    const query = [artist, title || track.title, "текст песни lyrics"]
      .filter(Boolean)
      .join(" ");
    return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  }, [track?.artist, track?.title]);

  // Индекс активной строки караоке по текущему времени аудио
  const activeIndex = useMemo(() => {
    if (!parsed.synced || parsed.lines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < parsed.lines.length; i++) {
      if (liveTime + 0.05 >= parsed.lines[i].time) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [parsed, liveTime]);

  // Фиксация ручной прокрутки пользователем -> пауза автопрокрутки на 4 секунды
  const handleManualScrollIntent = useCallback(() => {
    userScrollPauseUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;

    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
    }
    userScrollTimerRef.current = setTimeout(() => {
      userScrollTimerRef.current = null;
      userScrollPauseUntilRef.current = 0;
    }, MANUAL_SCROLL_PAUSE_MS);
  }, []);

  // Плавная автопрокрутка к активной строке (если пользователь не прокручивал текст последние 4 секунды)
  useEffect(() => {
    if (isEditing || !parsed.synced || activeIndex < 0) return;
    if (Date.now() < userScrollPauseUntilRef.current) return;

    if (activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [activeIndex, isEditing, parsed.synced]);

  const handleLineClick = (line) => {
    if (!parsed.synced || line.time < 0) return;
    // При клике на строку сразу возобновляем автопрокрутку и перематываем трек
    userScrollPauseUntilRef.current = 0;
    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
    setLiveTime(line.time);
    onSeek(line.time);
  };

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
      {/* Верхняя панель без обложки: трек + кнопка редактирования / сохранения */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 md:px-6 py-3.5 border-b border-[#2A2A2A] bg-[#0F0F0F] shrink-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-[#FFFFFF] truncate">
              {track?.title}
            </span>
            {parsed.synced && !isEditing && (
              <span className="px-1.5 py-0.5 text-[10px] font-medium tracking-wider uppercase bg-[#181818] border border-[#2A2A2A] text-[#FFCC00] shrink-0">
                LRC
              </span>
            )}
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
            Можно вставить обычный текст или LRC с таймкодами вида [00:15.00]
            Строка.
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
        /* Режим караоке / просмотра текста (без обложки) */
        <div
          ref={scrollContainerRef}
          onWheel={handleManualScrollIntent}
          onTouchMove={handleManualScrollIntent}
          onPointerDown={handleManualScrollIntent}
          className="flex-1 overflow-y-auto px-6 md:px-16 py-12"
        >
          {loading && (
            <div className="h-full flex items-center justify-center text-lg text-[#8A8A8A]">
              Поиск текста песни...
            </div>
          )}

          {!loading && parsed.lines.length === 0 && (
            <div className="max-w-xl mx-auto text-center space-y-4 pt-12">
              <div className="text-lg text-[#8A8A8A]">
                Текст для этого трека не найден на lrclib.net.
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleOpenEditor}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#FFFFFF] hover:bg-[#202020] transition-colors"
                >
                  <Pencil size={14} strokeWidth={1.75} />
                  <span>Добавить текст вручную</span>
                </button>

                <a
                  href={searchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors"
                >
                  <Search size={14} strokeWidth={1.75} />
                  <span>Найти текст в поиске</span>
                </a>
              </div>
            </div>
          )}

          {/* Синхронизированный караоке-режим (.lrc) */}
          {!loading && parsed.synced && parsed.lines.length > 0 && (
            <div className="max-w-3xl mx-auto space-y-6 pt-[22vh] pb-[40vh] text-center">
              {parsed.lines.map((line, idx) => {
                const isCurrent = idx === activeIndex;
                return (
                  <p
                    key={`${idx}-${line.time}`}
                    ref={isCurrent ? activeLineRef : null}
                    onClick={() => handleLineClick(line)}
                    className={`cursor-pointer select-none leading-snug transition-all duration-200 ${
                      isCurrent
                        ? "text-2xl md:text-4xl font-bold text-[#FFCC00] opacity-100"
                        : "text-xl md:text-3xl font-medium text-[#F5F5F5] opacity-45 hover:opacity-80"
                    }`}
                  >
                    {line.text}
                  </p>
                );
              })}
            </div>
          )}

          {/* Обычный текст без таймкодов — аккуратно по центру */}
          {!loading && !parsed.synced && parsed.lines.length > 0 && (
            <div className="max-w-2xl mx-auto space-y-4 pb-32 text-center">
              {parsed.lines.map((line, idx) => (
                <p
                  key={idx}
                  className="text-xl md:text-2xl leading-relaxed font-medium text-[#E5E5E5]"
                >
                  {line.text}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Кнопка сворачивания текста строго в правом нижнем углу */}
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