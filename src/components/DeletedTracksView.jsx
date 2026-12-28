import React from "react";
import { Loader2, RotateCcw, Trash2 } from "lucide-react";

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
 * Экран раздела «Удалённое»: отображает чёрный список ignored_tracks
 * с бейджем источника (YouTube / Яндекс Музыка) и кнопкой возврата в синхронизацию.
 */
export default function DeletedTracksView({
  ignoredTracks = [],
  onRestoreTrack,
  isLoading = false,
  restoringIds = new Set(),
  emptyMessage = "Список удалённых треков пуст.",
}) {
  if (isLoading && ignoredTracks.length === 0) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-sm text-[#8A8A8A] px-6 text-center">
        <Loader2 size={16} className="animate-spin text-[#FFCC00]" />
        <span>Загрузка удалённых треков...</span>
      </div>
    );
  }

  if (ignoredTracks.length === 0) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-[#8A8A8A] px-6 text-center">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div>
      {ignoredTracks.map((row, idx) => {
        const rowKey = String(row.id);
        const isRestoring = restoringIds.has(rowKey);
        const badge = getIgnoredSourceBadge(row);

        return (
          <div
            key={rowKey}
            className="flex items-center gap-3 px-3 md:px-4 py-2.5 border-b border-[#2A2A2A] bg-[#121212] hover:bg-[#181818] text-[#F5F5F5] transition-colors"
          >
            {/* Порядковый номер удалённой записи */}
            <div className="w-7 text-right text-xs tabular-nums text-[#8A8A8A] shrink-0">
              {idx + 1}
            </div>

            {/* Квадратная иконка-заглушка */}
            <div className="w-10 h-10 aspect-square bg-[#181818] border border-[#2A2A2A] shrink-0 flex items-center justify-center">
              <Trash2 size={16} className="text-[#8A8A8A]" />
            </div>

            {/* Название, бейдж источника и исполнитель */}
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

            {/* Кнопка возврата трека в синхронизацию */}
            <button
              type="button"
              onClick={() => onRestoreTrack && onRestoreTrack(row)}
              disabled={isRestoring}
              title="Удалить из чёрного списка, чтобы бот снова скачал трек при следующей синхронизации"
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 bg-[#181818] border border-[#2A2A2A] text-xs font-medium text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] disabled:opacity-50 transition-colors shrink-0"
            >
              {isRestoring ? (
                <Loader2 size={14} className="animate-spin text-[#FFCC00]" />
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
      })}
    </div>
  );
}