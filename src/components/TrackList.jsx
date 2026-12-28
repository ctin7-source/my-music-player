import React, { useEffect, useRef, useState } from "react";
import {
  Heart,
  Music,
  ArrowDownToLine,
  Loader2,
  RefreshCw,
  BookmarkPlus,
} from "lucide-react";
import { getCoverObjectUrl } from "../lib/mediaCache";

// Длительность удержания кнопки скачивания (мс) для открытия окна удаления из IndexedDB
const LONG_PRESS_MS = 600;

/**
 * Одна строка трека в списке:
 * - Порядковый номер (всегда цифра; для активного — жирный жёлтый #FFCC00);
 * - Строго квадратная обложка без чёрных полос (aspect-square overflow-hidden + object-cover);
 * - Название и исполнитель;
 * - Кнопка «Сохранить» для треков из «Моей волны»;
 * - Кнопка офлайн-скачивания (короткий клик — скачать, удержание 600 мс — удалить из IndexedDB);
 * - Кнопка лайка («Любимое»).
 */
function TrackRow({
  track,
  index,
  isActive,
  isCached,
  isDownloading,
  isYandexWaveTrack,
  isSavingWave,
  accessToken,
  onSelect,
  onToggleLike,
  onToggleDownload,
  onRequestDeleteCache,
  onSaveWaveTrack,
}) {
  const [coverUrl, setCoverUrl] = useState(null);
  const holdTimerRef = useRef(null);
  const holdStartPosRef = useRef(null);
  const longPressTriggeredRef = useRef(false);

  // Отменяет таймер долгого нажатия
  const cancelLongPress = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdStartPosRef.current = null;
  };

  useEffect(() => {
    return () => cancelLongPress();
  }, []);

  // Запускает таймер удержания 600 мс на уже скачанном треке
  const startLongPress = (clientX, clientY) => {
    if (!isCached || isDownloading) return;
    cancelLongPress();
    longPressTriggeredRef.current = false;
    holdStartPosRef.current = { x: clientX, y: clientY };
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      longPressTriggeredRef.current = true;
      if (onRequestDeleteCache) {
        onRequestDeleteCache(track);
      }
    }, LONG_PRESS_MS);
  };

  // Отменяет долгое нажатие при смещении пальца/курсора (например, при скролле списка)
  const checkLongPressMove = (clientX, clientY) => {
    if (!holdStartPosRef.current || !holdTimerRef.current) return;
    const dx = Math.abs(clientX - holdStartPosRef.current.x);
    const dy = Math.abs(clientY - holdStartPosRef.current.y);
    if (dx > 8 || dy > 8) {
      cancelLongPress();
    }
  };

  // Загрузка квадратной мини-обложки из кэша или Google Диска
  useEffect(() => {
    let active = true;
    setCoverUrl(null);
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
          ? "bg-[#181818] text-[#FFCC00] border-l-2 border-l-[#FFCC00]"
          : "bg-[#121212] hover:bg-[#181818] text-[#F5F5F5]"
      }`}
    >
      {/* Порядковый номер трека (всегда цифра; для активного — жирный жёлтый #FFCC00) */}
      <div
        className={`w-7 text-right text-xs tabular-nums shrink-0 ${
          isActive ? "text-[#FFCC00] font-bold" : "text-[#8A8A8A]"
        }`}
      >
        {index + 1}
      </div>

      {/* Строгий квадратный контейнер обложки без чёрных полос */}
      <div
        className={`w-10 h-10 aspect-square bg-[#181818] border shrink-0 flex items-center justify-center overflow-hidden ${
          isActive ? "border-[#FFCC00]" : "border-[#2A2A2A]"
        }`}
      >
        {coverUrl ? (
          <img
            src={coverUrl}
            alt={track.title}
            className="w-full h-full object-cover object-center"
            loading="lazy"
          />
        ) : (
          <Music
            size={16}
            className={isActive ? "text-[#FFCC00]" : "text-[#8A8A8A]"}
          />
        )}
      </div>

      {/* Название трека и исполнитель */}
      <div className="min-w-0 flex-1">
        <div
          className={`text-sm truncate ${
            isActive
              ? "font-semibold text-[#FFCC00]"
              : "font-normal text-[#F5F5F5]"
          }`}
        >
          {track.title}
        </div>
        <div className="text-xs text-[#8A8A8A] truncate">{track.artist}</div>
      </div>

      {/* Кнопка «Сохранить» для треков из «Моей волны» (переносит в ЯНДЕКС -> Мои треки) */}
      {isYandexWaveTrack && onSaveWaveTrack && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSaveWaveTrack(track);
          }}
          disabled={isSavingWave}
          aria-label="Сохранить трек в постоянную библиотеку"
          title="Сохранить в ЯНДЕКС → Мои треки"
          className="flex items-center gap-1 px-2 py-1.5 bg-[#181818] border border-[#2A2A2A] text-[11px] font-medium text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] disabled:opacity-50 transition-colors shrink-0"
        >
          {isSavingWave ? (
            <Loader2 size={13} strokeWidth={1.75} className="animate-spin" />
          ) : (
            <BookmarkPlus size={13} strokeWidth={1.75} />
          )}
          <span className="hidden sm:inline">Сохранить</span>
        </button>
      )}

      {/* Кнопка офлайн-скачивания в стиле Яндекс Музыки (рядом с сердечком).
          Короткий клик — скачать; удержание 600 мс на скачанном треке — окно удаления из IndexedDB */}
      <button
        type="button"
        onPointerDown={(e) => {
          e.stopPropagation();
          if (e.pointerType === "touch") return;
          startLongPress(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "touch") return;
          checkLongPressMove(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          cancelLongPress();
        }}
        onPointerLeave={cancelLongPress}
        onPointerCancel={cancelLongPress}
        onTouchStart={(e) => {
          e.stopPropagation();
          const touch = e.touches?.[0];
          if (touch) {
            startLongPress(touch.clientX, touch.clientY);
          }
        }}
        onTouchMove={(e) => {
          const touch = e.touches?.[0];
          if (touch) {
            checkLongPressMove(touch.clientX, touch.clientY);
          }
        }}
        onTouchEnd={(e) => {
          e.stopPropagation();
          cancelLongPress();
        }}
        onTouchCancel={cancelLongPress}
        onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
          }
          if (!isCached && onToggleDownload) {
            onToggleDownload(track);
          }
        }}
        disabled={isDownloading}
        aria-label={
          isDownloading
            ? "Загрузка трека"
            : isCached
            ? "Трек скачан (удерживайте для удаления из памяти устройства)"
            : "Скачать трек для офлайна"
        }
        title={
          isDownloading
            ? "Загрузка в офлайн-хранилище..."
            : isCached
            ? "Скачан в память устройства (удерживайте 0.6 сек для удаления)"
            : "Скачать для прослушивания офлайн"
        }
        className={`p-2 transition-colors shrink-0 select-none touch-manipulation disabled:cursor-wait ${
          isDownloading
            ? "text-[#F5F5F5]"
            : isCached
            ? "text-[#22C55E] hover:text-[#4ADE80]"
            : "text-[#8A8A8A] hover:text-[#FFFFFF]"
        }`}
      >
        {isDownloading ? (
          <Loader2 size={16} strokeWidth={1.75} className="animate-spin" />
        ) : (
          <ArrowDownToLine size={16} strokeWidth={2} />
        )}
      </button>

      {/* Кнопка лайка («Любимое»; для треков Волны также сохраняет в 'yandex_likes') */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleLike(track);
        }}
        aria-label="Лайк"
        title={
          isYandexWaveTrack
            ? "Лайкнуть и сохранить в постоянную библиотеку"
            : "Лайк"
        }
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
  tracks = [],
  currentTrack,
  isPlaying,
  cachedIds = new Set(),
  downloadingIds = new Set(),
  savingWaveIds = new Set(),
  accessToken,
  sectionTitle,
  emptyMessage,
  isYandexWaveView = false,
  isRefreshingWave = false,
  waveStatusText = "",
  onRefreshWave,
  onSaveWaveTrack,
  needsDriveReauth,
  isReauthingDrive,
  onReauthDrive,
  onSelectTrack,
  onToggleLike,
  onToggleDownload,
  onRequestDeleteCache,
  statusMessage,
}) {
  return (
    <main className="flex-1 flex flex-col min-w-0 bg-[#121212] overflow-hidden">
      {/* Аккуратная плашка обновления токена (вместо сброса на экран входа) */}
      {needsDriveReauth && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[#181818] border-b border-[#2A2A2A] text-xs">
          <span className="text-[#8A8A8A] truncate">
            Токен Google Диска истёк. Скачанные треки доступны офлайн.
          </span>
          <button
            type="button"
            onClick={onReauthDrive}
            disabled={isReauthingDrive}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#FFCC00] text-[#000000] font-medium hover:bg-[#FFD633] disabled:opacity-50 shrink-0 transition-colors"
          >
            <RefreshCw
              size={12}
              className={isReauthingDrive ? "animate-spin" : ""}
            />
            <span>
              {isReauthingDrive ? "Обновление..." : "Обновить доступ к Диску"}
            </span>
          </button>
        </div>
      )}

      {/* Компактный заголовок текущего раздела */}
      {sectionTitle && (
        <div className="flex items-center justify-between px-4 py-2.5 bg-[#181818] border-b border-[#2A2A2A]">
          <span className="text-xs font-medium text-[#FFFFFF] truncate">
            {sectionTitle}
          </span>
          <span className="text-xs text-[#8A8A8A] tabular-nums shrink-0">
            {tracks.length}
          </span>
        </div>
      )}

      {/* Верхняя панель «Моей волны» с кнопкой запроса +5 свежих треков */}
      {isYandexWaveView && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#181818] border-b border-[#2A2A2A]">
          <button
            type="button"
            onClick={onRefreshWave}
            disabled={isRefreshingWave}
            className="flex items-center justify-center gap-2 px-4 py-2 bg-[#FFCC00] text-[#000000] text-xs sm:text-sm font-semibold hover:bg-[#FFD633] disabled:opacity-70 transition-colors shrink-0"
          >
            {isRefreshingWave ? (
              <>
                <Loader2
                  size={15}
                  strokeWidth={2.25}
                  className="animate-spin"
                />
                <span>Обновляем Волну...</span>
              </>
            ) : (
              <span>🌊 Обновить Волну (+5 треков)</span>
            )}
          </button>

          {waveStatusText && (
            <span className="text-xs text-[#8A8A8A] flex items-center gap-1.5">
              {isRefreshingWave && (
                <Loader2 size={12} className="animate-spin text-[#FFCC00]" />
              )}
              <span>{waveStatusText}</span>
            </span>
          )}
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
            {emptyMessage || "Треков пока нет."}
          </div>
        ) : (
          tracks.map((track, idx) => (
            <TrackRow
              key={track.id}
              track={track}
              index={idx}
              isActive={currentTrack?.id === track.id}
              isPlaying={isPlaying}
              isCached={cachedIds.has(String(track.id))}
              isDownloading={downloadingIds.has(String(track.id))}
              isYandexWaveTrack={track.source === "yandex_wave"}
              isSavingWave={savingWaveIds.has(String(track.id))}
              accessToken={accessToken}
              onSelect={onSelectTrack}
              onToggleLike={onToggleLike}
              onToggleDownload={onToggleDownload}
              onRequestDeleteCache={onRequestDeleteCache}
              onSaveWaveTrack={onSaveWaveTrack}
            />
          ))
        )}
      </div>
    </main>
  );
}