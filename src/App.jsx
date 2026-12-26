import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
import {
  clearSavedToken,
  fetchGoogleUserEmail,
  getSavedToken,
  logoutGoogle,
  requestGoogleToken,
} from "./lib/googleDrive";
import {
  getAudioObjectUrl,
  getCachedAudioIds,
  getCoverObjectUrl,
} from "./lib/mediaCache";
import AuthScreen from "./components/AuthScreen";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import VolumeBar from "./components/VolumeBar";
import PlayerBar from "./components/PlayerBar";
import LyricsView from "./components/LyricsView";

const FADE_OUT_SECONDS = 4;

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
}

function getUserDisplayName(userRow) {
  const name = (userRow?.name || userRow?.display_name || "").trim();
  if (name) return name;
  const email = normalizeEmail(userRow?.email);
  return email ? email.split("@")[0] : "Друг";
}

export default function App() {
  // Авторизация и проверка доступа
  const [authStatus, setAuthStatus] = useState(() =>
    getSavedToken() ? "checking" : "unauthenticated"
  ); // "checking" | "unauthenticated" | "denied" | "allowed"
  const [authError, setAuthError] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [accessToken, setAccessToken] = useState(() => getSavedToken());
  const [currentUserEmail, setCurrentUserEmail] = useState(null);
  const [allowedUsers, setAllowedUsers] = useState([]);

  // Данные плеера
  const [rawTracks, setRawTracks] = useState([]);
  const [likedIds, setLikedIds] = useState(new Set());
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  const [activeView, setActiveView] = useState({ type: "my" }); // "my" | "liked" | "friend"
  const [currentTrackId, setCurrentTrackId] = useState(null);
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

  // Загрузка списка треков, друзей и лайков (вызывается ТОЛЬКО после допуска)
  const loadLibrary = useCallback(async (userEmail) => {
    const email = normalizeEmail(userEmail);
    if (!email) return;

    setIsLoading(true);
    setStatusMessage("");

    const [tracksRes, usersRes, likesRes] = await Promise.all([
      supabase
        .from("tracks")
        .select("*")
        .order("created_at", { ascending: false }),
      supabase.from("allowed_users").select("*"),
      supabase
        .from("user_likes")
        .select("track_id")
        .eq("user_email", email),
    ]);

    if (usersRes.data) {
      setAllowedUsers(usersRes.data);
    }

    if (tracksRes.error) {
      setStatusMessage("Ошибка загрузки базы Supabase: " + tracksRes.error.message);
      setIsLoading(false);
      return;
    }

    const loadedTracks = tracksRes.data || [];
    setRawTracks(loadedTracks);

    if (!likesRes.error && Array.isArray(likesRes.data)) {
      setUseUserLikesTable(true);
      setLikedIds(new Set(likesRes.data.map((row) => row.track_id)));
    } else {
      // Запасной режим, если таблица user_likes ещё не создана в Supabase
      setUseUserLikesTable(false);
      setLikedIds(
        new Set(loadedTracks.filter((t) => t.is_liked).map((t) => t.id))
      );
    }

    const cached = await getCachedAudioIds(
      loadedTracks.map((t) => t.drive_audio_id)
    );
    setCachedIds(cached);
    setIsLoading(false);
  }, []);

  // Проверка токена Google -> получение email -> проверка в allowed_users
  const verifySessionWithToken = useCallback(
    async (token) => {
      setAuthStatus("checking");
      setAuthError("");

      try {
        const email = await fetchGoogleUserEmail(token);
        setCurrentUserEmail(email);

        const { data: users, error } = await supabase
          .from("allowed_users")
          .select("*");

        if (error) {
          throw new Error("Ошибка проверки доступа в Supabase: " + error.message);
        }

        const list = users || [];
        const matchedUser = list.find(
          (u) => normalizeEmail(u.email) === email
        );

        if (!matchedUser) {
          setAllowedUsers([]);
          setAuthStatus("denied");
          return;
        }

        setAllowedUsers(list);
        setAuthStatus("allowed");
        await loadLibrary(email);
      } catch (err) {
        if (err.message === "AUTH_EXPIRED") {
          clearSavedToken();
          setAccessToken(null);
          setCurrentUserEmail(null);
          setAuthStatus("unauthenticated");
          return;
        }
        setAuthError(err.message);
        setAuthStatus("unauthenticated");
      }
    },
    [loadLibrary]
  );

  // Автопроверка сохранённого токена при открытии страницы
  useEffect(() => {
    const saved = getSavedToken();
    if (saved) {
      verifySessionWithToken(saved);
    } else {
      setAuthStatus("unauthenticated");
    }
  }, [verifySessionWithToken]);

  const handleLogin = async () => {
    setIsAuthenticating(true);
    setAuthError("");
    try {
      const token = await requestGoogleToken("select_account");
      setAccessToken(token);
      await verifySessionWithToken(token);
    } catch (err) {
      setAuthError("Не удалось войти через Google: " + err.message);
      setAuthStatus("unauthenticated");
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleLogout = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    logoutGoogle(accessToken);
    setAccessToken(null);
    setCurrentUserEmail(null);
    setAllowedUsers([]);
    setRawTracks([]);
    setLikedIds(new Set());
    setCurrentTrackId(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setIsLyricsOpen(false);
    setActiveView({ type: "my" });
    setStatusMessage("");
    setAuthError("");
    setAuthStatus("unauthenticated");
  };

  // Треки с учётом персонального флага is_liked
  const tracks = useMemo(() => {
    return rawTracks.map((t) => ({
      ...t,
      is_liked: likedIds.has(t.id),
    }));
  }, [rawTracks, likedIds]);

  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === currentTrackId) || null,
    [tracks, currentTrackId]
  );

  const currentUserName = useMemo(() => {
    const me = allowedUsers.find(
      (u) => normalizeEmail(u.email) === currentUserEmail
    );
    return me ? getUserDisplayName(me) : "";
  }, [allowedUsers, currentUserEmail]);

  const myTracks = useMemo(() => {
    if (!currentUserEmail) return [];
    return tracks.filter(
      (t) => normalizeEmail(t.owner_email) === currentUserEmail
    );
  }, [tracks, currentUserEmail]);

  const likedTracks = useMemo(
    () => tracks.filter((t) => t.is_liked),
    [tracks]
  );

  const friends = useMemo(() => {
    return allowedUsers
      .filter((u) => {
        const em = normalizeEmail(u.email);
        return em && em !== currentUserEmail;
      })
      .map((u) => {
        const em = normalizeEmail(u.email);
        const count = tracks.filter(
          (t) => normalizeEmail(t.owner_email) === em
        ).length;
        return {
          email: em,
          name: getUserDisplayName(u),
          count,
        };
      });
  }, [allowedUsers, currentUserEmail, tracks]);

  const visibleTracks = useMemo(() => {
    if (activeView.type === "my") return myTracks;
    if (activeView.type === "liked") return likedTracks;
    if (activeView.type === "friend") {
      return tracks.filter(
        (t) => normalizeEmail(t.owner_email) === activeView.email
      );
    }
    return myTracks;
  }, [activeView, myTracks, likedTracks, tracks]);

  const sectionMeta = useMemo(() => {
    if (activeView.type === "friend") {
      return {
        title: `Друзья · ${activeView.name}`,
        empty: `У пользователя ${activeView.name} пока нет загруженных треков.`,
      };
    }
    if (activeView.type === "liked") {
      return {
        title: null,
        empty:
          "В «Любимом» пока пусто. Нажми на сердце у любого своего трека или трека друга.",
      };
    }
    return {
      title: null,
      empty:
        "В «Моих треках» пока нет музыки. Загрузи треки через Telegram-бота или привяжи owner_email в Supabase.",
    };
  }, [activeView]);

  // Инициализация Web Audio API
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

  useEffect(() => {
    applyGainWithFade();
  }, [volume, applyGainWithFade]);

  // Запуск конкретного трека
  const playTrack = useCallback(
    async (track) => {
      if (!track) return;
      const audio = audioRef.current;
      if (!audio) return;

      ensureAudioGraph();
      setCurrentTrackId(track.id);
      setStatusMessage("");

      try {
        let token = accessToken || getSavedToken();
        let url;
        try {
          url = await getAudioObjectUrl(track.drive_audio_id, token);
        } catch (err) {
          if (
            err.message === "AUTH_REQUIRED" ||
            err.message === "AUTH_EXPIRED"
          ) {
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

  // Лайк: добавляет трек (свой или друга) в «Любимое» текущего пользователя
  const handleToggleLike = async (track) => {
    const nextLiked = !likedIds.has(track.id);

    setLikedIds((prev) => {
      const next = new Set(prev);
      if (nextLiked) next.add(track.id);
      else next.delete(track.id);
      return next;
    });

    let error = null;
    if (useUserLikesTable && currentUserEmail) {
      if (nextLiked) {
        const res = await supabase.from("user_likes").upsert(
          { user_email: currentUserEmail, track_id: track.id },
          { onConflict: "user_email,track_id" }
        );
        error = res.error;
      } else {
        const res = await supabase
          .from("user_likes")
          .delete()
          .eq("user_email", currentUserEmail)
          .eq("track_id", track.id);
        error = res.error;
      }
    } else {
      const res = await supabase
        .from("tracks")
        .update({ is_liked: nextLiked })
        .eq("id", track.id);
      error = res.error;
    }

    if (error) {
      setStatusMessage("Не удалось сохранить лайк: " + error.message);
      loadLibrary(currentUserEmail);
    }
  };

  const handleLyricsLoaded = (trackId, lyrics) => {
    setRawTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, lyrics } : t))
    );
  };

  const cycleRepeat = () => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  };

  // Media Session API (клавиши Windows 10 и экран блокировки Android)
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !("mediaSession" in navigator) ||
      !currentTrack
    ) {
      return;
    }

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
    authStatus,
    currentTrack,
    accessToken,
    handleTogglePlay,
    handlePrev,
    handleNext,
    handleSeek,
  ]);

  useEffect(() => {
    if (
      authStatus === "allowed" &&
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
  }, [authStatus, currentTime, duration]);

  // События элемента <audio>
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
  }, [authStatus, handleNext, applyGainWithFade]);

  // Закрытый экран входа / отказа — плеер не рендерится до прохождения проверки
  if (authStatus !== "allowed") {
    return (
      <AuthScreen
        status={authStatus}
        userEmail={currentUserEmail}
        error={authError}
        isAuthenticating={isAuthenticating}
        onLogin={handleLogin}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="h-full flex flex-col bg-[#0F0F0F] text-[#F5F5F5]">
      <audio ref={audioRef} preload="auto" />

      {/* Рабочая область: 3 колонки на ПК, адаптивная колонка на Android */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <Sidebar
          activeView={activeView}
          onSelectView={setActiveView}
          myCount={myTracks.length}
          likedCount={likedTracks.length}
          friends={friends}
          currentUserName={currentUserName}
          onRefresh={() => loadLibrary(currentUserEmail)}
          onLogout={handleLogout}
          isLoading={isLoading}
        />

        <TrackList
          tracks={visibleTracks}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          cachedIds={cachedIds}
          accessToken={accessToken}
          sectionTitle={sectionMeta.title}
          emptyMessage={sectionMeta.empty}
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
