import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Heart,
  Music,
  Volume2,
  VolumeX,
  ArrowDownToLine,
  Loader2,
} from "lucide-react";
import { getCoverObjectUrl } from "../lib/mediaCache";

/**
 * Кастомная SVG-иконка караоке-текста в стиле Яндекс Музыки
 * (буква T слева и три горизонтальные строки справа от ножки).
 */
function KaraokeLyricsIcon({ size = 17, className = "" }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <line x1="3" y1="6" x2="13" y2="6" />
      <line x1="8" y1="6" x2="8" y2="18" />
      <line x1="13" y1="10" x2="21" y2="10" />
      <line x1="13" y1="14" x2="21" y2="14" />
      <line x1="13" y1="18" x2="21" y2="18" />
    </svg>
  );
}

/**
 * Форматирует секунды в строку вида m:ss.
 */
function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export default function PlayerBar({
  audioRef,
  track,
  isPlaying,
  currentTime,
  duration,
  volume = 1,
  shuffle,
  repeatMode = "all",
  accessToken,
  isLyricsOpen,
  isTrackCached = false,
  isTrackDownloading = false,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onSeekCommit,
  onToggleMute,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onToggleDownload,
  onToggleLyrics,
}) {
  const [coverUrl, setCoverUrl] = useState(null);
  const [isHoveringBar, setIsHoveringBar] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const barTrackRef = useRef(null);
  const fillRef = useRef(null);
  const thumbRef = useRef(null);
  const timeTextRef = useRef(null);
  const isDraggingRef = useRef(false);
  const lastDragTimeRef = useRef(null);

  // Загрузка мини-обложки активного трека из кэша или Google Диска
  useEffect(() => {
    let active = true;
    setCoverUrl(null);
    if (track?.drive_cover_id) {
      getCoverObjectUrl(track.drive_cover_id, accessToken).then((url) => {
        if (active && url) setCoverUrl(url);
      });
    }
    return () => {
      active = false;
    };
  }, [track?.drive_cover_id, accessToken]);

  // Прямое обновление DOM прогресс-бара без лишних перерисовок React (60 FPS)
  const paintProgress = useCallback((time, dur) => {
    const safeDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const safeTime = Number.isFinite(time) && time >= 0 ? time : 0;
    const pct =
      safeDur > 0 ? Math.max(0, Math.min(100, (safeTime / safeDur) * 100)) : 0;

    if (fillRef.current) {
      fillRef.current.style.width = `${pct}%`;
    }
    if (thumbRef.current) {
      thumbRef.current.style.left = `${pct}%`;
    }
    if (timeTextRef.current) {
      timeTextRef.current.textContent = formatTime(safeTime);
    }
  }, []);

  // Синхронизация положения ползунка при паузе, смене трека или клике по строке текста
  useEffect(() => {
    if (!isDraggingRef.current) {
      paintProgress(currentTime, duration);
    }
  }, [currentTime, duration, track?.id, paintProgress]);

  // Плавный цикл 60 FPS через requestAnimationFrame во время воспроизведения
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;

    const tick = () => {
      const audio = audioRef?.current;
      if (audio && !isDraggingRef.current) {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : duration;
        paintProgress(audio.currentTime, dur);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, audioRef, duration, paintProgress]);

  // Вычисление целевого времени трека по горизонтальной координате клика/касания
  const computeTimeFromClientX = useCallback(
    (clientX) => {
      const el = barTrackRef.current;
      const audio = audioRef?.current;
      const dur =
        audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : duration;
      if (!el || !Number.isFinite(dur) || dur <= 0) return null;

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const ratio = Math.max(
        0,
        Math.min(1, (clientX - rect.left) / rect.width)
      );
      return { time: ratio * dur, dur };
    },
    [audioRef, duration]
  );

  const handleBarPointerDown = (e) => {
    if (!track) return;
    const calc = computeTimeFromClientX(e.clientX);
    if (!calc) return;

    e.preventDefault();
    if (e.currentTarget.setPointerCapture) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Игнорируем, если указатель не поддерживает capture
      }
    }

    isDraggingRef.current = true;
    lastDragTimeRef.current = calc.time;
    setIsDragging(true);
    paintProgress(calc.time, calc.dur);
    onSeek(calc.time);
  };

  const handleBarPointerMove = (e) => {
    if (!isDraggingRef.current) return;
    const calc = computeTimeFromClientX(e.clientX);
    if (!calc) return;

    lastDragTimeRef.current = calc.time;
    paintProgress(calc.time, calc.dur);
    onSeek(calc.time);
  };

  const handleBarPointerEnd = () => {
    if (!isDraggingRef.current) return;
    const committedTime = lastDragTimeRef.current;
    isDraggingRef.current = false;
    lastDragTimeRef.current = null;
    setIsDragging(false);
    if (onSeekCommit && Number.isFinite(committedTime)) {
      onSeekCommit(committedTime);
    }
  };

  const volumePercent = Math.round((Number.isFinite(volume) ? volume : 1) * 100);
  const isMuted = volumePercent === 0;
  const isBarActive = isHoveringBar || isDragging;
  // Кнопка повтора горит жёлтым только при зацикливании одного трека; по умолчанию ('all') — потухшая
  const isRepeatOne = repeatMode === "one";

  return (
    <footer className="w-full max-w-full overflow-hidden box-border bg-[#141414] border-t-2 border-[#FFCC00]/70 px-3 py-2.5 shrink-0 select-none">
      {/*
        Адаптивная раскладка строго в пределах ширины центральной колонки на ПК (между Sidebar и VolumeBar)
        и на всю ширину экрана на мобильных устройствах (< md):
        • На телефоне (< md):
          1) Обложка + название и исполнитель на всю ширину
          2) Прогресс-бар с таймерами
          3) Симметричный ряд кнопок: [T=] [🔀] [⏮] [Play/Pause по центру] [⏭] [🔁] [❤️]
        • На ПК (md+):
          1) Прогресс-бар строго во всю ширину центральной колонки
          2) [Обложка/название | Кнопки управления по центру | Громкость, T=, Скачать, Лайк]
      */}
      <div className="w-full max-w-full min-w-0 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-y-2 md:gap-x-2 lg:gap-x-3">
        {/* Блок 1: Обложка + название трека и исполнитель */}
        <button
          type="button"
          onClick={() => track && onToggleLyrics()}
          disabled={!track}
          title="Открыть караоке / текст песни"
          className="order-1 md:order-2 md:col-start-1 md:row-start-2 flex items-center gap-2.5 lg:gap-3 w-full max-w-full min-w-0 text-left disabled:opacity-50"
        >
          <div className="w-11 h-11 aspect-square bg-[#121212] border border-[#2A2A2A] shrink-0 flex items-center justify-center overflow-hidden">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={track.title}
                className={`w-full h-full object-cover object-center ${
                  !track?.source ||
                  track.source.trim().toLowerCase() === "youtube"
                    ? "scale-[1.35]"
                    : ""
                }`}
              />
            ) : (
              <Music size={16} className="text-[#8A8A8A]" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-[#FFFFFF] truncate">
              {track ? track.title : "Трек не выбран"}
            </div>
            <div className="text-xs text-[#8A8A8A] truncate">
              {track ? track.artist : "—"}
            </div>
          </div>
        </button>

        {/* Блок 2: Прогресс-бар 60 FPS строго в рамках ширины контейнера */}
        <div className="order-2 md:order-1 md:col-span-3 md:row-start-1 flex items-center gap-2 md:gap-2.5 w-full max-w-full min-w-0">
          <span
            ref={timeTextRef}
            className="text-[11px] tabular-nums text-[#8A8A8A] w-9 text-right shrink-0"
          >
            {formatTime(currentTime)}
          </span>

          <div
            ref={barTrackRef}
            onPointerDown={handleBarPointerDown}
            onPointerMove={handleBarPointerMove}
            onPointerUp={handleBarPointerEnd}
            onPointerCancel={handleBarPointerEnd}
            onMouseEnter={() => setIsHoveringBar(true)}
            onMouseLeave={() => setIsHoveringBar(false)}
            role="slider"
            aria-label="Прогресс воспроизведения"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration || 0)}
            aria-valuenow={Math.round(currentTime || 0)}
            className={`relative flex-1 min-w-0 h-6 flex items-center touch-none ${
              track ? "cursor-pointer" : "cursor-default opacity-50"
            }`}
          >
            <div
              className={`relative w-full bg-[#2A2A2A] rounded-full transition-[height] duration-100 ${
                isBarActive ? "h-1.5" : "h-1"
              }`}
            >
              <div
                ref={fillRef}
                className="absolute inset-y-0 left-0 bg-[#FFCC00] rounded-full"
                style={{ width: "0%" }}
              />

              <div
                ref={thumbRef}
                className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-[#FFCC00] pointer-events-none transition-transform duration-100 ${
                  !track
                    ? "opacity-0"
                    : isDragging
                    ? "scale-150"
                    : isHoveringBar
                    ? "scale-125"
                    : "scale-100"
                }`}
                style={{ left: "0%" }}
              />
            </div>
          </div>

          <span className="text-[11px] tabular-nums text-[#8A8A8A] w-9 text-left shrink-0">
            {formatTime(duration)}
          </span>
        </div>

        {/* Блок 3: Симметричный ряд управления (на мобильном: [T=] [🔀] [⏮] [Play/Pause] [⏭] [🔁] [❤️]) */}
        <div className="order-3 md:order-3 md:col-start-2 md:row-start-2 flex items-center justify-center gap-1.5 sm:gap-2.5 md:gap-1 lg:gap-2 pt-0.5 md:pt-0 w-full md:w-auto min-w-0 shrink-0">
          {/* 1. Слева на мобильном (до Перемешать): кнопка караоке-текста T= */}
          <button
            type="button"
            onClick={onToggleLyrics}
            disabled={!track}
            aria-label="Текст песни"
            title="Открыть караоке / текст песни"
            className={`md:hidden w-9 h-9 flex items-center justify-center shrink-0 transition-colors disabled:opacity-40 ${
              isLyricsOpen
                ? "text-[#FFCC00]"
                : "text-[#8A8A8A] hover:text-[#FFFFFF]"
            }`}
          >
            <KaraokeLyricsIcon size={17} />
          </button>

          {/* 2. Перемешать */}
          <button
            type="button"
            onClick={onToggleShuffle}
            aria-label="Перемешивание"
            className={`w-9 h-9 md:w-8 md:h-8 lg:w-9 lg:h-9 flex items-center justify-center shrink-0 transition-colors ${
              shuffle ? "text-[#FFCC00]" : "text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Shuffle size={16} strokeWidth={1.75} />
          </button>

          {/* 3. Назад */}
          <button
            type="button"
            onClick={onPrev}
            disabled={!track}
            aria-label="Предыдущий"
            className="w-9 h-9 md:w-8 md:h-8 lg:w-9 lg:h-9 flex items-center justify-center shrink-0 text-[#F5F5F5] hover:text-[#FFFFFF] disabled:opacity-40 transition-colors"
          >
            <SkipBack size={18} strokeWidth={1.75} />
          </button>

          {/* 4. Строго по центру: круглая жёлтая кнопка Play / Pause */}
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!track}
            aria-label={isPlaying ? "Пауза" : "Воспроизвести"}
            className="w-11 h-11 md:w-10 md:h-10 lg:w-11 lg:h-11 rounded-full flex items-center justify-center shrink-0 bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] disabled:opacity-40 transition-colors"
          >
            {isPlaying ? (
              <Pause size={20} strokeWidth={2.25} fill="#000000" />
            ) : (
              <Play
                size={20}
                strokeWidth={2.25}
                fill="#000000"
                className="ml-0.5"
              />
            )}
          </button>

          {/* 5. Вперёд */}
          <button
            type="button"
            onClick={onNext}
            disabled={!track}
            aria-label="Следующий"
            className="w-9 h-9 md:w-8 md:h-8 lg:w-9 lg:h-9 flex items-center justify-center shrink-0 text-[#F5F5F5] hover:text-[#FFFFFF] disabled:opacity-40 transition-colors"
          >
            <SkipForward size={18} strokeWidth={1.75} />
          </button>

          {/* 6. Повтор (2 состояния: потухшая = список по кругу, жёлтая = 1 трек по кругу) */}
          <button
            type="button"
            onClick={onCycleRepeat}
            aria-label={
              isRepeatOne
                ? "Повтор текущего трека включён"
                : "Повтор списка (нажмите для повтора одного трека)"
            }
            title={
              isRepeatOne
                ? "Повтор одного трека (вкл)"
                : "Повтор всего списка (нажмите для повтора одного трека)"
            }
            className={`w-9 h-9 md:w-8 md:h-8 lg:w-9 lg:h-9 flex items-center justify-center shrink-0 transition-colors ${
              isRepeatOne
                ? "text-[#FFCC00]"
                : "text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Repeat size={16} strokeWidth={1.75} />
          </button>

          {/* 7. Справа на мобильном (после Повтора): кнопка лайка ❤️ */}
          <button
            type="button"
            onClick={() => track && onToggleLike(track)}
            disabled={!track}
            aria-label="Лайк"
            title="Добавить в Любимое"
            className="md:hidden w-9 h-9 flex items-center justify-center shrink-0 text-[#8A8A8A] hover:text-[#FFFFFF] disabled:opacity-40 transition-colors"
          >
            <Heart
              size={16}
              strokeWidth={1.75}
              className={track?.is_liked ? "fill-[#FFFFFF] text-[#FFFFFF]" : ""}
            />
          </button>
        </div>

        {/* Блок 4: Правые действия на ПК — компактно в рамках центральной колонки */}
        <div className="hidden md:flex md:order-4 md:col-start-3 md:row-start-2 items-center gap-1 lg:gap-1.5 justify-end min-w-0 max-w-full shrink-0">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? "Включить звук" : "Отключить звук"}
            title={isMuted ? "Вернуть громкость" : "Отключить звук"}
            className={`flex items-center gap-1 px-1.5 lg:px-2 py-1.5 border text-xs tabular-nums shrink-0 transition-colors ${
              isMuted
                ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
                : "bg-[#121212] border-[#2A2A2A] text-[#FFFFFF] hover:bg-[#242424]"
            }`}
          >
            {isMuted ? (
              <VolumeX size={15} strokeWidth={1.75} />
            ) : (
              <Volume2 size={15} strokeWidth={1.75} className="text-[#FFCC00]" />
            )}
            <span className="hidden lg:inline">{volumePercent}%</span>
          </button>

          <button
            type="button"
            onClick={onToggleLyrics}
            disabled={!track}
            aria-label="Текст песни"
            title="Открыть караоке / текст песни"
            className={`p-1.5 lg:p-2 shrink-0 transition-colors disabled:opacity-40 ${
              isLyricsOpen
                ? "text-[#FFCC00] bg-[#2A2A2A]"
                : "text-[#8A8A8A] hover:text-[#FFFFFF]"
            }`}
          >
            <KaraokeLyricsIcon size={17} />
          </button>

          <button
            type="button"
            onClick={() => track && onToggleDownload(track)}
            disabled={!track || isTrackDownloading}
            aria-label={
              isTrackDownloading
                ? "Загрузка трека"
                : isTrackCached
                ? "Удалить трек из офлайн-кэша"
                : "Скачать трек для офлайна"
            }
            title={
              isTrackDownloading
                ? "Загрузка в офлайн-хранилище..."
                : isTrackCached
                ? "Скачан в IndexedDB (нажмите, чтобы удалить)"
                : "Скачать для прослушивания офлайн"
            }
            className={`p-1.5 lg:p-2 shrink-0 transition-colors disabled:opacity-40 ${
              isTrackDownloading
                ? "text-[#F5F5F5]"
                : isTrackCached
                ? "text-[#22C55E] hover:text-[#4ADE80]"
                : "text-[#8A8A8A] hover:text-[#FFFFFF]"
            }`}
          >
            {isTrackDownloading ? (
              <Loader2 size={16} strokeWidth={1.75} className="animate-spin" />
            ) : (
              <ArrowDownToLine size={16} strokeWidth={2} />
            )}
          </button>

          <button
            type="button"
            onClick={() => track && onToggleLike(track)}
            disabled={!track}
            aria-label="Лайк"
            className="p-1.5 lg:p-2 shrink-0 text-[#8A8A8A] hover:text-[#FFFFFF] disabled:opacity-40 transition-colors"
          >
            <Heart
              size={16}
              strokeWidth={1.75}
              className={track?.is_liked ? "fill-[#FFFFFF] text-[#FFFFFF]" : ""}
            />
          </button>
        </div>
      </div>
    </footer>
  );
}