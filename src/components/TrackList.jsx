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

// Параметры двухуровневого удержания на белой/серой кнопке скачивания (!isCached)
const HOLD_DELETE_MS = 800;
const HOLD_VISUAL_DELAY_MS = 120;
const HOLD_CLICK_CANCEL_MS = 220;
const HOLD_RING_RADIUS = 14;
const HOLD_RING_CIRCUMFERENCE = 2 * Math.PI * HOLD_RING_RADIUS;

/**
 * Одна строка трека в списке:
 * - Порядковый номер (всегда цифра; для активного — жирный жёлтый #FFCC00);
 * - Строго квадратная обложка без чёрных полос (aspect-square overflow-hidden + object-cover);
 * - Название и исполнитель;
 * - Кнопка «Сохранить» для треков из «Моей волны»;
 * - Кнопка офлайн-скачивания:
 *   • короткий клик на !isCached — скачать в IndexedDB;
 *   • короткий клик на isCached — сразу удалить из IndexedDB;
 *   • удержание 800 мс на !isCached — круговая SVG-анимация и удаление из облака;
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
  onRequestCloudDelete,
  onSaveWaveTrack,
}) {
  const [coverUrl, setCoverUrl] = useState(null);
  const [isHolding, setIsHolding] = useState(false);

  const holdRafRef = useRef(null);
  const holdStartTimeRef = useRef(0);
  const holdStartPosRef = useRef(null);
  const suppressNextClickRef = useRef(false);
  const progressCircleRef = useRef(null);

  // Сбрасывает анимацию удержания и цикл requestAnimationFrame
  const stopHoldTracking = ({ suppressClick = false } = {}) => {
    if (holdRafRef.current !== null) {
      cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    holdStartTimeRef.current = 0;
    holdStartPosRef.current = null;
    if (suppressClick) {
      suppressNextClickRef.current = true;
    }
    if (progressCircleRef.current) {
      progressCircleRef.current.style.strokeDashoffset = String(
        HOLD_RING_CIRCUMFERENCE
      );
    }
    setIsHolding(false);
  };

  useEffect(() => {
    return () => {
      if (holdRafRef.current !== null) {
        cancelAnimationFrame(holdRafRef.current);
      }
    };
  }, []);

  // Если трек начал скачиваться или уже скачан — сбрасываем состояние удержания
  useEffect(() => {
    if (isCached || isDownloading) {
      stopHoldTracking();
    }
  }, [isCached, isDownloading]);

  // Старт отслеживания удержания 800 мс (только когда трек НЕ скачан на устройство)
  const startHoldTracking = (clientX, clientY) => {
    suppressNextClickRef.current = false;
    if (isCached || isDownloading) return;

    stopHoldTracking();
    const startTime = performance.now();
    holdStartTimeRef.current = startTime;
    holdStartPosRef.current = { x: clientX, y: clientY };

    const tick = (now) => {
      if (!holdStartTimeRef.current) return;
      const elapsed = now - startTime;

      if (elapsed >= HOLD_VISUAL_DELAY_MS) {
        setIsHolding(true);
        const visualProgress = Math.min(
          1,
          (elapsed - HOLD_VISUAL_DELAY_MS) /
            (HOLD_DELETE_MS - HOLD_VISUAL_DELAY_MS)
        );
        if (progressCircleRef.current) {
          progressCircleRef.current.style.strokeDashoffset = String(
            HOLD_RING_CIRCUMFERENCE * (1 - visualProgress)
          );
        }
      }

      if (elapsed >= HOLD_DELETE_MS) {
        stopHoldTracking({ suppressClick: true });
        if (onRequestCloudDelete) {
          onRequestCloudDelete(track);
        }
        return;
      }

      holdRafRef.current = requestAnimationFrame(tick);
    };

    holdRafRef.current = requestAnimationFrame(tick);
  };

  // Отмена удержания при смещении курсора/пальца (короткий клик при этом не срабатывает)
  const checkHoldMove = (clientX, clientY) => {
    if (!holdStartPosRef.current || !holdStartTimeRef.current) return;
    const dx = Math.abs(clientX - holdStartPosRef.current.x);
    const dy = Math.abs(clientY - holdStartPosRef.current.y);
    if (dx > 8 || dy > 8) {
      stopHoldTracking({ suppressClick: true });
    }
  };

  // Отпускание пальца/мыши раньше 800 мс: если удержание уже началось — отменяем короткий клик
  const finishHoldTracking = () => {
    if (!holdStartTimeRef.current) return;
    const elapsed = performance.now() - holdStartTimeRef.current;
    stopHoldTracking({ suppressClick: elapsed >= HOLD_CLICK_CANCEL_MS });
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
          className={`text-sm font-medium truncate ${
            isActive ? "text-[#FFCC00]" : "text-[#FFFFFF]"
          }`}
        >
          {track.title}
        </div>
        <div className="text-xs text-[#8A8A8A] truncate">{track.artist}</div>
      </div>

      {/* Кнопка «Сохранить» для треков из «Моей волны» */}
      {isYandexWaveTrack && onSaveWaveTrack && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSaveWaveTrack(track);
          }}
          disabled={isSavingWave}
          title="Сохранить трек навсегда в раздел «ЯНДЕКС · Мои треки»"
          className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#181818] border border-[#2A2A2A] text-[11px] font-medium text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] disabled:opacity-50 transition-colors shrink-0"
        >
          {isSavingWave ? (
            <Loader2 size={13} className="animate-spin text-[#FFCC00]" />
          ) : (
            <BookmarkPlus size={13} strokeWidth={1.75} />
          )}
          <span className="hidden sm:inline">
            {isSavingWave ? "Сохранение..." : "Сохранить"}
          </span>
        </button>
      )}

      {/* Кнопка офлайн-скачивания (двухуровневая схема):
          • короткий клик на !isCached — скачать в IndexedDB;
          • короткий клик на isCached — сразу удалить из памяти устройства;
          • удержание 800 мс на !isCached — круговая SVG-анимация и удаление из облака */}
      <button
        type="button"
        onPointerDown={(e) => {
          e.stopPropagation();
          if (e.pointerType === "touch") return;
          startHoldTracking(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "touch") return;
          checkHoldMove(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          if (e.pointerType === "touch") return;
          finishHoldTracking();
        }}
        onPointerLeave={() => {
          if (holdStartTimeRef.current) {
            stopHoldTracking({ suppressClick: true });
          }
        }}
        onPointerCancel={() => stopHoldTracking({ suppressClick: true })}
        onTouchStart={(e) => {
          e.stopPropagation();
          const touch = e.touches?.[0];
          if (touch) {
            startHoldTracking(touch.clientX, touch.clientY);
          }
        }}
        onTouchMove={(e) => {
          const touch = e.touches?.[0];
          if (touch) {
            checkHoldMove(touch.clientX, touch.clientY);
          }
        }}
        onTouchEnd={(e) => {
          e.stopPropagation();
          finishHoldTracking();
        }}
        onTouchCancel={() => stopHoldTracking({ suppressClick: true })}
        onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            return;
          }
          if (onToggleDownload) {
            onToggleDownload(track);
          }
        }}
        disabled={isDownloading}
        aria-label={
          isDownloading
            ? "Загрузка трека"
            : isCached
            ? "Удалить трек из памяти устройства"
            : "Скачать трек для офлайна (удерживайте 0.8 сек для удаления из облака)"
        }
        title={
          isDownloading
            ? "Загрузка в офлайн-хранилище..."
            : isCached
            ? "Скачан на устройство (нажмите, чтобы удалить из памяти)"
            : "Нажмите для скачивания офлайн · Удерживайте 0.8 сек для удаления из облака"
        }
        className={`relative w-8 h-8 flex items-center justify-center transition-colors shrink-0 select-none touch-manipulation disabled:cursor-wait ${
          isDownloading
            ? "text-[#F5F5F5]"
            : isHolding
            ? "text-[#EF4444]"
            : isCached
            ? "text-[#22C55E] hover:text-[#4ADE80]"
            : "text-[#8A8A8A] hover:text-[#FFFFFF]"
        }`}
      >
        {isHolding && !isCached && !isDownloading && (
          <svg
            viewBox="0 0 32 32"
            aria-hidden="true"
            className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
          >
            <circle
              cx="16"
              cy="16"
              r={HOLD_RING_RADIUS}
              fill="none"
              stroke="rgba(239, 68, 68, 0.25)"
              strokeWidth="2"
            />
            <circle
              ref={progressCircleRef}
              cx="16"
              cy="16"
              r={HOLD_RING_RADIUS}
              fill="none"
              stroke="#EF4444"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={HOLD_RING_CIRCUMFERENCE}
              strokeDashoffset={HOLD_RING_CIRCUMFERENCE}
            />
          </svg>
        )}

        {isDownloading ? (
          <Loader2 size={16} strokeWidth={1.75} className="animate-spin" />
        ) : (
          <ArrowDownToLine size={16} strokeWidth={2} />
        )}
      </button>

      {/* Кнопка лайка («Любимое») */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleLike(track);
        }}
        aria-label={
          track.is_liked ? "Убрать из любимого" : "Добавить в любимое"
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
  onRequestCloudDelete,
  statusMessage,
}) {
  return (
    <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#121212] overflow-hidden">
      {/* Плашка обновления токена Google Диска (показывается только если токен истёк) */}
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
              {isReauthingDrive ? "Обновление..." : "Обновить доступ"}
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

      {/* Строка системных уведомлений / ошибок */}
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
              onRequestCloudDelete={onRequestCloudDelete}
              onSaveWaveTrack={onSaveWaveTrack}
            />
          ))
        )}
      </div>
    </main>
  );
}