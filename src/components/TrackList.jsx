import React, { useEffect, useState } from "react";
import { Heart, Music, HardDriveDownload, WifiOff } from "lucide-react";
import { getCoverObjectUrl } from "../lib/mediaCache";

function TrackRow({
  track,
  index,
  isActive,
  isPlaying,
  isCached,
  accessToken,
  onSelect,
  onToggleLike,
}) {
  const [coverUrl, setCoverUrl] = useState(null);

  useEffect(() => {
    let active = true;
    if (track.drive_cover_id) {
      getCoverObjectUrl(track.drive_cover_id, accessToken).then((url) => {
        if (active && url) setCoverUrl(url);
      });
    }
    return () => {
      active = false;
    };
  }, [track.drive_cover_id, accessToken]);

  return (
    <div
      onClick={() => onSelect(track)}
      className={`group flex items-center gap-3 px-3 md:px-4 py-2.5 border-b border-[#2A2A2A] cursor-pointer select-none transition-colors ${
        isActive
          ? "bg-[#181818] text-[#FFFFFF]"
          : "bg-[#0F0F0F] hover:bg-[#181818] text-[#F5F5F5]"
      }`}
    >
      {/* Номер или индикатор активности */}
      <div className="w-6 text-right text-xs tabular-nums text-[#8A8A8A] shrink-0">
        {isActive ? (isPlaying ? "▶" : "❚❚") : index + 1}
      </div>

      {/* Маленькая квадратная обложка */}
      <div className="w-10 h-10 bg-[#181818] border border-[#2A2A2A] shrink-0 flex items-center justify-center overflow-hidden">
        {coverUrl ? (
          <img
            src={coverUrl}
            alt={track.title}
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <Music size={16} className="text-[#8A8A8A]" />
        )}
      </div>

      {/* Название и исполнитель */}
      <div className="min-w-0 flex-1">
        <div
          className={`text-sm truncate ${
            isActive ? "font-semibold text-[#FFFFFF]" : "font-normal text-[#F5F5F5]"
          }`}
        >
          {track.title}
        </div>
        <div className="text-xs text-[#8A8A8A] truncate">{track.artist}</div>
      </div>

      {/* Индикатор офлайн-кэша */}
      {isCached && (
        <span
          title="Сохранён на устройстве (офлайн)"
          className="text-[#8A8A8A] shrink-0"
        >
          <HardDriveDownload size={14} strokeWidth={1.75} />
        </span>
      )}

      {/* Кнопка лайка */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleLike(track);
        }}
        aria-label="Лайк"
        className="p-2 text-[#8A8A8A] hover:text-[#FFFFFF] transition-colors shrink-0"
      >
        <Heart
          size={16}
          strokeWidth={1.75}
          className={track.is_liked ? "fill-[#FFFFFF] text-[#FFFFFF]" : ""}
        />
      </button>
    </div>
  );
}

export default function TrackList({
  tracks,
  currentTrack,
  isPlaying,
  cachedIds,
  accessToken,
  isDriveConnected,
  onConnectDrive,
  onSelectTrack,
  onToggleLike,
  statusMessage,
}) {
  return (
    <main className="flex-1 flex flex-col min-w-0 bg-[#0F0F0F] overflow-hidden">
      {/* Баннер подключения Google Диска на мобильных или если токен истёк */}
      {!isDriveConnected && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[#181818] border-b border-[#2A2A2A] text-xs">
          <span className="text-[#8A8A8A] flex items-center gap-2">
            <WifiOff size={14} />
            Для загрузки новых треков подключи Google Диск (кэшированные играют офлайн).
          </span>
          <button
            type="button"
            onClick={onConnectDrive}
            className="px-3 py-1 bg-[#0F0F0F] border border-[#2A2A2A] text-[#FFFFFF] hover:bg-[#202020] shrink-0"
          >
            Войти
          </button>
        </div>
      )}

      {statusMessage && (
        <div className="px-4 py-2 bg-[#181818] border-b border-[#2A2A2A] text-xs text-[#F5F5F5]">
          {statusMessage}
        </div>
      )}

      {/* Список треков */}
      <div className="flex-1 overflow-y-auto">
        {tracks.length === 0 ? (
          <div className="h-full flex items-center justify-center text-sm text-[#8A8A8A] px-6 text-center">
            Треков пока нет. Загрузи музыку через Telegram-бота или скрипт импорта.
          </div>
        ) : (
          tracks.map((track, idx) => (
            <TrackRow
              key={track.id}
              track={track}
              index={idx}
              isActive={currentTrack?.id === track.id}
              isPlaying={isPlaying}
              isCached={cachedIds.has(track.drive_audio_id)}
              accessToken={accessToken}
              onSelect={onSelectTrack}
              onToggleLike={onToggleLike}
            />
          ))
        )}
      </div>
    </main>
  );
}
