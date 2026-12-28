import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  X,
  Search,
  Play,
  Pause,
  RotateCcw,
  Undo2,
  Loader2,
  Keyboard,
  FileText,
} from "lucide-react";
import {
  cleanTrackMetadata,
  formatLrcTimestamp,
  saveTrackLyrics,
  searchLrclibCandidates,
  stripLrcTimestamps,
} from "../lib/lyrics";

function formatDurationBadge(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return "";
  const m = Math.floor(n / 60);
  const s = Math.floor(n % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

/**
 * Модальные окна плеера:
 * 1) Подтверждение полного удаления трека из облака (Google Диск и сайт через drive_delete_queue);
 * 2) Единый редактор текста песни с поиском в LRCLIB и режимом Tap-to-Sync разметки на клавишу Пробел.
 */
export default function PlayerBars({
  cloudDeleteTrack = null,
  isDeletingFromCloud = false,
  onCancelCloudDelete,
  onConfirmCloudDelete,
  editingLyricsTrack = null,
  audioRef = null,
  isPlaying = false,
  onTogglePlay,
  onSeekCommit,
  onCloseLyricsEditor,
  onLyricsSaved,
}) {
  const [activeTab, setActiveTab] = useState("edit"); // "edit" | "search" | "sync"
  const [draftLyrics, setDraftLyrics] = useState("");
  const [isSavingLyrics, setIsSavingLyrics] = useState(false);
  const [lyricsError, setLyricsError] = useState("");

  // Состояние вкладки поиска в LRCLIB
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  // Состояние вкладки Tap-to-Sync (разметка таймкодов на Пробел)
  const [syncLines, setSyncLines] = useState([]);
  const [syncCursor, setSyncCursor] = useState(0);
  const syncListRef = useRef(null);

  useEffect(() => {
    if (!editingLyricsTrack) return;
    const initialText = editingLyricsTrack.lyrics || "";
    setDraftLyrics(initialText);
    setLyricsError("");
    setActiveTab("edit");

    const cleaned = cleanTrackMetadata(
      editingLyricsTrack.title,
      editingLyricsTrack.artist
    );
    const defaultQ = [
      cleaned.artist,
      cleaned.title || editingLyricsTrack.title,
    ]
      .filter(Boolean)
      .join(" ");
    setSearchQuery(defaultQ);
    setSearchResults([]);
    setHasSearched(false);

    const plain = stripLrcTimestamps(initialText);
    setSyncLines(plain.map((text) => ({ text, timeSec: null })));
    setSyncCursor(0);
  }, [editingLyricsTrack]);

  // При переходе во вкладку «Разметка на Пробел» подготавливаем строки из текущего черновика
  const handleSwitchToSyncTab = useCallback(() => {
    const plain = stripLrcTimestamps(draftLyrics);
    if (plain.length === 0) {
      setLyricsError(
        "Сначала вставьте или найдите в LRCLIB текст песни без таймкодов, чтобы разметить его на Пробел."
      );
      return;
    }
    setLyricsError("");
    setSyncLines(plain.map((text) => ({ text, timeSec: null })));
    setSyncCursor(0);
    setActiveTab("sync");
  }, [draftLyrics]);

  // Собирает готовый LRC-текст из размеченных строк и переносит его в черновик
  const commitSyncedLinesToDraft = useCallback((lines) => {
    const built = lines
      .map((item) =>
        item.timeSec !== null
          ? `${formatLrcTimestamp(item.timeSec)} ${item.text}`
          : item.text
      )
      .join("\n");
    setDraftLyrics(built);
  }, []);

  // Фиксация таймкода текущей строки по нажатию Пробела или кнопки «Отметить строку»
  const handleStampCurrentLine = useCallback(() => {
    if (syncLines.length === 0 || syncCursor >= syncLines.length) return;
    const audio = audioRef?.current;
    const nowSec =
      audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

    setSyncLines((prev) => {
      const next = prev.map((item, idx) =>
        idx === syncCursor ? { ...item, timeSec: Math.max(0, nowSec) } : item
      );
      commitSyncedLinesToDraft(next);
      return next;
    });
    setSyncCursor((prev) => Math.min(syncLines.length, prev + 1));
  }, [syncLines.length, syncCursor, audioRef, commitSyncedLinesToDraft]);

  // Шаг назад при разметке (стирает таймкод предыдущей строки и откатывает аудио на 2 сек назад)
  const handleUndoStamp = useCallback(() => {
    if (syncLines.length === 0 || syncCursor <= 0) return;
    const targetIdx = syncCursor - 1;
    const prevLineTime = syncLines[Math.max(0, targetIdx - 1)]?.timeSec;

    setSyncLines((prev) => {
      const next = prev.map((item, idx) =>
        idx >= targetIdx ? { ...item, timeSec: null } : item
      );
      commitSyncedLinesToDraft(next);
      return next;
    });
    setSyncCursor(targetIdx);

    if (onSeekCommit && Number.isFinite(prevLineTime)) {
      onSeekCommit(Math.max(0, prevLineTime - 1.2));
    }
  }, [syncLines, syncCursor, commitSyncedLinesToDraft, onSeekCommit]);

  const handleResetStamps = useCallback(() => {
    setSyncLines((prev) => {
      const reset = prev.map((item) => ({ ...item, timeSec: null }));
      commitSyncedLinesToDraft(reset);
      return reset;
    });
    setSyncCursor(0);
    if (onSeekCommit) onSeekCommit(0);
  }, [commitSyncedLinesToDraft, onSeekCommit]);

  // Глобальный перехват клавиши Пробел и Backspace во вкладке «Разметка на Пробел»
  useEffect(() => {
    if (!editingLyricsTrack || activeTab !== "sync") return;

    const onKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        handleStampCurrentLine();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        handleUndoStamp();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editingLyricsTrack,
    activeTab,
    handleStampCurrentLine,
    handleUndoStamp,
  ]);
  // Автопрокрутка списка строк к текущему курсору во время разметки на Пробел
  useEffect(() => {
    if (activeTab !== "sync" || !syncListRef.current) return;
    const activeRow = syncListRef.current.querySelector(
      `[data-sync-idx="${syncCursor}"]`
    );
    if (activeRow && activeRow.scrollIntoView) {
      activeRow.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [activeTab, syncCursor]);

  const handleRunLrclibSearch = async (e) => {
    if (e) e.preventDefault();
    if (!searchQuery.trim() || isSearching) return;

    setIsSearching(true);
    setLyricsError("");
    setHasSearched(true);

    try {
      const found = await searchLrclibCandidates(
        searchQuery,
        Number(editingLyricsTrack?.duration) || 0
      );
      setSearchResults(found);
    } catch (err) {
      setLyricsError(
        "Ошибка поиска в LRCLIB: " + (err?.message || String(err))
      );
    } finally {
      setIsSearching(false);
    }
  };

  const handlePickCandidate = (candidate) => {
    setDraftLyrics(candidate.lyrics);
    const plain = stripLrcTimestamps(candidate.lyrics);
    setSyncLines(plain.map((text) => ({ text, timeSec: null })));
    setSyncCursor(0);
    setActiveTab("edit");
  };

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
      setLyricsError(
        "Не удалось сохранить текст: " + (err?.message || String(err))
      );
    } finally {
      setIsSavingLyrics(false);
    }
  };

  const syncFinished = useMemo(
    () => syncLines.length > 0 && syncCursor >= syncLines.length,
    [syncLines.length, syncCursor]
  );

  if (!cloudDeleteTrack && !editingLyricsTrack) {
    return null;
  }

  return (
    <>
      {/* Модальное окно подтверждения удаления трека навсегда (Google Диск и сайт) */}
      {cloudDeleteTrack && (
        <div
          onClick={() =>
            !isDeletingFromCloud && onCancelCloudDelete && onCancelCloudDelete()
          }
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#000000]/75 p-4"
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

      {/* Единое модальное окно редактирования текста, поиска LRCLIB и разметки на Пробел */}
      {editingLyricsTrack && (
        <div
          onClick={() =>
            !isSavingLyrics && onCloseLyricsEditor && onCloseLyricsEditor()
          }
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#000000]/80 p-3 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-2xl h-[86vh] max-h-[720px] flex flex-col bg-[#181818] border border-[#2A2A2A]"
          >
            {/* Шапка модалки */}
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#2A2A2A] shrink-0">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#FFFFFF] truncate">
                  Редактор текста · {editingLyricsTrack.title}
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

            {/* Переключатель 3 режимов: Текст / LRC | Поиск LRCLIB | Разметка на Пробел */}
            <div className="grid grid-cols-3 border-b border-[#2A2A2A] bg-[#141414] shrink-0">
              <button
                type="button"
                onClick={() => {
                  setLyricsError("");
                  setActiveTab("edit");
                }}
                className={`flex items-center justify-center gap-1.5 px-2 py-2.5 text-xs font-medium border-r border-[#2A2A2A] transition-colors ${
                  activeTab === "edit"
                    ? "bg-[#181818] text-[#FFCC00]"
                    : "text-[#8A8A8A] hover:text-[#F5F5F5]"
                }`}
              >
                <FileText size={14} />
                <span className="truncate">Текст / LRC</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setLyricsError("");
                  setActiveTab("search");
                }}
                className={`flex items-center justify-center gap-1.5 px-2 py-2.5 text-xs font-medium border-r border-[#2A2A2A] transition-colors ${
                  activeTab === "search"
                    ? "bg-[#181818] text-[#FFCC00]"
                    : "text-[#8A8A8A] hover:text-[#F5F5F5]"
                }`}
              >
                <Search size={14} />
                <span className="truncate">Поиск LRCLIB</span>
              </button>

              <button
                type="button"
                onClick={handleSwitchToSyncTab}
                className={`flex items-center justify-center gap-1.5 px-2 py-2.5 text-xs font-medium transition-colors ${
                  activeTab === "sync"
                    ? "bg-[#181818] text-[#FFCC00]"
                    : "text-[#8A8A8A] hover:text-[#F5F5F5]"
                }`}
              >
                <Keyboard size={14} />
                <span className="truncate">На Пробел</span>
              </button>
            </div>
            {/* Контент выбранной вкладки */}
            <div className="flex-1 flex flex-col p-4 gap-3 min-h-0 overflow-hidden">
              {lyricsError && (
                <div className="px-3 py-2 bg-[#121212] border border-red-500/50 text-xs text-red-400 shrink-0">
                  {lyricsError}
                </div>
              )}

              {/* ВКЛАДКА 1: Ручное редактирование текста или готового LRC */}
              {activeTab === "edit" && (
                <>
                  <div className="text-xs text-[#8A8A8A] shrink-0">
                    Вставьте обычный текст или LRC вида [00:15.00] Строка. Если
                    таймкодов нет — перейдите во вкладку «На Пробел».
                  </div>

                  <textarea
                    value={draftLyrics}
                    onChange={(e) => setDraftLyrics(e.target.value)}
                    placeholder="Вставьте или введите текст песни..."
                    className="flex-1 w-full p-3 bg-[#121212] border border-[#2A2A2A] text-sm text-[#F5F5F5] placeholder-[#666666] leading-relaxed resize-none focus:outline-none focus:border-[#FFCC00] font-mono min-h-0"
                  />
                </>
              )}

              {/* ВКЛАДКА 2: Интерактивный поиск вариантов в базе LRCLIB */}
              {activeTab === "search" && (
                <div className="flex-1 flex flex-col gap-3 min-h-0">
                  <form
                    onSubmit={handleRunLrclibSearch}
                    className="flex items-center gap-2 shrink-0"
                  >
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Исполнитель и название песни..."
                      className="flex-1 min-w-0 px-3 py-2 bg-[#121212] border border-[#2A2A2A] text-xs sm:text-sm text-[#FFFFFF] placeholder-[#666666] focus:outline-none focus:border-[#FFCC00]"
                    />
                    <button
                      type="submit"
                      disabled={isSearching || !searchQuery.trim()}
                      className="flex items-center gap-1.5 px-3.5 py-2 bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] text-xs font-semibold disabled:opacity-50 shrink-0 transition-colors"
                    >
                      {isSearching ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Search size={14} />
                      )}
                      <span>Найти</span>
                    </button>
                  </form>

                  <div className="flex-1 overflow-y-auto border border-[#2A2A2A] bg-[#121212] min-h-0">
                    {isSearching ? (
                      <div className="h-full flex items-center justify-center gap-2 text-xs text-[#8A8A8A] p-6">
                        <Loader2
                          size={15}
                          className="animate-spin text-[#FFCC00]"
                        />
                        <span>Ищем варианты на lrclib.net...</span>
                      </div>
                    ) : searchResults.length === 0 ? (
                      <div className="h-full flex items-center justify-center text-xs text-[#8A8A8A] p-6 text-center">
                        {hasSearched
                          ? "Ничего не найдено. Попробуйте упростить запрос (оставить только название)."
                          : "Нажмите «Найти», чтобы загрузить синхронизированные LRC и тексты из LRCLIB."}
                      </div>
                    ) : (
                      searchResults.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-3 px-3 py-2.5 border-b border-[#2A2A2A] hover:bg-[#181818] transition-colors"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs sm:text-sm font-medium text-[#FFFFFF] truncate">
                                {item.trackName}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 text-[10px] font-semibold border shrink-0 ${
                                  item.isSynced
                                    ? "text-[#FFCC00] border-[#FFCC00]/40 bg-[#FFCC00]/10"
                                    : "text-[#8A8A8A] border-[#2A2A2A] bg-[#141414]"
                                }`}
                              >
                                {item.isSynced ? "LRC" : "Текст"}
                              </span>
                              {item.duration > 0 && (
                                <span className="text-[11px] tabular-nums text-[#8A8A8A] shrink-0">
                                  {formatDurationBadge(item.duration)}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[#8A8A8A] truncate">
                              {item.artistName}
                              {item.albumName ? ` · ${item.albumName}` : ""}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handlePickCandidate(item)}
                            className="px-3 py-1.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:border-[#FFCC00] hover:text-[#FFCC00] shrink-0 transition-colors"
                          >
                            Выбрать
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
              {/* ВКЛАДКА 3: Интерактивная Tap-to-Sync разметка строк на клавишу Пробел */}
              {activeTab === "sync" && (
                <div className="flex-1 flex flex-col gap-2.5 min-h-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#121212] border border-[#2A2A2A] text-xs shrink-0">
                    <span className="text-[#B3B3B3]">
                      Включите трек и нажимайте{" "}
                      <strong className="text-[#FFCC00]">Пробел</strong> в
                      начале каждой строки ({Math.min(syncCursor, syncLines.length)}{" "}
                      из {syncLines.length})
                    </span>

                    <div className="flex items-center gap-1.5">
                      {onTogglePlay && (
                        <button
                          type="button"
                          onClick={onTogglePlay}
                          className="flex items-center gap-1 px-2.5 py-1 bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] font-semibold transition-colors"
                        >
                          {isPlaying ? (
                            <Pause size={12} fill="#000000" />
                          ) : (
                            <Play size={12} fill="#000000" />
                          )}
                          <span>{isPlaying ? "Пауза" : "Старт"}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleUndoStamp}
                        disabled={syncCursor <= 0}
                        title="Шаг назад (Backspace)"
                        className="flex items-center gap-1 px-2 py-1 bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:border-[#FFCC00] disabled:opacity-40 transition-colors"
                      >
                        <Undo2 size={12} />
                        <span>Назад</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleResetStamps}
                        title="Сбросить все таймкоды и начать с 0:00"
                        className="flex items-center gap-1 px-2 py-1 bg-[#181818] border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] transition-colors"
                      >
                        <RotateCcw size={12} />
                        <span>Сброс</span>
                      </button>
                    </div>
                  </div>

                  <div
                    ref={syncListRef}
                    className="flex-1 overflow-y-auto border border-[#2A2A2A] bg-[#121212] divide-y divide-[#1E1E1E] min-h-0"
                  >
                    {syncLines.map((item, idx) => {
                      const isCurrent = idx === syncCursor;
                      const isDone = item.timeSec !== null;
                      return (
                        <div
                          key={idx}
                          data-sync-idx={idx}
                          className={`flex items-center gap-3 px-3 py-2 text-xs sm:text-sm transition-colors ${
                            isCurrent
                              ? "bg-[#FFCC00]/15 text-[#FFCC00] font-semibold"
                              : isDone
                              ? "text-[#F5F5F5]"
                              : "text-[#8A8A8A]"
                          }`}
                        >
                          <span className="w-20 shrink-0 font-mono text-[11px] tabular-nums">
                            {isDone
                              ? formatLrcTimestamp(item.timeSec)
                              : isCurrent
                              ? "[ПРОБЕЛ]"
                              : "[--:--.--]"}
                          </span>
                          <span className="flex-1 break-words">{item.text}</span>
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={handleStampCurrentLine}
                    disabled={syncFinished}
                    className="w-full py-2.5 bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] text-xs sm:text-sm font-bold uppercase tracking-wide disabled:opacity-40 shrink-0 transition-colors"
                  >
                    {syncFinished
                      ? "Все строки размечены — нажмите «Сохранить»"
                      : "Отметить текущую строку (Пробел)"}
                  </button>
                </div>
              )}

              {/* Нижняя панель кнопок Отмена / Сохранить */}
              <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#2A2A2A] shrink-0">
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
