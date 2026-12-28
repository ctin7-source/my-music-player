// ... existing code ...
  // Офлайн-хранилище IndexedDB: ID скачанных треков и треков в процессе скачивания
  const [cachedIds, setCachedIds] = useState(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState(() => new Set());
  // Модальное окно подтверждения полного удаления трека из облака (Google Диск и сайт) по удержанию 800 мс
  const [cloudDeleteTrack, setCloudDeleteTrack] = useState(null);
  const [isDeletingFromCloud, setIsDeletingFromCloud] = useState(false);

  // Состояние CORS-fallback (true, если текущий трек переключён на резервный <audio> без crossOrigin)
// ... existing code ...
    setIsMobileMenuOpen(false);
    setIsMobileFriendsOpen(false);
    setIsMobileSyncMenuOpen(false);
    setCloudDeleteTrack(null);
    setIsRefreshingWave(false);
    setWaveStatusText("");
// ... existing code ...
  /**
   * Открытие окна подтверждения полного удаления трека из облака (по удержанию 800 мс на !isCached).
   */
  const handleRequestCloudDelete = useCallback(
    (track) => {
      if (!track) return;
      const trackKey = String(track.id);
      if (downloadingIds.has(trackKey) || cachedIds.has(trackKey)) return;
      setCloudDeleteTrack(track);
    },
    [cachedIds, downloadingIds]
  );

  /**
   * Полное удаление трека с сайта и из Google Диска:
   * 1) Ставит drive_audio_id / drive_cover_id в таблицу drive_delete_queue для bot.py;
   * 2) Удаляет запись из tracks в Supabase и мгновенно убирает трек из интерфейса (ставит на паузу, если играл).
   */
  const handleConfirmCloudDelete = useCallback(async () => {
    if (!cloudDeleteTrack || isDeletingFromCloud) return;
    const track = cloudDeleteTrack;
    const trackKey = String(track.id);
    setIsDeletingFromCloud(true);
    setStatusMessage("");

    try {
      // 1. Очередь физического удаления файлов с Google Диска через bot.py
      if (track.drive_audio_id || track.drive_cover_id) {
        const { error: queueError } = await supabase
          .from("drive_delete_queue")
          .insert({
            owner_email:
              normalizeEmail(track.owner_email) || resolveOwnerEmail(),
            drive_audio_id: track.drive_audio_id || null,
            drive_cover_id: track.drive_cover_id || null,
          });

        if (queueError) {
          console.error(
            "Ошибка добавления файлов в drive_delete_queue:",
            queueError
          );
        }
      }

      // 2. Удаление трека из таблицы tracks в Supabase
      const { error: deleteError } = await supabase
        .from("tracks")
        .delete()
        .eq("id", track.id);

      if (deleteError) {
        throw new Error(deleteError.message);
      }

      // Если удалённый трек играл или был выбран — ставим на паузу и очищаем аудиопоток
      if (String(currentTrackIdRef.current) === trackKey) {
        playRequestIdRef.current += 1;
        isTrackLoadingRef.current = false;
        playPromiseRef.current = null;
        stopAndClearAudioElement(primaryAudioRef.current);
        stopAndClearAudioElement(fallbackAudioRef.current);
        currentSourceUrlRef.current = null;
        loadedTrackIdRef.current = null;
        if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
          revokeIfNotCached(objectUrlRef.current);
          objectUrlRef.current = null;
        }
        setIsPlaying(false);
        setCurrentTrackId(null);
        setCurrentTime(0);
        setDuration(0);
        setIsLyricsOpen(false);
      }

      // Мгновенно убираем трек из списка и локальных кэшей
      setRawTracks((prev) => {
        const updated = prev.filter((t) => String(t.id) !== trackKey);
        writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
        return updated;
      });

      setLikedIds((prev) => {
        if (!prev.has(track.id)) return prev;
        const next = new Set(prev);
        next.delete(track.id);
        writeJsonToStorage(OFFLINE_LIKES_KEY, Array.from(next));
        return next;
      });

      try {
        await removeCachedAudio(trackKey);
      } catch {
        // Игнорируем, если трека не было в IndexedDB
      }
      setCachedIds((prev) => {
        if (!prev.has(trackKey)) return prev;
        const next = new Set(prev);
        next.delete(trackKey);
        return next;
      });
      evictTrackFromBlobCache(trackKey);

      setCloudDeleteTrack(null);
    } catch (err) {
      setStatusMessage(
        "Не удалось удалить трек из облака: " + (err?.message || String(err))
      );
    } finally {
      setIsDeletingFromCloud(false);
    }
  }, [
    cloudDeleteTrack,
    isDeletingFromCloud,
    resolveOwnerEmail,
    revokeIfNotCached,
    evictTrackFromBlobCache,
  ]);

  /**
   * Короткий клик по кнопке скачивания (↓):
   * - Если трек уже скачан (isCached) — сразу удаляет его из памяти устройства (IndexedDB);
   * - Если трек не скачан (!isCached) — скачивает аудио с Google Диска и сохраняет в IndexedDB.
   */
  const handleToggleDownload = useCallback(
    async (track) => {
      if (!track) return;
      const trackKey = String(track.id);

      if (downloadingIds.has(trackKey)) return;

      if (cachedIds.has(trackKey)) {
        try {
          await removeCachedAudio(trackKey);
          setCachedIds((prev) => {
            const next = new Set(prev);
            next.delete(trackKey);
            return next;
          });
          evictTrackFromBlobCache(trackKey);
        } catch (err) {
          setStatusMessage(
            "Не удалось удалить трек из памяти устройства: " +
              (err?.message || String(err))
          );
        }
        return;
      }

      if (!track.drive_audio_id) {
        setStatusMessage("У этого трека отсутствует файл на Google Диске.");
        return;
      }

      setStatusMessage("");
      setDownloadingIds((prev) => new Set(prev).add(trackKey));

      try {
        await requestPersistentStorage();
        const session = getSavedSession();
        let token = accessToken || session.accessToken;

        try {
          await downloadAndCacheAudio(trackKey, track.drive_audio_id, token);
        } catch (err) {
          if (
            err.message === "AUTH_REQUIRED" ||
            err.message === "AUTH_EXPIRED"
          ) {
            try {
              const freshToken = await refreshTokenSilently(
                resolveOwnerEmail()
              );
              setAccessToken(freshToken);
              setNeedsDriveReauth(false);
              await downloadAndCacheAudio(
                trackKey,
                track.drive_audio_id,
                freshToken
              );
            } catch {
              setNeedsDriveReauth(true);
              throw new Error(
                "Нужно обновить доступ к Google Диску — нажми «Войти» вверху экрана."
              );
            }
          } else {
            throw err;
          }
        }

        setCachedIds((prev) => new Set(prev).add(trackKey));
      } catch (err) {
        setStatusMessage(
          "Ошибка скачивания для офлайна: " + (err?.message || String(err))
        );
      } finally {
        setDownloadingIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [
      accessToken,
      cachedIds,
      downloadingIds,
      resolveOwnerEmail,
      evictTrackFromBlobCache,
    ]
  );

  /**
   * Безопасный CORS-fallback: если основной <audio crossOrigin="anonymous"> выдал ошибку загрузки
// ... existing code ...
          onSelectTrack={handleSelectTrack}
          onToggleLike={handleToggleLike}
          onToggleDownload={handleToggleDownload}
          onRequestCloudDelete={handleRequestCloudDelete}
          statusMessage={statusMessage}
        />

        <VolumeBar
// ... existing code ...
      {/* Подтверждение полного удаления трека из облака (Google Диск и сайт) по удержанию 800 мс */}
      {cloudDeleteTrack && (
        <div
          onClick={() => !isDeletingFromCloud && setCloudDeleteTrack(null)}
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
                onClick={() => setCloudDeleteTrack(null)}
                disabled={isDeletingFromCloud}
                className="px-4 py-2 text-xs font-medium bg-[#121212] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-50 transition-colors"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmCloudDelete}
                disabled={isDeletingFromCloud}
                className="px-4 py-2 text-xs font-semibold bg-red-600 border border-red-600 text-[#FFFFFF] hover:bg-red-500 disabled:opacity-50 transition-colors"
              >
                {isDeletingFromCloud ? "Удаление..." : "Удалить навсегда"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}