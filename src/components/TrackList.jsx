import React, { useEffect, useRef, useState } from "react";
import {
  Heart,
  Music,
  ArrowDownToLine,
  Loader2,
  RefreshCw,
  BookmarkPlus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { getCoverObjectUrl } from "../lib/mediaCache";

// Параметры двухуровневого удержания на белой/серой кнопке скачивания (!isCached)
const HOLD_DELETE_MS = 800;
const HOLD_VISUAL_DELAY_MS = 120;
const HOLD_CLICK_CANCEL_MS = 220;
const HOLD_RING_RADIUS = 14;
const HOLD_RING_CIRCUMFERENCE = 2 * Math.PI * HOLD_RING_RADIUS;

/**
 * Проверяет, относится ли трек к YouTube (для обрезки чёрных леттербокс-полос у старых превью 4:3).
 */
function isYouTubeSource(source) {
  const normalized = (source || "").trim().toLowerCase();
  return !normalized || normalized === "youtube";
}

/**
 * Определяет подпись и стиль бейджа источника для записи из таблицы ignored_tracks.
 */
function getIgnoredSourceBadge(row) {
  const src = (row?.source || "").trim().toLowerCase();
  if (row?.yandex_track_id || src.startsWith("yandex")) {
    return {
      label: "Яндекс Музыка",
      className: "text-[#FFCC00] border-[#FFCC00]/40 bg-[#FFCC00]/10",
    };
  }
  return {
    label: "YouTube",
    className: "text-[#F5F5F5] border-[#2A2A2A] bg-[#181818]",
  };
}

/**
 * Одна строка трека в списке:
// ... existing code ...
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

      {/* Название трека и исполнитель */}
// ... existing code ...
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
  isDeletedView = false,
  ignoredTracks = [],
  isLoadingIgnored = false,
  restoringIgnoredIds = new Set(),
  onRestoreIgnoredTrack,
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
// ... existing code ...
      {/* Компактный заголовок текущего раздела */}
      {sectionTitle && (
        <div className="flex items-center justify-between px-4 py-2.5 bg-[#181818] border-b border-[#2A2A2A]">
          <span className="text-xs font-medium text-[#FFFFFF] truncate">
            {sectionTitle}
          </span>
          <span className="text-xs text-[#8A8A8A] tabular-nums shrink-0">
            {isDeletedView ? ignoredTracks.length : tracks.length}
          </span>
        </div>
      )}

      {/* Верхняя панель «Моей волны» с кнопкой запроса +5 свежих треков */}
// ... existing code ...
      {/* Список треков или раздел «Удалённое» */}
      <div className="flex-1 overflow-y-auto">
        {isDeletedView ? (
          isLoadingIgnored && ignoredTracks.length === 0 ? (
            <div className="h-full flex items-center justify-center gap-2 text-sm text-[#8A8A8A] px-6 text-center">
              <Loader2 size={16} className="animate-spin text-[#FFCC00]" />
              <span>Загрузка удалённых треков...</span>
            </div>
          ) : ignoredTracks.length === 0 ? (
            <div className="h-full flex items-center justify-center text-sm text-[#8A8A8A] px-6 text-center">
              {emptyMessage || "Список удалённых треков пуст."}
            </div>
          ) : (
            ignoredTracks.map((row, idx) => {
              const rowKey = String(row.id);
              const isRestoring = restoringIgnoredIds.has(rowKey);
              const badge = getIgnoredSourceBadge(row);

              return (
                <div
                  key={rowKey}
                  className="flex items-center gap-3 px-3 md:px-4 py-2.5 border-b border-[#2A2A2A] bg-[#121212] hover:bg-[#181818] text-[#F5F5F5] transition-colors"
                >
                  <div className="w-7 text-right text-xs tabular-nums text-[#8A8A8A] shrink-0">
                    {idx + 1}
                  </div>

                  <div className="w-10 h-10 aspect-square bg-[#181818] border border-[#2A2A2A] shrink-0 flex items-center justify-center">
                    <Trash2 size={16} className="text-[#8A8A8A]" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-medium text-[#FFFFFF] truncate">
                        {row.title || "Без названия"}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 text-[10px] font-medium border shrink-0 ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div className="text-xs text-[#8A8A8A] truncate">
                      {row.artist || "Неизвестный исполнитель"}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onRestoreIgnoredTrack && onRestoreIgnoredTrack(row)
                    }
                    disabled={isRestoring}
                    title="Удалить из чёрного списка, чтобы бот снова скачал трек при следующей синхронизации"
                    className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 bg-[#181818] border border-[#2A2A2A] text-xs font-medium text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] disabled:opacity-50 transition-colors shrink-0"
                  >
                    {isRestoring ? (
                      <Loader2
                        size={14}
                        className="animate-spin text-[#FFCC00]"
                      />
                    ) : (
                      <RotateCcw size={14} strokeWidth={1.75} />
                    )}
                    <span className="hidden sm:inline">
                      {isRestoring ? "Возврат..." : "Вернуть в синхронизацию"}
                    </span>
                    <span className="sm:hidden">
                      {isRestoring ? "..." : "Вернуть"}
                    </span>
                  </button>
                </div>
              );
            })
          )
        ) : tracks.length === 0 ? (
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