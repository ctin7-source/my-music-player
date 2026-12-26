import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
import { getSavedToken, requestGoogleToken } from "./lib/googleDrive";
import {
  getAudioObjectUrl,
  getCachedAudioIds,
  getCoverObjectUrl,
} from "./lib/mediaCache";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import VolumeBar from "./components/VolumeBar";
import PlayerBar from "./components/PlayerBar";
import LyricsView from "./components/LyricsView";

const FADE_OUT_SECONDS = 4;

export default function App() {
  const [tracks, setTracks] = useState([]);
  const [activeTab, setActiveTab] = useState("all"); // "all" | "liked"
  const [currentTrack, setCurrentTrack] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(() => {
    const saved = Number(localStorage.getItem("player_volume"));
    return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 0.8;
  });
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("all"); // "off" | "all" | "one"
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [accessToken, setAccessToken] = useState(() => getSavedToken());
  const [cachedIds, setCachedIds] = useState(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Аудио и Web Audio API ссылки
  const audioRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const objectUrlRef = useRef(null);
  const volumeRef = useRef(volume);

  useEffect(() => {
    volumeRef.current = volume;
    localStorage.setItem("player_volume", String(volume));
  }, [volume]);

  // Загрузка списка треков из Supabase
  const loadTracks = useCallback(async () => {
    setIsLoading(true);
    const { data, error } = await supabase
      .from("tracks")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      setStatusMessage("Ошибка загрузки базы Supabase: " + error.message);
    } else if (data) {
      setTracks(data);
      const cached = await getCachedAudioIds(data.map((t) => t.drive_audio_id));
      setCachedIds(cached);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    loadTracks();
  }, [loadTracks]);

  const visibleTracks = useMemo(() => {
    return activeTab === "liked" ? tracks.filter((t) => t.is_liked) : tracks;
  }, [tracks, activeTab]);

  const likedCount = useMemo(
    () => tracks.filter((t) => t.is_liked).length,
    [tracks]
  );

  // Инициализация Web Audio API (один раз на элемент <audio>)
  const ensureAudioGraph = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!audioCtxRef.current) {
      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContextClass();
      const source = ctx.createMediaElementSource(audio);
      const gainNode = ctx.createGain();
      gainNode.gain.value = volumeRef.current;

      source.connect(gainNode);
      gainNode.connect(ctx.destination);

      audioCtxRef.current = ctx;
      sourceNodeRef.current = source;
      gainNodeRef.current = gainNode;
    }

    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume();
    }
  }, []);

  // Плавное затухание за 4 секунды до конца через GainNode
  const applyGainWithFade = useCallback(() => {
    const audio = audioRef.current;
    const gainNode = gainNodeRef.current;
    const ctx = audioCtxRef.current;
    if (!audio || !gainNode || !ctx) return;

    const dur = audio.duration;
    const cur = audio.currentTime;
    let fadeFactor = 1;

    if (Number.isFinite(dur) && dur > FADE_OUT_SECONDS * 2) {
      const remaining = dur - cur;
      if (remaining <= FADE_OUT_SECONDS) {
        fadeFactor = Math.max(0, remaining / FADE_OUT_SECONDS);
      }
    }

    const targetGain = volumeRef.current * fadeFactor;
    gainNode.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.04);
  }, []);

  // Обновление громкости при движении правого ползунка
  useEffect(() => {
    applyGainWithFade();
  }, [volume, applyGainWithFade]);

  const handleConnectDrive = async () => {
    try {
      setStatusMessage("");
      const token = await requestGoogleToken("consent");
      setAccessToken(token);
    } catch (err) {
      setStatusMessage("Не удалось подключить Google Диск: " + err.message);
    }
  };

  // Запуск конкретного трека
  const playTrack = useCallback(
    async (track) => {
      if (!track) return;
      const audio = audioRef.current;
      if (!audio) return;

      ensureAudioGraph();
      setCurrentTrack(track);
      setStatusMessage("");

      try {
        let token = accessToken || getSavedToken();
        let url;
        try {
          url = await getAudioObjectUrl(track.drive_audio_id, token);
        } catch (err) {
          if (err.message === "AUTH_REQUIRED" || err.message === "AUTH_EXPIRED") {
            token = await requestGoogleToken("");
            setAccessToken(token);
            url = await getAudioObjectUrl(track.drive_audio_id, token);
          } else {
            throw err;
          }
        }

        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = url;

        audio.src = url;
        audio.currentTime = 0;

        // Сброс усиления к текущей громкости перед стартом
        if (gainNodeRef.current && audioCtxRef.current) {
          gainNodeRef.current.gain.cancelScheduledValues(
            audioCtxRef.current.currentTime
          );
          gainNodeRef.current.gain.setValueAtTime(
            volumeRef.current,
            audioCtxRef.current.currentTime
          );
        }

        await audio.play();
        setIsPlaying(true);

        // Помечаем трек как закэшированный офлайн
        setCachedIds((prev) => new Set(prev).add(track.drive_audio_id));
      } catch (err) {
        setIsPlaying(false);
        setStatusMessage("Ошибка воспроизведения: " + err.message);
      }
    },
    [accessToken, ensureAudioGraph]
  );

  const handleSelectTrack = (track) => {
    if (currentTrack?.id === track.id) {
      // Нажатие на уже активный трек открывает режим текста
      setIsLyricsOpen(true);
      return;
    }
    playTrack(track);
  };

  const handleTogglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    ensureAudioGraph();
    if (audio.paused) {
      await audio.play();
      setIsPlaying(true);
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [currentTrack, ensureAudioGraph]);

  const handleNext = useCallback(() => {
    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (repeatMode === "one" && currentTrack) {
      playTrack(currentTrack);
      return;
    }

    if (shuffle && list.length > 1) {
      let nextIdx;
      const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
      do {
        nextIdx = Math.floor(Math.random() * list.length);
      } while (nextIdx === curIdx);
      playTrack(list[nextIdx]);
      return;
    }

    const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
    const nextIdx = curIdx + 1;
    if (nextIdx < list.length) {
      playTrack(list[nextIdx]);
    } else if (repeatMode === "all") {
      playTrack(list[0]);
    } else {
      setIsPlaying(false);
    }
  }, [visibleTracks, tracks, repeatMode, shuffle, currentTrack, playTrack]);

  const handlePrev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      applyGainWithFade();
      return;
    }

    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;
    const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
    const prevIdx = curIdx <= 0 ? list.length - 1 : curIdx - 1;
    playTrack(list[prevIdx]);
  }, [visibleTracks, tracks, currentTrack, playTrack, applyGainWithFade]);

  const handleSeek = useCallback(
    (time) => {
      const audio = audioRef.current;
      if (!audio) return;
      audio.currentTime = time;
      setCurrentTime(time);
      applyGainWithFade();
    },
    [applyGainWithFade]
  );

  const handleToggleLike = async (track) => {
    const nextLiked = !track.is_liked;

    // Оптимистичное обновление интерфейса
    setTracks((prev) =>
      prev.map((t) => (t.id === track.id ? { ...t, is_liked: nextLiked } : t))
    );
    if (currentTrack?.id === track.id) {
      setCurrentTrack((prev) => ({ ...prev, is_liked: nextLiked }));
    }

    const { error } = await supabase
      .from("tracks")
      .update({ is_liked: nextLiked })
      .eq("id", track.id);

    if (error) {
      setStatusMessage("Не удалось сохранить лайк: " + error.message);
      loadTracks();
    }
  };

  const handleLyricsLoaded = (trackId, lrc) => {
    setTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, lyrics: lrc } : t))
    );
    setCurrentTrack((prev) =>
      prev?.id === trackId ? { ...prev, lyrics: lrc } : prev
    );
  };

  const cycleRepeat = () => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  };

  // Привязка системных клавиш (Windows 10) и экрана блокировки (Android) через Media Session API
  useEffect(() => {
    if (!("mediaSession" in navigator) || !currentTrack) return;

    let active = true;
    const updateMetadata = async () => {
      let artwork = [];
      if (currentTrack.drive_cover_id) {
        const coverUrl = await getCoverObjectUrl(
          currentTrack.drive_cover_id,
          accessToken
        );
        if (active && coverUrl) {
          artwork = [{ src: coverUrl, sizes: "512x512", type: "image/jpeg" }];
        }
      }
      if (!active) return;

      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: "MyMusicPlayer",
        artwork,
      });
    };

    updateMetadata();

    navigator.mediaSession.setActionHandler("play", () => handleTogglePlay());
    navigator.mediaSession.setActionHandler("pause", () => handleTogglePlay());
    navigator.mediaSession.setActionHandler("previoustrack", () => handlePrev());
    navigator.mediaSession.setActionHandler("nexttrack", () => handleNext());
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (details.seekTime !== undefined) handleSeek(details.seekTime);
    });

    return () => {
      active = false;
    };
  }, [
    currentTrack,
    accessToken,
    handleTogglePlay,
    handlePrev,
    handleNext,
    handleSeek,
  ]);

  // Синхронизация прогресса в Media Session
  useEffect(() => {
    if (
      "mediaSession" in navigator &&
      "setPositionState" in navigator.mediaSession &&
      duration > 0
    ) {
      try {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: 1,
          position: Math.min(currentTime, duration),
        });
      } catch {
        // Игнорируем временные расхождения при переключении трека
      }
    }
  }, [currentTime, duration]);

  // Обработка событий элемента <audio> и плавный цикл Fade-out
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
      applyGainWithFade();
    };
    const onLoadedMetadata = () => setDuration(audio.duration || 0);
    const onEnded = () => handleNext();
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);

    return () => {
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
    };
  }, [handleNext, applyGainWithFade]);

  return (
    <div className="h-full flex flex-col bg-[#0F0F0F] text-[#F5F5F5]">
      <audio ref={audioRef} preload="auto" />

      {/* Рабочая область: 3 колонки на ПК, адаптивная колонка на Android */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          totalCount={tracks.length}
          likedCount={likedCount}
          isDriveConnected={Boolean(accessToken)}
          onConnectDrive={handleConnectDrive}
          onRefresh={loadTracks}
          isLoading={isLoading}
        />

        <TrackList
          tracks={visibleTracks}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          cachedIds={cachedIds}
          accessToken={accessToken}
          isDriveConnected={Boolean(accessToken)}
          onConnectDrive={handleConnectDrive}
          onSelectTrack={handleSelectTrack}
          onToggleLike={handleToggleLike}
          statusMessage={statusMessage}
        />

        <VolumeBar volume={volume} onChange={setVolume} />
      </div>

      {/* Нижняя панель управления */}
      <PlayerBar
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        shuffle={shuffle}
        repeatMode={repeatMode}
        accessToken={accessToken}
        isLyricsOpen={isLyricsOpen}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onCycleRepeat={cycleRepeat}
        onToggleLike={handleToggleLike}
        onToggleLyrics={() => setIsLyricsOpen((v) => !v)}
      />

      {/* Полноэкранный режим текста песни (без обложки) */}
      {isLyricsOpen && currentTrack && (
        <LyricsView
          track={currentTrack}
          currentTime={currentTime}
          onSeek={handleSeek}
          onClose={() => setIsLyricsOpen(false)}
          onLyricsLoaded={handleLyricsLoaded}
        />
      )}
    </div>
  );
}
