import React, { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { saveTrackLyrics } from "../lib/lyrics";

/**
 * Модальные окна плеера:
 * 1) Подтверждение полного удаления трека из облака (Google Диск и сайт через drive_delete_queue);
 * 2) Модальное окно редактирования текста / LRC-таймкодов песни (editingLyricsTrack).
 */
export default function PlayerBars({
  cloudDeleteTrack = null,
  isDeletingFromCloud = false,
  onCancelCloudDelete,
  onConfirmCloudDelete,
  editingLyricsTrack = null,
  onCloseLyricsEditor,
  onLyricsSaved,
}) {
  const [draftLyrics, setDraftLyrics] = useState("");
  const [isSavingLyrics, setIsSavingLyrics] = useState(false);
  const [lyricsError, setLyricsError] = useState("");

  useEffect(() => {
    if (editingLyricsTrack) {
      setDraftLyrics(editingLyricsTrack.lyrics || "");
      setLyricsError("");
    }
  }, [editingLyricsTrack]);

  const handleSaveLyrics = async () => {
    if (!editingLyricsTrack || isSavingLyrics) return;
    setIsSavingLyrics(true);
    setLyricsError("");

    try {
      const saved = await saveTrackLyrics(editingLyricsTrack.id, draftLyrics);
      if (onLyricsSaved) {
        onLyricsSaved(editingLyricsTrack.id, saved);
      }
      if (onCloseLyricsEditor) {
        onCloseLyricsEditor();
      }
    } catch (err) {
      setLyricsError("Не удалось сохранить текст: " + (err?.message || String(err)));
    } finally {
      setIsSavingLyrics(false);
    }
  };

  if (!cloudDeleteTrack && !editingLyricsTrack) {
    return null;
  }

  return (
    <>
      {/* Модальное окно подтверждения удаления трека навсегда (Google Диск и сайт) */}
      {cloudDeleteTrack && (
        <div
          onClick={() => !isDeletingFromCloud && onCancelCloudDelete && onCancelCloudDelete()}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#000000]/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm bg-[#181818] border border-[#2A2A2A] p-5 space-y-4"
          >
            <div className="space-y-1.5">
              <h2 className="text-sm font-semibold text-[#FFFFFF] leading-snug">
                Удалить «{cloudDeleteTrack.title}» навсегда из облака (Google
                Диск и сайт)?
              </h2>
              <p className="text-xs text-[#8A8A8A]">
                Трек будет удалён из базы сайта, а его файлы на Google Диске
                будут поставлены в очередь на физическое удаление.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onCancelCloudDelete}
                disabled={isDeletingFromCloud}
                className="px-4 py-2 text-xs font-medium bg-[#121212] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-50 transition-colors"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={onConfirmCloudDelete}
                disabled={isDeletingFromCloud}
                className="px-4 py-2 text-xs font-semibold bg-red-600 border border-red-600 text-[#FFFFFF] hover:bg-red-500 disabled:opacity-50 transition-colors"
              >
                {isDeletingFromCloud ? "Удаление..." : "Удалить навсегда"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модальное окно редактирования текста песни (обычный текст или LRC) */}
      {editingLyricsTrack && (
        <div
          onClick={() => !isSavingLyrics && onCloseLyricsEditor && onCloseLyricsEditor()}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#000000]/80 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-[#181818] border border-[#2A2A2A]"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#2A2A2A]">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#FFFFFF] truncate">
                  Текст песни · {editingLyricsTrack.title}
                </div>
                <div className="text-xs text-[#8A8A8A] truncate">
                  {editingLyricsTrack.artist}
                </div>
              </div>

              <button
                type="button"
                onClick={onCloseLyricsEditor}
                disabled={isSavingLyrics}
                aria-label="Закрыть редактор текста"
                className="p-1.5 text-[#8A8A8A] hover:text-[#FFFFFF] disabled:opacity-40"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 flex flex-col p-4 gap-3 min-h-0">
              {lyricsError && (
                <div className="px-3 py-2 bg-[#121212] border border-red-500/50 text-xs text-red-400">
                  {lyricsError}
                </div>
              )}

              <div className="text-xs text-[#8A8A8A]">
                Вставьте обычный текст или синхронизированный LRC вида [00:15.00]
                Строка.
              </div>

              <textarea
                value={draftLyrics}
                onChange={(e) => setDraftLyrics(e.target.value)}
                placeholder="Вставьте или введите текст песни..."
                rows={12}
                className="flex-1 w-full p-3 bg-[#121212] border border-[#2A2A2A] text-sm text-[#F5F5F5] placeholder-[#666666] leading-relaxed resize-none focus:outline-none focus:border-[#FFCC00] font-mono"
              />

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onCloseLyricsEditor}
                  disabled={isSavingLyrics}
                  className="px-4 py-2 text-xs font-medium bg-[#121212] border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] disabled:opacity-40 transition-colors"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  onClick={handleSaveLyrics}
                  disabled={isSavingLyrics}
                  className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] disabled:opacity-40 transition-colors"
                >
                  <Check size={14} strokeWidth={2} />
                  <span>{isSavingLyrics ? "Сохранение..." : "Сохранить"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}