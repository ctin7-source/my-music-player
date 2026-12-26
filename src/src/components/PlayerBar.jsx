import React, { useEffect, useState } from "react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Heart,
  FileText,
  Music,
} from "lucide-react";
import { getCoverObjectUrl } from "../lib/mediaCache";

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export default function PlayerBar({
  track,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  repeatMode, // "off" | "all" | "one"
  accessToken,
  isLyricsOpen,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onToggleLyrics,
}) {
  const [coverUrl, setCoverUrl] = useState(null);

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

  return (
    <footer className="bg-[#181818] border-t border-[#2A2A2A] px-3 md:px-4 py-2.5 shrink-0">
      {/* Полоса перемотки */}
      <div className="flex items-center gap-3 mb-2">
        <span className="text-[11px] tabular-nums text-[#8A8A8A] w-9 text-right">
          {formatTime(currentTime)}
        </span>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(currentTime, duration || 0)}
          onChange={(e) => onSeek(Number(e.target.value))}
          disabled={!track}
          className="flat-range flex-1"
        />
        <span className="text-[11px] tabular-nums text-[#8A8A8A] w-9">
          {formatTime(duration)}
        </span>
      </div>

      {/* Основная строка управления */}
      <div className="flex items-center justify-between gap-3">
        {/* Мини-обложка, название, исполнитель (клик открывает текст) */}
        <button
          type="button"
          onClick={() => track && onToggleLyrics()}
          disabled={!track}
          title="Открыть текст песни"
          className="flex items-center gap-3 min-w-0 flex-1 text-left disabled:opacity-50"
        >
          <div className="w-11 h-11 bg-[#0F0F0F] border border-[#2A2A2A] shrink-0 flex items-center justify-center overflow-hidden">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={track.title}
                className="w-full h-full object-cover"
              />
            ) : (
              <Music size={16} className="text-[#8A8A8A]" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-[#FFFFFF] truncate">
              {track ? track.title : "Трек не выбран"}
            </div>
            <div className="text-xs text-[#8A8A8A] truncate">
              {track ? track.artist : "—"}
            </div>
          </div>
        </button>

        {/* Центральные кнопки воспроизведения */}
        <div className="flex items-center gap-1 md:gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleShuffle}
            aria-label="Перемешивание"
            className={`p-2 transition-colors ${
              shuffle ? "text-[#FFFFFF]" : "text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Shuffle size={16} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onPrev}
            disabled={!track}
            aria-label="Предыдущий"
            className="p-2 text-[#F5F5F5] hover:text-[#FFFFFF] disabled:opacity-40"
          >
            <SkipBack size={18} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!track}
            aria-label={isPlaying ? "Пауза" : "Воспроизвести"}
            className="w-9 h-9 flex items-center justify-center bg-[#FFFFFF] text-[#0F0F0F] hover:bg-[#E0E0E0] disabled:opacity-40 transition-colors"
          >
            {isPlaying ? (
              <Pause size={18} strokeWidth={2} />
            ) : (
              <Play size={18} strokeWidth={2} className="ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onNext}
            disabled={!track}
            aria-label="Следующий"
            className="p-2 text-[#F5F5F5] hover:text-[#FFFFFF] disabled:opacity-40"
          >
            <SkipForward size={18} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onCycleRepeat}
            aria-label="Повтор"
            className={`p-2 transition-colors ${
              repeatMode !== "off"
                ? "text-[#FFFFFF]"
                : "text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            {repeatMode === "one" ? (
              <Repeat1 size={16} strokeWidth={1.75} />
            ) : (
              <Repeat size={16} strokeWidth={1.75} />
            )}
          </button>
        </div>

        {/* Правые действия: Текст и Лайк */}
        <div className="flex items-center gap-1 md:gap-2 flex-1 justify-end shrink-0">
          <button
            type="button"
            onClick={onToggleLyrics}
            disabled={!track}
            aria-label="Текст песни"
            className={`p-2 transition-colors disabled:opacity-40 ${
              isLyricsOpen
                ? "text-[#FFFFFF] bg-[#2A2A2A]"
                : "text-[#8A8A8A] hover:text-[#FFFFFF]"
            }`}
          >
            <FileText size={16} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={() => track && onToggleLike(track)}
            disabled={!track}
            aria-label="Лайк"
            className="p-2 text-[#8A8A8A] hover:text-[#FFFFFF] disabled:opacity-40"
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
