import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Heart,
  Music,
  Waves,
  ArrowDownToLine,
  Loader2,
  RefreshCw,
  BookmarkPlus,
  CopyPlus,
  Check,
} from "lucide-react";
import { getCoverObjectUrl } from "../lib/mediaCache";
import DeletedTracksView from "./DeletedTracksView";

const HOLD_DELETE_MS = 800;
const HOLD_VISUAL_DELAY_MS = 120;
const HOLD_CLICK_CANCEL_MS = 220;
const HOLD_MOVE_THRESHOLD_PX = 10;
const HOLD_RING_RADIUS = 14;
const HOLD_RING_CIRCUMFERENCE = 2 * Math.PI * HOLD_RING_RADIUS;

function isYouTubeSource(source) {
  const normalized = (source || "").trim().toLowerCase();
  return !normalized || normalized === "youtube";
}

const TrackRow = React.memo(function TrackRow({
  track,
  index,
  isActive,
  isCached,
  isDownloading,
  isYandexWaveTrack,
  isFriendTrack,
  isAlreadyOwned,
  isCopyingFriend,
  isSavingWave,
  accessToken,
  onSelect,
  onToggleLike,
  onToggleDownload,
  onRequestCloudDelete,
  onSaveWaveTrack,
  onAddFriendTrack,
}) {
  const [coverUrl, setCoverUrl] = useState(null);
  const [holdProgress, setHoldProgress] = useState(0);

  const holdRafRef = useRef(null);
  const holdStartTimeRef = useRef(0);
  const holdPointerIdRef = useRef(null);
  const holdStartPosRef = useRef({ x: 0, y: 0 });
  const suppressNextClickRef = useRef(false);

  useEffect(() => {
    let active = true;
    setCoverUrl(null);
    if (track.drive_cover_id) {
      getCoverObjectUrl(track.drive_cover_id, isFriendTrack ? null : accessToken).then((url) => {
        if (active && url) setCoverUrl(url);
      });
    }
    return () => {
      active = false;
    };
  }, [track.drive_cover_id, accessToken]);

  const cancelHoldAnimation = useCallback(() => {
    if (holdRafRef.current !== null) {
      cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    holdStartTimeRef.current = 0;
    holdPointerIdRef.current = null;
    setHoldProgress(0);
  }, []);

  useEffect(() => {
    return () => cancelHoldAnimation();
  }, [cancelHoldAnimation]);

  useEffect(() => {
    if (isCached || isDownloading) {
      cancelHoldAnimation();
    }
  }, [isCached, isDownloading, cancelHoldAnimation]);

  const handleDownloadPointerDown = (e) => {
    e.stopPropagation();
    suppressNextClickRef.current = false;

    if (isCached || isDownloading) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    cancelHoldAnimation();
    holdStartTimeRef.current = performance.now();
    holdPointerIdRef.current = e.pointerId;
    holdStartPosRef.current = { x: e.clientX, y: e.clientY };

    const tick = (now) => {
      if (!holdStartTimeRef.current) return;
      const elapsed = now - holdStartTimeRef.current;

      if (elapsed >= HOLD_DELETE_MS) {
        suppressNextClickRef.current = true;
        cancelHoldAnimation();
        if (onRequestCloudDelete) {
          onRequestCloudDelete(track);
        }
        return;
      }

      if (elapsed >= HOLD_VISUAL_DELAY_MS) {
        const progress = Math.max(0, Math.min(1, elapsed / HOLD_DELETE_MS));
        setHoldProgress(progress);
      }

      holdRafRef.current = requestAnimationFrame(tick);
    };

    holdRafRef.current = requestAnimationFrame(tick);
  };

  const handleDownloadPointerMove = (e) => {
    if (!holdStartTimeRef.current || holdPointerIdRef.current !== e.pointerId) {
      return;
    }
    const dx = e.clientX - holdStartPosRef.current.x;
    const dy = e.clientY - holdStartPosRef.current.y;
    if (Math.hypot(dx, dy) > HOLD_MOVE_THRESHOLD_PX) {
      suppressNextClickRef.current = true;
      cancelHoldAnimation();
    }
  };

  const handleDownloadPointerUp = (e) => {
    e.stopPropagation();
    if (!holdStartTimeRef.current) return;

    const elapsed = performance.now() - holdStartTimeRef.current;
    if (elapsed >= HOLD_CLICK_CANCEL_MS) {
      suppressNextClickRef.current = true;
    }
    cancelHoldAnimation();
  };

  const handleDownloadPointerCancel = (e) => {
    e.stopPropagation();
    if (!holdStartTimeRef.current) return;
    suppressNextClickRef.current = true;
    cancelHoldAnimation();
  };

  const handleDownloadClick = (e) => {
    e.stopPropagation();
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (onToggleDownload) {
      onToggleDownload(track);
    }
  };

  const ringOffset = HOLD_RING_CIRCUMFERENCE * (1 - holdProgress);

  return (
    <div
      onClick={() => onSelect(track)}
      className={`group flex items-center gap-2.5 md:gap-3 pl-1.5 pr-2.5 md:pl-2.5 md:pr-4 py-2.5 border-b border-[#2A2A2A] cursor-pointer transition-colors ${
        isActive
          ? "bg-[#1C1C1C] text-[#FFFFFF]"
          : "bg-[#121212] hover:bg-[#181818] text-[#F5F5F5]"
      }`}
    >
      {/* Порядковый номер трека */}
      <div
        className={`w-5 sm:w-6 text-right text-xs tabular-nums shrink-0 ${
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
            className={`w-full h-full object-cover object-center ${
              isYouTubeSource(track.source) ? "scale-[1.35]" : ""
            }`}
            loading="lazy"
          />
        ) : (
          <Music
            size={16}
            className={isActive ? "text-[#FFCC00]" : "text-[#8A8A8A]"}
          />
        )}
      </div>

      {/* Название и исполнитель */}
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

      {/* Кнопка «Сохранить» для «Моей волны» */}
      {isYandexWaveTrack && onSaveWaveTrack && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSaveWaveTrack(track);
          }}
          disabled={isSavingWave}
          title="Сохранить трек в раздел «ЯНДЕКС · Мои треки»"
          className="flex items-center gap-1 px-2 py-1 bg-[#181818] border border-[#2A2A2A] text-[11px] font-medium text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] disabled:opacity-50 transition-colors shrink-0"
        >
          {isSavingWave ? (
            <Loader2 size={13} className="animate-spin text-[#FFCC00]" />
          ) : (
            <BookmarkPlus size={13} strokeWidth={1.75} />
          )}
          <span className="hidden sm:inline">Сохранить</span>
        </button>
      )}

      {/* Кнопка копирования трека из библиотеки друга в «Облачный диск -> Мои треки» */}
      {isFriendTrack && onAddFriendTrack && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (!isCopyingFriend) {
              onAddFriendTrack(track);
            }
          }}
          disabled={isCopyingFriend}
          title={
            isAlreadyOwned
              ? "Этот трек уже есть в «Облачном диске → Мои треки»"
              : "Скопировать трек друга в свои треки"
          }
          className={`flex items-center gap-1 px-2 py-1 border text-[11px] font-medium transition-colors shrink-0 ${
            isAlreadyOwned
              ? "bg-[#181818] border-[#22C55E]/40 text-[#22C55E] hover:border-red-500/60 hover:text-red-400 cursor-pointer"
              : "bg-[#181818] border-[#2A2A2A] text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] disabled:opacity-50"
          }`}
        >
          {isCopyingFriend ? (
            <Loader2 size={13} className="animate-spin text-[#FFCC00]" />
          ) : isAlreadyOwned ? (
            <Check size={13} strokeWidth={2} />
          ) : (
            <CopyPlus size={13} strokeWidth={1.75} />
          )}
          <span className="hidden sm:inline">
            {isAlreadyOwned ? "В моих" : "Себе"}
          </span>
        </button>
      )}

      {/* Двухуровневая кнопка скачивания с круговой SVG-анимацией удержания (скрыта в списке друга) */}
      {!isFriendTrack && (
        <button
          type="button"
          onClick={handleDownloadClick}
          onPointerDown={handleDownloadPointerDown}
          onPointerMove={handleDownloadPointerMove}
          onPointerUp={handleDownloadPointerUp}
          onPointerLeave={handleDownloadPointerCancel}
          onPointerCancel={handleDownloadPointerCancel}
          onContextMenu={(e) => e.preventDefault()}
          disabled={isDownloading}
          aria-label={
            isDownloading
              ? "Загрузка трека"
              : isCached
              ? "Удалить трек из памяти устройства"
              : "Скачать трек для офлайна (удерживайте для удаления из облака)"
          }
          title={
            isDownloading
              ? "Загрузка в IndexedDB..."
              : isCached
              ? "Скачан на устройство (нажмите, чтобы удалить из памяти)"
              : "Нажмите — скачать офлайн; удерживайте — удалить навсегда из облака"
          }
          className={`relative w-9 h-9 flex items-center justify-center shrink-0 select-none touch-manipulation transition-colors disabled:opacity-60 ${
            isDownloading
              ? "text-[#F5F5F5]"
              : isCached
              ? "text-[#22C55E] hover:text-[#4ADE80]"
              : holdProgress > 0
              ? "text-[#EF4444]"
              : "text-[#8A8A8A] hover:text-[#FFFFFF]"
          }`}
        >
          {holdProgress > 0 && (
            <svg
              viewBox="0 0 36 36"
              className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
              aria-hidden="true"
            >
              <circle
                cx="18"
                cy="18"
                r={HOLD_RING_RADIUS}
                fill="none"
                stroke="rgba(239, 68, 68, 0.25)"
                strokeWidth="2.5"
              />
              <circle
                cx="18"
                cy="18"
                r={HOLD_RING_RADIUS}
                fill="none"
                stroke="#EF4444"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={HOLD_RING_CIRCUMFERENCE}
                strokeDashoffset={ringOffset}
              />
            </svg>
          )}

          {isDownloading ? (
            <Loader2 size={16} strokeWidth={1.75} className="animate-spin" />
          ) : (
            <ArrowDownToLine size={16} strokeWidth={2} />
          )}
        </button>
      )}

      {/* Кнопка лайка */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleLike(track);
        }}
        aria-label="Лайк"
        className="p-2 text-[#8A8A8A] hover:text-[#FFFFFF] shrink-0 transition-colors"
      >
        <Heart
          size={16}
          strokeWidth={1.75}
          className={track.is_liked ? "fill-[#FFFFFF] text-[#FFFFFF]" : ""}
        />
      </button>
    </div>
  );
});

function TrackList({
  tracks = [],
  currentTrack,
  cachedIds = new Set(),
  downloadingIds = new Set(),
  savingWaveIds = new Set(),
  copyingFriendIds = new Set(),
  ownedFingerprints = new Set(),
  accessToken,
  sectionTitle,
  emptyMessage,
  activeView,
  onSelectView,
  myCount = 0,
  likedCount = 0,
  yandexWaveCount = 0,
  yandexLikesCount = 0,
  isYandexWaveView = false,
  isRefreshingWave = false,
  waveStatusText = "",
  onRefreshWave,
  onSaveWaveTrack,
  onAddFriendTrack,
  isDeletedView = false,
  ignoredTracks = [],
  isLoadingIgnored = false,
  restoringIgnoredIds = new Set(),
  onRestoreIgnoredTrack,
  onSelectTrack,
  onToggleLike,
  onToggleDownload,
  onRequestCloudDelete,
  statusMessage,
}) {
  const showDeletedView = Boolean(
    isDeletedView || activeView?.type === "deleted"
  );
  const isCloudCategory =
    activeView?.type === "my" || activeView?.type === "liked";
  const isYandexCategory =
    activeView?.type === "yandex_wave" || activeView?.type === "yandex_likes";
  const isFriendView = activeView?.type === "friend";

  const checkIsAlreadyOwned = useCallback(
    (track) => {
      if (!isFriendView || !ownedFingerprints || ownedFingerprints.size === 0) {
        return false;
      }
      if (track.drive_audio_id && ownedFingerprints.has(`drive:${track.drive_audio_id}`)) {
        return true;
      }
      if (track.youtube_id && ownedFingerprints.has(`yt:${track.youtube_id}`)) {
        return true;
      }
      if (track.yandex_track_id && ownedFingerprints.has(`ym:${track.yandex_track_id}`)) {
        return true;
      }
      return false;
    },
    [isFriendView, ownedFingerprints]
  );

  const renderWaveRefreshButton = () => (
    <div className="flex flex-col items-center justify-center gap-2 py-6 px-4">
      <button
        type="button"
        onClick={onRefreshWave}
        disabled={isRefreshingWave}
        className="inline-flex items-center justify-center gap-2 bg-[#22C55E] hover:bg-[#16A34A] text-[#0A0A0A] font-semibold px-6 py-2.5 rounded-lg text-sm disabled:opacity-60 transition-colors cursor-pointer"
      >
        <RefreshCw
          size={16}
          strokeWidth={2.2}
          className={isRefreshingWave ? "animate-spin" : ""}
        />
        <span>
          {isRefreshingWave
            ? "Подгружаем 5 свежих треков..."
            : "Обновить Волну (+5 треков)"}
        </span>
      </button>

      {waveStatusText && (
        <span className="text-xs text-[#8A8A8A] text-center">
          {waveStatusText}
        </span>
      )}
    </div>
  );

  return (
    <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#121212] overflow-hidden">
      {/* Плашка статуса / ошибок */}
      {statusMessage && (
        <div className="px-4 py-2 bg-[#181818] border-b border-[#2A2A2A] text-xs text-[#FFFFFF] shrink-0">
          {statusMessage}
        </div>
      )}

      {/* Верхние вкладки категорий на ПК с жёлтой общей рамкой: Облачный диск */}
      {isCloudCategory && onSelectView && (
        <div className="hidden md:block px-3 pt-3 pb-2 bg-[#121212] shrink-0">
          <div className="grid grid-cols-2 bg-[#141414] border border-[#FFCC00] rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => onSelectView({ type: "my" })}
              className={`flex items-center justify-center gap-2.5 px-5 py-4 text-base font-semibold border-r border-[#FFCC00]/30 transition-colors ${
                activeView.type === "my"
                  ? "bg-[#1E1E1E] text-[#FFCC00]"
                  : "bg-[#141414] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#1A1A1A]"
              }`}
            >
              <Music size={18} strokeWidth={1.9} />
              <span>Мои треки</span>
              <span className="text-sm font-medium text-[#8A8A8A] tabular-nums">
                {myCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onSelectView({ type: "liked" })}
              className={`flex items-center justify-center gap-2.5 px-5 py-4 text-base font-semibold transition-colors ${
                activeView.type === "liked"
                  ? "bg-[#1E1E1E] text-[#FFCC00]"
                  : "bg-[#141414] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#1A1A1A]"
              }`}
            >
              <Heart size={18} strokeWidth={1.9} />
              <span>Любимое</span>
              <span className="text-sm font-medium text-[#8A8A8A] tabular-nums">
                {likedCount}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Верхние вкладки категорий на ПК с жёлтой общей рамкой: ЯНДЕКС */}
      {isYandexCategory && onSelectView && (
        <div className="hidden md:block px-3 pt-3 pb-2 bg-[#121212] shrink-0">
          <div className="grid grid-cols-2 bg-[#141414] border border-[#FFCC00] rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => onSelectView({ type: "yandex_wave" })}
              className={`flex items-center justify-center gap-2.5 px-5 py-4 text-base font-semibold border-r border-[#FFCC00]/30 transition-colors ${
                activeView.type === "yandex_wave"
                  ? "bg-[#1E1E1E] text-[#FFCC00]"
                  : "bg-[#141414] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#1A1A1A]"
              }`}
            >
              <Waves size={18} strokeWidth={1.9} />
              <span>Моя волна</span>
              <span className="text-sm font-medium text-[#8A8A8A] tabular-nums">
                {yandexWaveCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onSelectView({ type: "yandex_likes" })}
              className={`flex items-center justify-center gap-2.5 px-5 py-4 text-base font-semibold transition-colors ${
                activeView.type === "yandex_likes"
                  ? "bg-[#1E1E1E] text-[#FFCC00]"
                  : "bg-[#141414] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#1A1A1A]"
              }`}
            >
              <Music size={18} strokeWidth={1.9} />
              <span>Мои треки Яндекс</span>
              <span className="text-sm font-medium text-[#8A8A8A] tabular-nums">
                {yandexLikesCount}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Заголовок показывается только для разделов без верхних вкладок (Друзья / Удалённое) */}
      {sectionTitle && !isCloudCategory && !isYandexCategory && (
        <div className="flex items-center justify-between px-4 py-2.5 bg-[#181818] border-b border-[#2A2A2A] shrink-0">
          <span className="text-xs font-medium text-[#FFFFFF] truncate">
            {sectionTitle}
          </span>
          <span className="text-xs text-[#8A8A8A] tabular-nums shrink-0">
            {showDeletedView ? ignoredTracks.length : tracks.length}
          </span>
        </div>
      )}

      {/* Прокручиваемый список треков или раздел «Удалённое» */}
      <div className="flex-1 overflow-y-auto">
        {showDeletedView ? (
          <DeletedTracksView
            ignoredTracks={ignoredTracks}
            onRestoreTrack={onRestoreIgnoredTrack}
            isLoading={isLoadingIgnored}
            restoringIds={restoringIgnoredIds}
            emptyMessage={emptyMessage}
          />
        ) : tracks.length === 0 ? (
          <div className="min-h-full flex flex-col items-center justify-center px-6 py-8 text-center">
            <div className="text-sm text-[#8A8A8A]">
              {emptyMessage || "Треков пока нет."}
            </div>
            {isYandexWaveView && renderWaveRefreshButton()}
          </div>
        ) : (
          <>
            {tracks.map((track, idx) => (
              <TrackRow
                key={track.id}
                track={track}
                index={idx}
                isActive={currentTrack?.id === track.id}
                isCached={cachedIds.has(String(track.id))}
                isDownloading={downloadingIds.has(String(track.id))}
                isYandexWaveTrack={track.source === "yandex_wave"}
                isFriendTrack={isFriendView}
                isAlreadyOwned={checkIsAlreadyOwned(track)}
                isCopyingFriend={copyingFriendIds.has(String(track.id))}
                isSavingWave={savingWaveIds.has(String(track.id))}
                accessToken={accessToken}
                onSelect={onSelectTrack}
                onToggleLike={onToggleLike}
                onToggleDownload={onToggleDownload}
                onRequestCloudDelete={onRequestCloudDelete}
                onSaveWaveTrack={onSaveWaveTrack}
                onAddFriendTrack={onAddFriendTrack}
              />
            ))}

            {isYandexWaveView && renderWaveRefreshButton()}
          </>
        )}
      </div>
    </main>
  );
}

export default React.memo(TrackList);
