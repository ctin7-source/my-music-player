import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Minimize2,
  ChevronDown,
  Pencil,
  Search,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Heart,
  Music,
} from "lucide-react";
import {
  cleanTrackMetadata,
  fetchAndSaveLyrics,
  hasLrcTimestamps,
  parseLrc,
} from "../lib/lyrics";
import { getCoverObjectUrl } from "../lib/mediaCache";

const MANUAL_SCROLL_PAUSE_MS = 4000;
const SCROLL_ANIMATION_DURATION_MS = 450;
const ACTIVE_LINE_VIEWPORT_RATIO = 0.35;
const OFFSET_STEP_SEC = 0.5;
const MAX_OFFSET_SEC = 60;
const INTRO_MIN_TIME_SEC = 8;
const INTERLUDE_MIN_TIME_UNTIL_NEXT_SEC = 14;
const COUNTDOWN_WINDOW_SEC = 3;

const EMPTY_BREAK_STATE = {
  targetIndex: null,
  mode: null, // "dots" | "countdown" | null
  countdownDigit: null,
};

function roundOffset(value) {
  const clamped = Math.max(-MAX_OFFSET_SEC, Math.min(MAX_OFFSET_SEC, value));
  const rounded = Math.round(clamped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function readSavedLyricsOffset(trackId) {
  if (!trackId) return 0;
  try {
    const raw = localStorage.getItem(`lyrics_offset_${trackId}`);
    if (raw === null || raw === "") return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? roundOffset(parsed) : 0;
  } catch {
    return 0;
  }
}

function writeSavedLyricsOffset(trackId, offsetSec) {
  if (!trackId) return;
  try {
    const key = `lyrics_offset_${trackId}`;
    const clean = roundOffset(offsetSec);
    if (clean === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(clean));
    }
  } catch {
    // Игнорируем ошибку переполнения или приватного режима localStorage
  }
}

function formatOffsetLabel(offsetSec) {
  const clean = roundOffset(offsetSec);
  const sign = clean > 0 ? "+" : "";
  return `${sign}${clean.toFixed(1)}с`;
}


function makeSmoothClock() {
  let lastRaw = -1;
  let anchor = 0;
  let lastOut = -1;
  return {
    reset() {
      lastRaw = -1;
      lastOut = -1;
    },
    sample(audio, now, dur) {
      const raw = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      if (raw !== lastRaw) {
        lastRaw = raw;
        anchor = now;
      }
      let out = raw;
      if (!audio.paused && audio.readyState >= 3) {
        const dt = Math.min(0.12, Math.max(0, (now - anchor) / 1000));
        out = raw + dt * (audio.playbackRate || 1);
      }
      if (dur > 0) out = Math.min(dur, out);
      if (lastOut >= 0 && out < lastOut && lastOut - out < 0.15) {
        return lastOut;
      }
      lastOut = out;
      return out;
    },
  };
}


function createSmoothAudioClock() {
  let lastRaw = -1;
  let anchorNow = 0;
  let lastOut = -1;
  return {
    reset() {
      lastRaw = -1;
      lastOut = -1;
    },
    read(audio, now, fallbackDur) {
      const dur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : fallbackDur;
      const raw = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      if (raw !== lastRaw) {
        lastRaw = raw;
        anchorNow = now;
      }
      let smooth = raw;
      if (!audio.paused && !audio.seeking && audio.readyState >= 2) {
        const dt = Math.min(0.25, Math.max(0, (now - anchorNow) / 1000));
        smooth = raw + dt * (audio.playbackRate || 1);
      }
      if (dur > 0) smooth = Math.min(dur, smooth);
      if (lastOut >= 0 && smooth < lastOut && lastOut - smooth < 0.2) {
        smooth = lastOut;
      } else {
        lastOut = smooth;
      }
      return { time: smooth, dur };
    },
  };
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

function isYouTubeSource(source) {
  const normalized = (source || "").trim().toLowerCase();
  return !normalized || normalized === "youtube";
}

function findActiveLineIndex(lines, effectiveTime) {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (effectiveTime + 0.05 >= lines[i].time) {
      idx = i;
    } else {
      break;
    }
  }
  return idx;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function estimateLineVocalDuration(text) {
  const cleaned = String(text || "").replace(/[♪♫🎵🎶•·.\-~_\s]+/g, "");
  if (!cleaned) return 0;
  return Math.min(4.0, Math.max(2.2, cleaned.length * 0.065));
}

function buildBreakSlots(lines) {
  const slots = new Map();
  if (!Array.isArray(lines) || lines.length === 0) return slots;

  if (lines[0].time > INTRO_MIN_TIME_SEC) {
    slots.set(0, {
      targetIndex: 0,
      startTime: 0,
      endTime: lines[0].time,
    });
  }

  for (let i = 0; i < lines.length - 1; i++) {
    const vocalDuration = estimateLineVocalDuration(lines[i].text);
    const startTime = lines[i].time + vocalDuration;
    const endTime = lines[i + 1].time;
    if (endTime - startTime > INTERLUDE_MIN_TIME_UNTIL_NEXT_SEC) {
      slots.set(i + 1, {
        targetIndex: i + 1,
        startTime,
        endTime,
      });
    }
  }

  return slots;
}

function evaluateBreakState(lines, breakSlots, activeIndex, effectiveTime) {
  if (!Array.isArray(lines) || lines.length === 0 || breakSlots.size === 0) {
    return {
      ...EMPTY_BREAK_STATE,
      timeUntilNext: 0,
      progress: 0,
    };
  }

  const candidateTargetIndex = activeIndex < 0 ? 0 : activeIndex + 1;
  const slot = breakSlots.get(candidateTargetIndex);
  if (!slot) {
    return {
      ...EMPTY_BREAK_STATE,
      timeUntilNext: 0,
      progress: 0,
    };
  }

  const timeUntilNext = slot.endTime - effectiveTime;
  const isInsideBreak =
    activeIndex < 0
      ? timeUntilNext > 0
      : effectiveTime >= slot.startTime && timeUntilNext > 0;

  if (!isInsideBreak) {
    return {
      ...EMPTY_BREAK_STATE,
      timeUntilNext: 0,
      progress: 0,
    };
  }

  if (timeUntilNext <= COUNTDOWN_WINDOW_SEC) {
    const countdownDigit = Math.min(
      3,
      Math.max(1, Math.ceil(timeUntilNext))
    );
    return {
      targetIndex: slot.targetIndex,
      mode: "countdown",
      countdownDigit,
      timeUntilNext,
      progress: 1,
    };
  }

  const dotsWindowDuration = Math.max(
    0.5,
    slot.endTime - COUNTDOWN_WINDOW_SEC - slot.startTime
  );
  const progress = Math.max(
    0,
    Math.min(1, (effectiveTime - slot.startTime) / dotsWindowDuration)
  );

  return {
    targetIndex: slot.targetIndex,
    mode: "dots",
    countdownDigit: null,
    timeUntilNext,
    progress,
  };
}
function getKaraokeLineStyle(
  index,
  activeIndex,
  activeBreakTargetIndex,
  isManualScrollPaused
) {
  let distance;

  if (activeBreakTargetIndex !== null) {
    distance =
      index < activeBreakTargetIndex
        ? index - activeBreakTargetIndex
        : index - activeBreakTargetIndex + 1;
  } else if (activeIndex < 0) {
    distance = index + 1;
  } else {
    distance = index - activeIndex;
  }

  if (distance < 0) {
    let opacity = 0;
    if (distance === -1) {
      opacity = 0.28;
    } else if (distance === -2) {
      opacity = 0.12;
    } else {
      opacity = isManualScrollPaused ? 0.22 : 0;
    }

    return {
      opacity,
      transform:
        distance <= -3 && !isManualScrollPaused
          ? "scale(1) translateY(-4px)"
          : "scale(1) translateY(0px)",
      color: "#F5F5F5",
      willChange: "transform, opacity",
      pointerEvents: opacity > 0 ? "auto" : "none",
    };
  }

  if (distance === 0) {
    return {
      opacity: 1,
      transform: "scale(1.03) translateY(0px)",
      color: "#FFCC00",
      willChange: "transform, opacity",
      pointerEvents: "auto",
    };
  }

  let opacity = 0.1;
  if (distance === 1) {
    opacity = 0.65;
  } else if (distance === 2) {
    opacity = 0.4;
  } else if (distance === 3) {
    opacity = 0.22;
  }

  return {
    opacity,
    transform: "scale(1) translateY(0px)",
    color: "#F5F5F5",
    willChange: "transform, opacity",
    pointerEvents: "auto",
  };
}

export default function LyricsView({
  audioRef,
  getActiveAudio,
  isPlaying = false,
  track,
  isOwnerTrack = true,
  currentTime,
  duration = 0,
  accessToken = null,
  shuffle = false,
  repeatMode = "all",
  onTogglePlay,
  onPrev,
  onNext,
  onSeekCommit,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onClose,
  onOpenLyricsEditor,
  onLyricsLoaded,
}) {
  const [loading, setLoading] = useState(false);
  const [rawLyrics, setRawLyrics] = useState(track?.lyrics || null);
  const [coverUrl, setCoverUrl] = useState(null);
  const [offsetSec, setOffsetSec] = useState(() =>
    readSavedLyricsOffset(track?.id)
  );
  const [activeIndex, setActiveIndex] = useState(-1);
  const [breakState, setBreakState] = useState(EMPTY_BREAK_STATE);
  const [isManualScrollPaused, setIsManualScrollPaused] = useState(false);
  const [isHoveringDeskBar, setIsHoveringDeskBar] = useState(false);
  const [isDraggingDeskBar, setIsDraggingDeskBar] = useState(false);

  const scrollContainerRef = useRef(null);
  const lineRefs = useRef([]);
  const breakRefs = useRef({});
  const dotRefs = useRef({});
  const countdownRefs = useRef({});
  const scrollAnimRafRef = useRef(null);
  const activeIndexRef = useRef(-1);
  const breakStateRef = useRef(EMPTY_BREAK_STATE);
  const offsetSecRef = useRef(offsetSec);
  const userScrollPauseUntilRef = useRef(0);
  const userScrollTimerRef = useRef(null);

  // Refs для плавной 60/120 FPS полосы прогресса в левой десктопной колонке
  const deskBarTrackRef = useRef(null);
  const deskFillRef = useRef(null);
  const deskThumbRef = useRef(null);
  const deskTimeTextRef = useRef(null);
  const isDraggingDeskBarRef = useRef(false);
  const lastDeskDragTimeRef = useRef(null);
  const deskCommitGuardUntilRef = useRef(0);
  const lastDeskPctRef = useRef('0.000');
  const resolveAudio = useCallback(() => (typeof getActiveAudio === 'function' ? getActiveAudio() : null) || audioRef?.current || null, [getActiveAudio, audioRef]);

  // Мгновенно подхватываем текст после сохранения в модалке PlayerBars
  useEffect(() => {
    if (track && typeof track.lyrics === "string") {
      setRawLyrics(track.lyrics || null);
    } else if (track && track.lyrics === null) {
      setRawLyrics(null);
    }
  }, [track?.lyrics]);

  useEffect(() => {
    let active = true;
    setCoverUrl(null);
    if (track?.drive_cover_id) {
      getCoverObjectUrl(track.drive_cover_id, accessToken).then((url) => {
        if (active && url) setCoverUrl(url);
      });
    }
    return () => {
      active = false;
    };
  }, [track?.drive_cover_id, accessToken]);

  const paintDeskProgress = useCallback((time, dur) => {
    const safeDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const safeTime = Number.isFinite(time) && time >= 0 ? time : 0;
    const pct = safeDur > 0 ? Math.max(0, Math.min(100, (safeTime / safeDur) * 100)).toFixed(4) : "0.0000";
    if (deskFillRef.current) {
      deskFillRef.current.style.transition = "none";
      deskFillRef.current.style.width = `${pct}%`;
    }
    if (deskThumbRef.current) {
      deskThumbRef.current.style.transition = "none";
      deskThumbRef.current.style.left = `calc(${pct}% - 6px)`;
    }
    if (deskTimeTextRef.current) {
      const txt = formatTime(safeTime);
      if (deskTimeTextRef.current.textContent !== txt) deskTimeTextRef.current.textContent = txt;
    }
  }, []);

  useEffect(() => {
    deskCommitGuardUntilRef.current = 0;
    isDraggingDeskBarRef.current = false;
    lastDeskDragTimeRef.current = null;
    setIsDraggingDeskBar(false);
    paintDeskProgress(0, duration || 0);
  }, [track?.id]);

  useEffect(() => {
    let raf = 0;
    let baseMediaTime = 0;
    let basePerfNow = performance.now();
    let lastSeenMediaTime = -1;
    let lastPainted = 0;

    const findAudio = () => {
      if (typeof document !== "undefined") {
        const els = document.querySelectorAll("audio");
        for (const a of els) if (!a.paused && a.src) return a;
        for (const a of els) if (a.getAttribute("src")) return a;
      }
      return audioRef?.current || null;
    };

    const loop = (now) => {
      if (!isDraggingDeskBarRef.current && now >= deskCommitGuardUntilRef.current) {
        const a = findAudio();
        const dur = (a && Number.isFinite(a.duration) && a.duration > 0) ? a.duration : duration;
        if (a && Number.isFinite(a.currentTime)) {
          const raw = a.currentTime;
          if (raw !== lastSeenMediaTime) {
            lastSeenMediaTime = raw;
            baseMediaTime = raw;
            basePerfNow = now;
          }
          if (!a.paused && !a.seeking && a.readyState >= 2) {
            const dt = Math.max(0, (now - basePerfNow) / 1000) * (a.playbackRate || 1);
            let est = baseMediaTime + Math.min(dt, 1.1);
            if (dur > 0) est = Math.min(dur, est);
            if (est >= lastPainted || lastPainted - est > 0.4) lastPainted = est;
            paintDeskProgress(lastPainted, dur);
          } else {
            lastPainted = raw;
            paintDeskProgress(raw, dur);
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [track?.id, duration, audioRef, paintDeskProgress]);

  const computeDeskTimeFromClientX = useCallback(
    (clientX) => {
      const el = deskBarTrackRef.current;
      const audio = resolveAudio();
      const dur =
        audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : duration;
      if (!el || !Number.isFinite(dur) || dur <= 0) return null;

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const ratio = Math.max(
        0,
        Math.min(1, (clientX - rect.left) / rect.width)
      );
      return { time: ratio * dur, dur };
    },
    [audioRef, duration]
  );

  const handleDeskBarPointerDown = (e) => {
    if (!track) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const calc = computeDeskTimeFromClientX(e.clientX);
    if (!calc) return;

    e.preventDefault();
    if (e.currentTarget.setPointerCapture) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Игнорируем, если указатель не поддерживает capture
      }
    }

    isDraggingDeskBarRef.current = true;
    lastDeskDragTimeRef.current = calc.time;
    setIsDraggingDeskBar(true);
    paintDeskProgress(calc.time, calc.dur);
  };

  const handleDeskBarPointerMove = (e) => {
    if (!isDraggingDeskBarRef.current && e.buttons !== 1) return;
    if (!isDraggingDeskBarRef.current) return;
    const calc = computeDeskTimeFromClientX(e.clientX);
    if (!calc) return;

    lastDeskDragTimeRef.current = calc.time;
    paintDeskProgress(calc.time, calc.dur);
  };

  const handleDeskBarPointerEnd = (e) => {
    if (!isDraggingDeskBarRef.current) return;
    if (e?.currentTarget?.releasePointerCapture && e?.pointerId !== undefined) {
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Игнорируем
      }
    }

    const committedTime = lastDeskDragTimeRef.current;
    isDraggingDeskBarRef.current = false;
    lastDeskDragTimeRef.current = null;
    deskCommitGuardUntilRef.current = performance.now() + 650;
    setIsDraggingDeskBar(false);

    if (onSeekCommit && Number.isFinite(committedTime)) {
      onSeekCommit(committedTime);
    }
  };

  useEffect(() => {
    offsetSecRef.current = offsetSec;
  }, [offsetSec]);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    breakStateRef.current = breakState;
  }, [breakState]);

  const cancelScrollAnimation = useCallback(() => {
    if (scrollAnimRafRef.current !== null) {
      cancelAnimationFrame(scrollAnimRafRef.current);
      scrollAnimRafRef.current = null;
    }
  }, []);

  const smoothScrollToTarget = useCallback(
    (container, targetScrollTop, durationMs = SCROLL_ANIMATION_DURATION_MS) => {
      if (!container) return;
      cancelScrollAnimation();

      const maxScrollTop = Math.max(
        0,
        container.scrollHeight - container.clientHeight
      );
      const clampedTarget = Math.max(0, Math.min(maxScrollTop, targetScrollTop));
      const startScrollTop = container.scrollTop;
      const distance = clampedTarget - startScrollTop;

      if (Math.abs(distance) < 0.5) {
        container.scrollTop = clampedTarget;
        return;
      }

      const startTime = performance.now();

      const step = (now) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / durationMs);
        const eased = easeOutCubic(progress);
        container.scrollTop = startScrollTop + distance * eased;

        if (progress < 1) {
          scrollAnimRafRef.current = requestAnimationFrame(step);
        } else {
          container.scrollTop = clampedTarget;
          scrollAnimRafRef.current = null;
        }
      };

      scrollAnimRafRef.current = requestAnimationFrame(step);
    },
    [cancelScrollAnimation]
  );

  // Загрузка текста и сохранённого сдвига тайминга при смене трека
  useEffect(() => {
    let active = true;
    if (!track) return;

    cancelScrollAnimation();
    setIsManualScrollPaused(false);
    userScrollPauseUntilRef.current = 0;
    lineRefs.current = [];
    breakRefs.current = {};
    dotRefs.current = {};
    countdownRefs.current = {};
    activeIndexRef.current = -1;
    setActiveIndex(-1);
    breakStateRef.current = EMPTY_BREAK_STATE;
    setBreakState(EMPTY_BREAK_STATE);

    const savedOffset = readSavedLyricsOffset(track.id);
    offsetSecRef.current = savedOffset;
    setOffsetSec(savedOffset);

    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }

    const existing =
      typeof track.lyrics === "string" && track.lyrics.trim().length > 0
        ? track.lyrics
        : null;

    if (existing && hasLrcTimestamps(existing)) {
      setRawLyrics(existing);
      setLoading(false);
      return;
    }

    setRawLyrics(existing);
    setLoading(!existing);

    fetchAndSaveLyrics(track, {
      canSaveToDatabase: Boolean(isOwnerTrack),
    }).then((found) => {
      if (!active) return;
      if (found) {
        setRawLyrics(found);
        if (found !== existing && onLyricsLoaded) {
          onLyricsLoaded(track.id, found);
        }
      }
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [track?.id, isOwnerTrack, cancelScrollAnimation, onLyricsLoaded]);

  useEffect(() => {
    return () => {
      cancelScrollAnimation();
      if (userScrollTimerRef.current) {
        clearTimeout(userScrollTimerRef.current);
      }
    };
  }, [cancelScrollAnimation]);

  const parsed = useMemo(() => parseLrc(rawLyrics), [rawLyrics]);

  const breakSlots = useMemo(
    () => (parsed.synced ? buildBreakSlots(parsed.lines) : new Map()),
    [parsed]
  );
  const paintBreakVisuals = useCallback((evalResult, effectiveTime) => {
    const { targetIndex, mode, countdownDigit, timeUntilNext, progress } =
      evalResult;
    if (targetIndex === null || !mode) return;

    if (mode === "dots") {
      const dots = dotRefs.current[targetIndex];
      if (!dots) return;

      for (let d = 0; d < 4; d++) {
        const el = dots[d];
        if (!el) continue;

        const fill = Math.max(0, Math.min(1, progress * 4 - d));
        const wave = 0.5 + 0.5 * Math.sin(effectiveTime * 4.2 - d * 0.95);
        const colorMix = Math.min(1, fill * 0.7 + wave * 0.45);

        const g = Math.round(255 - 51 * colorMix);
        const b = Math.round(255 - 255 * colorMix);
        const opacity = Math.min(
          1,
          0.25 + 0.75 * Math.min(1, fill * 0.55 + wave * 0.55)
        );
        const scale = 0.85 + wave * 0.28 + fill * 0.12;

        el.style.backgroundColor = `rgb(255, ${g}, ${b})`;
        el.style.opacity = opacity.toFixed(3);
        el.style.transform = `scale(${scale.toFixed(3)})`;
      }
      return;
    }

    if (mode === "countdown" && countdownDigit !== null) {
      const el = countdownRefs.current[targetIndex];
      if (!el) return;

      const beatElapsed = Math.max(
        0,
        Math.min(1, countdownDigit - timeUntilNext)
      );
      const scale = 1.24 - 0.3 * easeOutCubic(beatElapsed);
      let opacity = 1;
      if (beatElapsed < 0.12) {
        opacity = 0.45 + (beatElapsed / 0.12) * 0.55;
      } else if (beatElapsed > 0.78) {
        opacity = 1 - ((beatElapsed - 0.78) / 0.22) * 0.35;
      }

      el.style.opacity = opacity.toFixed(3);
      el.style.transform = `scale(${scale.toFixed(3)})`;
    }
  }, []);

  const syncTimeDerivedState = useCallback(
    (effectiveTime) => {
      if (!parsed.synced || parsed.lines.length === 0) {
        if (activeIndexRef.current !== -1) {
          activeIndexRef.current = -1;
          setActiveIndex(-1);
        }
        if (breakStateRef.current.targetIndex !== null) {
          breakStateRef.current = EMPTY_BREAK_STATE;
          setBreakState(EMPTY_BREAK_STATE);
        }
        return;
      }

      const nextIdx = findActiveLineIndex(parsed.lines, effectiveTime);
      if (nextIdx !== activeIndexRef.current) {
        activeIndexRef.current = nextIdx;
        setActiveIndex(nextIdx);
      }

      const evalResult = evaluateBreakState(
        parsed.lines,
        breakSlots,
        nextIdx,
        effectiveTime
      );
      const prevBreak = breakStateRef.current;

      if (
        evalResult.targetIndex !== prevBreak.targetIndex ||
        evalResult.mode !== prevBreak.mode ||
        evalResult.countdownDigit !== prevBreak.countdownDigit
      ) {
        const nextBreak = {
          targetIndex: evalResult.targetIndex,
          mode: evalResult.mode,
          countdownDigit: evalResult.countdownDigit,
        };
        breakStateRef.current = nextBreak;
        setBreakState(nextBreak);
      }

      paintBreakVisuals(evalResult, effectiveTime);
    },
    [parsed, breakSlots, paintBreakVisuals]
  );

  useEffect(() => {
    const audio = resolveAudio();
    const baseTime =
      audio && Number.isFinite(audio.currentTime)
        ? audio.currentTime
        : currentTime || 0;
    syncTimeDerivedState(baseTime + offsetSec);
  }, [currentTime, offsetSec, audioRef, syncTimeDerivedState]);

  useEffect(() => {
    if (breakState.targetIndex === null || !parsed.synced) return;
    const audio = resolveAudio();
    const baseTime =
      audio && Number.isFinite(audio.currentTime)
        ? audio.currentTime
        : currentTime || 0;
    const effectiveTime = baseTime + offsetSecRef.current;
    const evalResult = evaluateBreakState(
      parsed.lines,
      breakSlots,
      activeIndexRef.current,
      effectiveTime
    );
    paintBreakVisuals(evalResult, effectiveTime);
  }, [
    breakState,
    parsed,
    breakSlots,
    audioRef,
    currentTime,
    paintBreakVisuals,
  ]);

  useEffect(() => {
    if (!isPlaying || !parsed.synced || parsed.lines.length === 0) {
      return;
    }

    let rafId = 0;

    const tick = () => {
      const audio = resolveAudio();
      if (audio && Number.isFinite(audio.currentTime)) {
        syncTimeDerivedState(audio.currentTime + offsetSecRef.current);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, parsed, audioRef, syncTimeDerivedState]);

  const searchUrl = useMemo(() => {
    const googleBase = "https://" + "www.google.com";
    if (!track) return googleBase;
    const { title, artist } = cleanTrackMetadata(track.title, track.artist);
    const query = [artist, title || track.title, "текст песни lyrics"]
      .filter(Boolean)
      .join(" ");
    return googleBase + "/search?q=" + encodeURIComponent(query);
  }, [track?.artist, track?.title]);

  const handleAdjustOffset = useCallback(
    (deltaSec) => {
      if (!track) return;
      setOffsetSec((prev) => {
        const next = roundOffset(prev + deltaSec);
        offsetSecRef.current = next;
        writeSavedLyricsOffset(track.id, next);
        return next;
      });
    },
    [track]
  );

  const handleResetOffset = useCallback(() => {
    if (!track) return;
    offsetSecRef.current = 0;
    setOffsetSec(0);
    writeSavedLyricsOffset(track.id, 0);
  }, [track]);

  const handleManualScrollIntent = useCallback(() => {
    cancelScrollAnimation();
    userScrollPauseUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
    setIsManualScrollPaused(true);

    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
    }
    userScrollTimerRef.current = setTimeout(() => {
      userScrollTimerRef.current = null;
      userScrollPauseUntilRef.current = 0;
      setIsManualScrollPaused(false);
    }, MANUAL_SCROLL_PAUSE_MS);
  }, [cancelScrollAnimation]);

  const handleContainerPointerDown = useCallback(
    (e) => {
      if (e.target === scrollContainerRef.current) {
        handleManualScrollIntent();
      }
    },
    [handleManualScrollIntent]
  );
  const scrollToElement = useCallback(
    (targetEl) => {
      const container = scrollContainerRef.current;
      if (!container || !targetEl) return;

      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const targetOffsetTop =
        targetRect.top - containerRect.top + container.scrollTop;
      const targetCenterInScroll = targetOffsetTop + targetRect.height / 2;

      const targetScrollTop =
        targetCenterInScroll -
        container.clientHeight * ACTIVE_LINE_VIEWPORT_RATIO;

      smoothScrollToTarget(
        container,
        targetScrollTop,
        SCROLL_ANIMATION_DURATION_MS
      );
    },
    [smoothScrollToTarget]
  );

  const scrollToLineIndex = useCallback(
    (targetIdx) => {
      scrollToElement(lineRefs.current[targetIdx]);
    },
    [scrollToElement]
  );

  useEffect(() => {
    if (!parsed.synced) return;
    if (isManualScrollPaused || Date.now() < userScrollPauseUntilRef.current) {
      return;
    }

    if (breakState.targetIndex !== null) {
      scrollToElement(breakRefs.current[breakState.targetIndex]);
      return;
    }

    if (activeIndex >= 0) {
      scrollToLineIndex(activeIndex);
    }
  }, [
    activeIndex,
    breakState.targetIndex,
    parsed.synced,
    isManualScrollPaused,
    scrollToElement,
    scrollToLineIndex,
  ]);

  const handleLineClick = (line, idx) => {
    if (!parsed.synced || line.time < 0) return;

    userScrollPauseUntilRef.current = 0;
    setIsManualScrollPaused(false);
    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }

    const seekTime = Math.max(0, line.time - offsetSecRef.current);
    activeIndexRef.current = idx;
    setActiveIndex(idx);
    breakStateRef.current = EMPTY_BREAK_STATE;
    setBreakState(EMPTY_BREAK_STATE);
    if (onSeekCommit) onSeekCommit(seekTime);
    scrollToLineIndex(idx);
  };

  const handleOpenEditor = () => {
    if (!track || !isOwnerTrack || !onOpenLyricsEditor) return;
    cancelScrollAnimation();
    onOpenLyricsEditor({ ...track, lyrics: rawLyrics });
  };

  const showKaraokeMask = !loading && parsed.synced && parsed.lines.length > 0;
  const containerMaskStyle = showKaraokeMask
    ? {
        scrollBehavior: "auto",
        maskImage:
          "linear-gradient(to bottom, transparent 0%, black 18%, black 78%, transparent 100%)",
        WebkitMaskImage:
          "linear-gradient(to bottom, transparent 0%, black 18%, black 78%, transparent 100%)",
      }
    : { scrollBehavior: "auto" };

  const isDeskBarActive = isHoveringDeskBar || isDraggingDeskBar;

  return (
    <div className="fixed inset-0 z-50 bg-[#121212] flex flex-col overflow-hidden">
      {/* Атмосферный размытый фон от обложки на ПК (md+) */}
      <div
        aria-hidden="true"
        className="hidden md:block absolute inset-0 pointer-events-none overflow-hidden bg-gradient-to-br from-[#241013] via-[#170C0E] to-[#121212]"
      >
        {coverUrl && (
          <img
            src={coverUrl}
            alt=""
            className="w-full h-full object-cover scale-125 blur-[96px] opacity-30 saturate-150"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-br from-[#1A0F0F]/75 via-[#140D0E]/82 to-[#0E0E0E]/92" />
      </div>

      {/* Верхняя панель на мобильных (< md) */}
      <div className="relative z-20 flex md:hidden flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-[#2A2A2A] bg-[#121212] shrink-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-[#FFFFFF] truncate">
              {track?.title}
            </span>
            {parsed.synced && (
              <span className="px-1.5 py-0.5 text-[10px] font-medium tracking-wider uppercase bg-[#181818] border border-[#2A2A2A] text-[#FFCC00] shrink-0">
                LRC
              </span>
            )}
          </div>
          <div className="text-xs text-[#8A8A8A] truncate">{track?.artist}</div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {parsed.synced && (
            <div
              className="flex items-center bg-[#181818] border border-[#2A2A2A] shrink-0"
              title="Сдвиг тайминга текста"
            >
              <button
                type="button"
                onClick={() => handleAdjustOffset(-OFFSET_STEP_SEC)}
                aria-label="Сдвинуть текст на 0.5 секунды назад"
                className="px-2 py-1.5 text-xs font-medium text-[#F5F5F5] hover:bg-[#242424] hover:text-[#FFFFFF] transition-colors tabular-nums"
              >
                -0.5с
              </button>
              <button
                type="button"
                onClick={handleResetOffset}
                aria-label="Сбросить сдвиг тайминга в 0.0с"
                className={`px-2 py-1.5 text-xs font-medium border-x border-[#2A2A2A] hover:bg-[#242424] transition-colors tabular-nums min-w-[3.6rem] text-center ${
                  offsetSec !== 0 ? "text-[#FFCC00]" : "text-[#8A8A8A]"
                }`}
              >
                {formatOffsetLabel(offsetSec)}
              </button>
              <button
                type="button"
                onClick={() => handleAdjustOffset(OFFSET_STEP_SEC)}
                aria-label="Сдвинуть текст на 0.5 секунды вперёд"
                className="px-2 py-1.5 text-xs font-medium text-[#F5F5F5] hover:bg-[#242424] hover:text-[#FFFFFF] transition-colors tabular-nums"
              >
                +0.5с
              </button>
            </div>
          )}

          {isOwnerTrack && onOpenLyricsEditor && (
            <button
              type="button"
              onClick={handleOpenEditor}
              className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors shrink-0"
            >
              <Pencil size={14} strokeWidth={1.75} />
              <span className="hidden sm:inline">Редактор / LRCLIB</span>
              <span className="sm:hidden">Текст</span>
            </button>
          )}
        </div>
      </div>

      {/* Верхний правый угол на ПК (md+): редактор текста (для своих треков) и кнопка сворачивания */}
      <div className="hidden md:flex items-center gap-2.5 absolute top-5 right-6 z-30">
        {isOwnerTrack && onOpenLyricsEditor && (
          <button
            type="button"
            onClick={handleOpenEditor}
            aria-label="Редактор текста, поиск LRCLIB и разметка на Пробел"
            title="Редактор текста (поиск LRCLIB и разметка на Пробел)"
            className="h-10 px-3.5 rounded-full flex items-center gap-2 bg-[#FFFFFF]/10 hover:bg-[#FFFFFF]/20 border border-[#FFFFFF]/10 text-xs font-medium text-[#F5F5F5] transition-colors"
          >
            <Pencil size={14} strokeWidth={1.75} />
            <span>Текст</span>
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          aria-label="Свернуть полноэкранное караоке"
          title="Свернуть караоке"
          className="w-10 h-10 rounded-full flex items-center justify-center bg-[#FFFFFF]/10 hover:bg-[#FFFFFF]/20 border border-[#FFFFFF]/10 text-[#F5F5F5] hover:text-[#FFFFFF] transition-colors"
        >
          <ChevronDown size={22} strokeWidth={2} />
        </button>
      </div>
      {/* Основная сетка: одноколоночный экран на телефоне (< md), двухколоночный Яндекс-стиль на ПК (md+) */}
      <div className="relative z-10 flex-1 flex flex-col md:grid md:grid-cols-[minmax(320px,42%)_1fr] min-h-0 overflow-hidden">
        {/* Левая колонка (только ПК md+): крупная квадратная обложка + управление треком */}
        <aside className="hidden md:flex flex-col items-center justify-center px-8 lg:px-12 py-8 shrink-0 select-none">
          <div className="w-72 lg:w-80 flex flex-col items-center gap-5">
            {/* Квадратная обложка */}
            <div className="w-72 h-72 lg:w-80 lg:h-80 aspect-square rounded-2xl overflow-hidden relative group bg-[#181818] border border-[#FFFFFF]/10 flex items-center justify-center">
              {coverUrl ? (
                <img
                  src={coverUrl}
                  alt={track?.title || "Обложка"}
                  className={`w-full h-full object-cover object-center ${
                    isYouTubeSource(track?.source) ? "scale-[1.35]" : ""
                  }`}
                />
              ) : (
                <Music size={56} className="text-[#8A8A8A]" />
              )}

              <button
                type="button"
                onClick={() => onTogglePlay && onTogglePlay()}
                aria-label={isPlaying ? "Пауза" : "Воспроизвести"}
                className="absolute inset-0 flex items-center justify-center bg-[#000000]/40 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200 cursor-pointer"
              >
                <span className="w-16 h-16 rounded-full flex items-center justify-center bg-[#FFCC00] hover:bg-[#FFD633] text-[#000000] transition-transform duration-150 scale-95 group-hover:scale-100">
                  {isPlaying ? (
                    <Pause size={28} strokeWidth={2.25} fill="#000000" />
                  ) : (
                    <Play
                      size={28}
                      strokeWidth={2.25}
                      fill="#000000"
                      className="ml-1"
                    />
                  )}
                </span>
              </button>
            </div>

            {/* Название трека и исполнитель */}
            <div className="w-full space-y-1 text-left">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-xl font-bold text-[#FFFFFF] truncate">
                  {track?.title}
                </h2>
                {parsed.synced && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider uppercase bg-[#FFFFFF]/10 border border-[#FFFFFF]/10 text-[#FFCC00] shrink-0">
                    LRC
                  </span>
                )}
              </div>
              <div className="text-sm text-[#B3B3B3] truncate">
                {track?.artist}
              </div>
            </div>

            {/* Плавная полоска перемотки .toFixed(3)% с таймерами */}
            <div className="w-full space-y-1">
              <div
                ref={deskBarTrackRef}
                onPointerDown={handleDeskBarPointerDown}
                onPointerMove={handleDeskBarPointerMove}
                onPointerUp={handleDeskBarPointerEnd}
                onPointerCancel={handleDeskBarPointerEnd}
                onMouseEnter={() => setIsHoveringDeskBar(true)}
                onMouseLeave={() => setIsHoveringDeskBar(false)}
                role="slider"
                aria-label="Прогресс воспроизведения"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration || 0)}
                aria-valuenow={Math.round(currentTime || 0)}
                className="relative w-full h-5 flex items-center cursor-pointer touch-none"
              >
                <div
                  className={`relative w-full bg-[#FFFFFF]/20 rounded-full transition-[height] duration-100 ${
                    isDeskBarActive ? "h-1.5" : "h-1"
                  }`}
                >
                  <div
                    ref={deskFillRef}
                    className="absolute inset-y-0 left-0 bg-[#FFCC00] rounded-full"
                    style={{ width: `${lastDeskPctRef.current}%`, willChange: "width" }}
                  />
                  <div
                    ref={deskThumbRef}
                    className={`absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-[#FFCC00] pointer-events-none ${
                      isDraggingDeskBar
                        ? "scale-125"
                        : isHoveringDeskBar
                        ? "scale-110"
                        : "scale-95"
                    }`}
                    style={{
                      left: `calc(${lastDeskPctRef.current}% - 6px)`,
                      willChange: "left, transform",
                    }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] tabular-nums text-[#A0A0A0]">
                <span ref={deskTimeTextRef}>{formatTime(currentTime)}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>

            {/* Кнопки управления 🔀 ⏮ ⏭ 🔁 и сердечко ❤️ */}
            <div className="w-full flex items-center justify-between px-1">
              <button
                type="button"
                onClick={onToggleShuffle}
                aria-label="Перемешивание"
                className={`p-2 rounded-full transition-colors ${
                  shuffle
                    ? "text-[#FFCC00] bg-[#FFFFFF]/10"
                    : "text-[#A0A0A0] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/10"
                }`}
              >
                <Shuffle size={18} strokeWidth={1.8} />
              </button>

              <button
                type="button"
                onClick={onPrev}
                aria-label="Предыдущий трек"
                className="p-2 rounded-full text-[#F5F5F5] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/10 transition-colors"
              >
                <SkipBack size={22} strokeWidth={1.8} />
              </button>

              <button
                type="button"
                onClick={onNext}
                aria-label="Следующий трек"
                className="p-2 rounded-full text-[#F5F5F5] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/10 transition-colors"
              >
                <SkipForward size={22} strokeWidth={1.8} />
              </button>

              <button
                type="button"
                onClick={onCycleRepeat}
                aria-label={
                  repeatMode === "one"
                    ? "Повтор текущего трека включён"
                    : "Повтор списка (нажмите для повтора одного трека)"
                }
                title={
                  repeatMode === "one"
                    ? "Повтор одного трека (вкл)"
                    : "Повтор всего списка (нажмите для повтора одного трека)"
                }
                className={`p-2 rounded-full transition-colors ${
                  repeatMode === "one"
                    ? "text-[#FFCC00] bg-[#FFFFFF]/10"
                    : "text-[#A0A0A0] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/10"
                }`}
              >
                <Repeat size={18} strokeWidth={1.8} />
              </button>

              <button
                type="button"
                onClick={() => track && onToggleLike && onToggleLike(track)}
                aria-label="Любимое"
                className="p-2 rounded-full text-[#A0A0A0] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/10 transition-colors"
              >
                <Heart
                  size={19}
                  strokeWidth={1.8}
                  className={
                    track?.is_liked ? "fill-[#FFFFFF] text-[#FFFFFF]" : ""
                  }
                />
              </button>
            </div>
            {/* Регулятор сдвига тайминга -0.5с / 0.0с / +0.5с */}
            {parsed.synced && (
              <div
                className="flex items-center rounded-lg overflow-hidden bg-[#FFFFFF]/5 border border-[#FFFFFF]/10"
                title="Сдвиг тайминга текста (для клипов с длинным вступлением)"
              >
                <button
                  type="button"
                  onClick={() => handleAdjustOffset(-OFFSET_STEP_SEC)}
                  aria-label="Сдвинуть текст на 0.5 секунды назад"
                  className="px-3 py-1.5 text-xs font-medium text-[#F5F5F5] hover:bg-[#FFFFFF]/10 hover:text-[#FFFFFF] transition-colors tabular-nums"
                >
                  -0.5с
                </button>
                <button
                  type="button"
                  onClick={handleResetOffset}
                  aria-label="Сбросить сдвиг тайминга в 0.0с"
                  title="Нажмите, чтобы сбросить сдвиг в 0.0с"
                  className={`px-3 py-1.5 text-xs font-medium border-x border-[#FFFFFF]/10 hover:bg-[#FFFFFF]/10 transition-colors tabular-nums min-w-[4rem] text-center ${
                    offsetSec !== 0 ? "text-[#FFCC00]" : "text-[#B3B3B3]"
                  }`}
                >
                  {formatOffsetLabel(offsetSec)}
                </button>
                <button
                  type="button"
                  onClick={() => handleAdjustOffset(OFFSET_STEP_SEC)}
                  aria-label="Сдвинуть текст на 0.5 секунды вперёд"
                  className="px-3 py-1.5 text-xs font-medium text-[#F5F5F5] hover:bg-[#FFFFFF]/10 hover:text-[#FFFFFF] transition-colors tabular-nums"
                >
                  +0.5с
                </button>
              </div>
            )}
          </div>
        </aside>

        {/* Правая колонка (на телефоне — единственный экран): прокручиваемый караоке-текст */}
        <div
          ref={scrollContainerRef}
          onWheel={handleManualScrollIntent}
          onTouchMove={handleManualScrollIntent}
          onPointerDown={handleContainerPointerDown}
          style={containerMaskStyle}
          className="flex-1 h-full overflow-y-auto overflow-x-hidden w-full"
        >
          {loading && (
            <div className="h-full flex items-center justify-center px-4 sm:px-8 text-lg text-[#8A8A8A]">
              Поиск текста песни...
            </div>
          )}

          {!loading && parsed.lines.length === 0 && (
            <div className="max-w-xl mx-auto px-4 sm:px-8 text-center space-y-4 pt-16 md:pt-32">
              <div className="text-lg text-[#8A8A8A]">
                Текст для этого трека не найден на lrclib.net.
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {isOwnerTrack && onOpenLyricsEditor && (
                  <button
                    type="button"
                    onClick={handleOpenEditor}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] font-semibold transition-colors"
                  >
                    <Pencil size={14} strokeWidth={2} />
                    <span>Открыть редактор / LRCLIB / На Пробел</span>
                  </button>
                )}

                <a
                  href={searchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors"
                >
                  <Search size={14} strokeWidth={1.75} />
                  <span>Найти текст в Google</span>
                </a>
              </div>
            </div>
          )}

          {/* Синхронизированный караоке-режим (.lrc) */}
          {!loading && parsed.synced && parsed.lines.length > 0 && (
            <div className="w-full max-w-3xl mx-auto px-6 sm:px-10 md:px-12 pt-[35vh] pb-[65vh] space-y-5 text-center overflow-x-hidden">
              {parsed.lines.map((line, idx) => {
                const breakSlot = breakSlots.get(idx);
                const isBreakActiveHere = breakState.targetIndex === idx;
                const lineStyle = getKaraokeLineStyle(
                  idx,
                  activeIndex,
                  breakState.targetIndex,
                  isManualScrollPaused
                );
                return (
                  <React.Fragment key={`${idx}-${line.time}`}>
                    {breakSlot && (
                      <div
                        ref={(el) => {
                          breakRefs.current[idx] = el;
                        }}
                        aria-hidden={!isBreakActiveHere}
                        className={`h-14 flex items-center justify-center select-none pointer-events-none transition-[opacity,transform] duration-500 ease-out ${
                          isBreakActiveHere
                            ? "opacity-100 scale-100"
                            : "opacity-0 scale-95"
                        }`}
                      >
                        {isBreakActiveHere && breakState.mode === "dots" && (
                          <div
                            className="flex items-center justify-center gap-3.5"
                            aria-label="Инструментальное вступление"
                          >
                            {[0, 1, 2, 3].map((dotIdx) => (
                              <span
                                key={dotIdx}
                                ref={(el) => {
                                  if (!dotRefs.current[idx]) {
                                    dotRefs.current[idx] = [];
                                  }
                                  dotRefs.current[idx][dotIdx] = el;
                                }}
                                style={{
                                  willChange:
                                    "transform, opacity, background-color",
                                }}
                                className="w-3 h-3 rounded-full bg-[#FFFFFF]/40"
                              />
                            ))}
                          </div>
                        )}

                        {isBreakActiveHere &&
                          breakState.mode === "countdown" &&
                          breakState.countdownDigit !== null && (
                            <span
                              ref={(el) => {
                                countdownRefs.current[idx] = el;
                              }}
                              style={{ willChange: "transform, opacity" }}
                              className="text-4xl md:text-5xl font-extrabold tabular-nums leading-none text-[#FFCC00]"
                            >
                              {breakState.countdownDigit}
                            </span>
                          )}
                      </div>
                    )}

                    <p
                      ref={(el) => {
                        lineRefs.current[idx] = el;
                      }}
                      onClick={() => handleLineClick(line, idx)}
                      style={lineStyle}
                      className="w-full break-words origin-center cursor-pointer select-none text-xl md:text-2xl leading-snug font-bold transition-[transform,opacity,color] duration-500 ease-out"
                    >
                      {line.text}
                    </p>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {/* Обычный текст без таймкодов */}
          {!loading && !parsed.synced && parsed.lines.length > 0 && (
            <div className="w-full max-w-3xl mx-auto px-6 sm:px-10 md:px-12 py-12 md:py-20 pb-32 space-y-4 text-center overflow-x-hidden">
              {parsed.lines.map((line, idx) => (
                <p
                  key={idx}
                  className="w-full break-words text-xl md:text-2xl leading-snug font-medium text-[#E5E5E5]"
                >
                  {line.text}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Кнопка сворачивания текста в правом нижнем углу на мобильных экранах (< md) */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Свернуть текст"
        title="Вернуться к списку треков"
        className="md:hidden fixed bottom-6 right-6 z-30 w-12 h-12 flex items-center justify-center bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#2A2A2A] hover:text-[#FFFFFF] transition-colors"
      >
        <Minimize2 size={20} strokeWidth={1.75} />
      </button>
    </div>
  );
}
