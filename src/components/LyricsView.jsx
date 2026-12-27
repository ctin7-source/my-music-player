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
const SCROLL_ANIMATION_DURATION_MS = 550;
const ACTIVE_LINE_VIEWPORT_RATIO = 0.35;

/**
 * Рассчитывает прозрачность и масштаб строки в стиле Яндекс Музыки
 * в зависимости от расстояния от активной строки (distance = index - activeIndex).
 * Максимальный масштаб — 1.0 (активная строка), неактивные слегка уменьшены,
 * благодаря чему длинные строки никогда не выходят за края и не перестраиваются рывками.
 */
function getKaraokeLineStyle(index, activeIndex, isManualScrollPaused) {
  // До начала первой строки (во время вступления) показываем первые строки с градиентом
  if (activeIndex < 0) {
    const introDistance = index + 1;
    let opacity = 0.1;
    let scale = 0.88;
    if (introDistance === 1) {
      opacity = 0.65;
      scale = 0.94;
    } else if (introDistance === 2) {
      opacity = 0.4;
      scale = 0.92;
    } else if (introDistance === 3) {
      opacity = 0.22;
      scale = 0.9;
    }
    return {
      opacity,
      transform: `scale(${scale})`,
      color: "#F5F5F5",
      pointerEvents: "auto",
    };
  }

  const distance = index - activeIndex;

  // Уже спетые строки выше активной плавно растворяются и исчезают
  // (при ручной прокрутке временно проявляются на 0.28, чтобы можно было вернуться назад)
  if (distance < 0) {
    return {
      opacity: isManualScrollPaused ? 0.28 : 0,
      transform: isManualScrollPaused
        ? "scale(0.92) translateY(0px)"
        : "scale(0.92) translateY(-8px)",
      color: "#F5F5F5",
      pointerEvents: isManualScrollPaused ? "auto" : "none",
    };
  }

  // Текущая активная строка
  if (distance === 0) {
    return {
      opacity: 1,
      transform: "scale(1) translateY(0px)",
      color: "#FFCC00",
      pointerEvents: "auto",
    };
  }

  // Ступенчатая прозрачность для следующих строк ниже активной
  if (distance === 1) {
    return {
      opacity: 0.65,
      transform: "scale(0.94) translateY(0px)",
      color: "#F5F5F5",
      pointerEvents: "auto",
    };
  }

  if (distance === 2) {
    return {
      opacity: 0.4,
      transform: "scale(0.91) translateY(0px)",
      color: "#F5F5F5",
      pointerEvents: "auto",
    };
  }

  if (distance === 3) {
    return {
      opacity: 0.22,
      transform: "scale(0.89) translateY(0px)",
      color: "#F5F5F5",
      pointerEvents: "auto",
    };
  }

  return {
    opacity: 0.1,
    transform: "scale(0.87) translateY(0px)",
    color: "#F5F5F5",
    pointerEvents: "auto",
  };
}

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
  const [isManualScrollPaused, setIsManualScrollPaused] = useState(false);

  const scrollContainerRef = useRef(null);
  const lineRefs = useRef([]);
  const scrollAnimRafRef = useRef(null);
  const userScrollPauseUntilRef = useRef(0);
  const userScrollTimerRef = useRef(null);

  // Отмена текущей анимации прокрутки контейнера
  const cancelScrollAnimation = useCallback(() => {
    if (scrollAnimRafRef.current !== null) {
      cancelAnimationFrame(scrollAnimRafRef.current);
      scrollAnimRafRef.current = null;
    }
  }, []);

  // Сверхплавная прокрутка контейнера через requestAnimationFrame с ease-out (~550 мс)
  const smoothScrollToTarget = useCallback(
    (container, targetScrollTop, durationMs = SCROLL_ANIMATION_DURATION_MS) => {
      if (!container) return;
      cancelScrollAnimation();

      const maxScrollTop = Math.max(
        0,
        container.scrollHeight - container.clientHeight
      );
      const clampedTarget = Math.max(0, Math.min(maxScrollTop, targetScrollTop));
      const startScrollTop = container.scrollTop;
      const distance = clampedTarget - startScrollTop;

      if (Math.abs(distance) < 1) {
        container.scrollTop = clampedTarget;
        return;
      }

      const startTime = performance.now();

      const step = (now) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / durationMs);
        // Плавное замедление (cubic ease-out) без рывков
        const eased = 1 - Math.pow(1 - progress, 3);
        container.scrollTop = startScrollTop + distance * eased;

        if (progress < 1) {
          scrollAnimRafRef.current = requestAnimationFrame(step);
        } else {
          scrollAnimRafRef.current = null;
        }
      };

      scrollAnimRafRef.current = requestAnimationFrame(step);
    },
    [cancelScrollAnimation]
  );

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

    cancelScrollAnimation();
    setIsEditing(false);
    setSaveError("");
    setIsManualScrollPaused(false);
    userScrollPauseUntilRef.current = 0;
    lineRefs.current = [];

    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }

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
  }, [track?.id, cancelScrollAnimation]);

  // Очистка таймеров и анимаций при размонтировании
  useEffect(() => {
    return () => {
      cancelScrollAnimation();
      if (userScrollTimerRef.current) {
        clearTimeout(userScrollTimerRef.current);
      }
    };
  }, [cancelScrollAnimation]);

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
    cancelScrollAnimation();
    userScrollPauseUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
    setIsManualScrollPaused(true);

    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
    }
    userScrollTimerRef.current = setTimeout(() => {
      userScrollTimerRef.current = null;
      userScrollPauseUntilRef.current = 0;
      setIsManualScrollPaused(false);
    }, MANUAL_SCROLL_PAUSE_MS);
  }, [cancelScrollAnimation]);

  // Перетаскивание скроллбара мышью (не срабатывает при обычном клике на строку)
  const handleContainerPointerDown = useCallback(
    (e) => {
      if (e.target === scrollContainerRef.current) {
        handleManualScrollIntent();
      }
    },
    [handleManualScrollIntent]
  );

  // Плавная автопрокрутка активной строки к отметке 35% от верхнего края экрана
  const scrollToLineIndex = useCallback(
    (targetIdx) => {
      const container = scrollContainerRef.current;
      const lineEl = lineRefs.current[targetIdx];
      if (!container || !lineEl) return;

      const containerRect = container.getBoundingClientRect();
      const lineRect = lineEl.getBoundingClientRect();
      const lineCenterInScroll =
        lineRect.top -
        containerRect.top +
        container.scrollTop +
        lineRect.height / 2;

      const targetScrollTop =
        lineCenterInScroll - container.clientHeight * ACTIVE_LINE_VIEWPORT_RATIO;

      smoothScrollToTarget(
        container,
        targetScrollTop,
        SCROLL_ANIMATION_DURATION_MS
      );
    },
    [smoothScrollToTarget]
  );

  // Автопрокрутка при смене активной строки (или после завершения паузы ручного скролла)
  useEffect(() => {
    if (isEditing || !parsed.synced || activeIndex < 0) return;
    if (isManualScrollPaused || Date.now() < userScrollPauseUntilRef.current) {
      return;
    }

    scrollToLineIndex(activeIndex);
  }, [
    activeIndex,
    isEditing,
    parsed.synced,
    isManualScrollPaused,
    scrollToLineIndex,
  ]);

  const handleLineClick = (line, idx) => {
    if (!parsed.synced || line.time < 0) return;
    // При клике на строку сразу возобновляем автопрокрутку и перематываем трек
    userScrollPauseUntilRef.current = 0;
    setIsManualScrollPaused(false);
    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
    setLiveTime(line.time);
    onSeek(line.time);
    scrollToLineIndex(idx);
  };

  const handleOpenEditor = () => {
    cancelScrollAnimation();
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

  // Мягкая вертикальная градиентная маска для караоке-контейнера
  const showKaraokeMask =
    !isEditing && !loading && parsed.synced && parsed.lines.length > 0;
  const containerMaskStyle = showKaraokeMask
    ? {
        maskImage:
          "linear-gradient(to bottom, transparent 0%, black 22%, black 75%, transparent 100%)",
        WebkitMaskImage:
          "linear-gradient(to bottom, transparent 0%, black 22%, black 75%, transparent 100%)",
      }
    : undefined;

  return (
    <div className="fixed inset-0 z-50 bg-[#121212] flex flex-col overflow-hidden">
      {/* Верхняя панель без обложки: трек + кнопка редактирования / сохранения */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 md:px-6 py-3.5 border-b border-[#2A2A2A] bg-[#121212] shrink-0">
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
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] disabled:opacity-40 transition-colors"
            >
              <Check size={14} strokeWidth={2} />
              <span>{isSaving ? "Сохранение..." : "Сохранить"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Режим редактирования текста */}
      {isEditing ? (
        <div className="flex-1 flex flex-col px-4 sm:px-8 md:px-16 py-6 max-w-4xl w-full mx-auto min-h-0">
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
              className="px-5 py-2 text-xs font-medium bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] disabled:opacity-40 transition-colors"
            >
              {isSaving ? "Сохранение..." : "Сохранить"}
            </button>
          </div>
        </div>
      ) : (
        /* Режим караоке / просмотра текста (без обложки, без горизонтального обрезания) */
        <div
          ref={scrollContainerRef}
          onWheel={handleManualScrollIntent}
          onTouchMove={handleManualScrollIntent}
          onPointerDown={handleContainerPointerDown}
          style={containerMaskStyle}
          className="flex-1 overflow-y-auto overflow-x-hidden w-full"
        >
          {loading && (
            <div className="h-full flex items-center justify-center px-4 sm:px-8 text-lg text-[#8A8A8A]">
              Поиск текста песни...
            </div>
          )}

          {!loading && parsed.lines.length === 0 && (
            <div className="max-w-xl mx-auto px-4 sm:px-8 text-center space-y-4 pt-16">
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

          {/* Синхронизированный караоке-режим (.lrc) в стиле Яндекс Музыки */}
          {!loading && parsed.synced && parsed.lines.length > 0 && (
            <div className="w-full max-w-3xl mx-auto px-4 sm:px-8 pt-[35vh] pb-[65vh] space-y-6 text-center overflow-x-hidden">
              {parsed.lines.map((line, idx) => {
                const lineStyle = getKaraokeLineStyle(
                  idx,
                  activeIndex,
                  isManualScrollPaused
                );
                return (
                  <p
                    key={`${idx}-${line.time}`}
                    ref={(el) => {
                      lineRefs.current[idx] = el;
                    }}
                    onClick={() => handleLineClick(line, idx)}
                    style={lineStyle}
                    className="w-full break-words origin-center cursor-pointer select-none text-2xl sm:text-3xl md:text-4xl font-bold leading-snug will-change-transform transition-all duration-500 ease-out"
                  >
                    {line.text}
                  </p>
                );
              })}
            </div>
          )}

          {/* Обычный текст без таймкодов — аккуратно по центру */}
          {!loading && !parsed.synced && parsed.lines.length > 0 && (
            <div className="w-full max-w-3xl mx-auto px-4 sm:px-8 py-12 pb-32 space-y-4 text-center overflow-x-hidden">
              {parsed.lines.map((line, idx) => (
                <p
                  key={idx}
                  className="w-full break-words text-xl md:text-2xl leading-relaxed font-medium text-[#E5E5E5]"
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