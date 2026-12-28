import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Minimize2, Pencil, Check, X, Search } from "lucide-react";
import {
  cleanTrackMetadata,
  fetchAndSaveLyrics,
  hasLrcTimestamps,
  parseLrc,
  saveTrackLyrics,
} from "../lib/lyrics";

const MANUAL_SCROLL_PAUSE_MS = 4000;
const SCROLL_ANIMATION_DURATION_MS = 450;
const ACTIVE_LINE_VIEWPORT_RATIO = 0.35;
const OFFSET_STEP_SEC = 0.5;
const MAX_OFFSET_SEC = 60;
const INTRO_MIN_TIME_SEC = 2;
const INTERLUDE_MIN_TIME_UNTIL_NEXT_SEC = 4;
const COUNTDOWN_WINDOW_SEC = 3;

const EMPTY_BREAK_STATE = {
  targetIndex: null,
  mode: null, // "dots" | "countdown" | null
  countdownDigit: null,
};

/**
 * Округляет сдвиг тайминга до десятых долей секунды, исключая погрешности float.
 */
function roundOffset(value) {
  const clamped = Math.max(-MAX_OFFSET_SEC, Math.min(MAX_OFFSET_SEC, value));
  const rounded = Math.round(clamped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Читает сохранённый сдвиг тайминга трека из localStorage (ключ lyrics_offset_${trackId}).
 */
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

/**
 * Сохраняет сдвиг тайминга трека в localStorage (ключ lyrics_offset_${trackId}).
 */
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

/**
 * Форматирует значение сдвига для отображения в регуляторе (например, "-0.5с", "0.0с", "+1.0с").
 */
function formatOffsetLabel(offsetSec) {
  const clean = roundOffset(offsetSec);
  const sign = clean > 0 ? "+" : "";
  return `${sign}${clean.toFixed(1)}с`;
}

/**
 * Вычисляет индекс активной строки LRC для заданного эффективного времени (currentTime + offsetSec).
 */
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

/**
 * Кубическая функция замедления easeOutCubic для плавного скольжения камеры караоке.
 */
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Оценивает время пропевания строки до начала инструментального проигрыша,
 * чтобы индикатор проигрыша не перекрывал активный вокал.
 */
function estimateLineVocalDuration(text) {
  const cleaned = String(text || "").replace(/[♪♫🎵🎶•·.\-~_\s]+/g, "");
  if (!cleaned) return 0;
  return Math.min(4.0, Math.max(2.2, cleaned.length * 0.065));
}

/**
 * Предварительно находит слоты вступления и длинных инструментальных проигрышей,
 * чтобы индикаторы отображались без скачков высоты списка.
 * Ключ Map — индекс следующей строки (targetIndex), над которой рендерится индикатор.
 */
function buildBreakSlots(lines) {
  const slots = new Map();
  if (!Array.isArray(lines) || lines.length === 0) return slots;

  // Инструментальное вступление до первой строки (firstLineTime > 2 сек)
  if (lines[0].time > INTRO_MIN_TIME_SEC) {
    slots.set(0, {
      targetIndex: 0,
      startTime: 0,
      endTime: lines[0].time,
    });
  }

  // Длинные инструментальные проигрыши между строками (остаток паузы > 4 сек)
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

/**
 * Вычисляет текущее состояние индикатора вступления / проигрыша для effectiveTime:
 * - пока до следующей строки > 3 сек -> режим "dots" (4 переливающиеся точки);
 * - за последние 3 сек (0 < timeUntilNext <= 3) -> режим "countdown" (3 → 2 → 1).
 */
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

/**
 * Рассчитывает ступенчатую прозрачность, цвет и лёгкий transform: scale(1.03) для строк караоке
 * без изменения размера шрифта и высоты строк списка:
 * - уже спетые строки: distance === -1 -> 0.28, -2 -> 0.12, <= -3 -> 0;
 * - активная строка: distance === 0 -> 1, #FFCC00, scale(1.03);
 * - будущие строки: 1 -> 0.65, 2 -> 0.4, 3 -> 0.22, >= 4 -> 0.1.
 */
function getKaraokeLineStyle(
  index,
  activeIndex,
  activeBreakTargetIndex,
  isManualScrollPaused
) {
  let distance;

  // Если сейчас активен индикатор вступления/проигрыша, он занимает центральную позицию (distance === 0)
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

  // Прошлые (уже спетые) строки сверху: мягкое ступенчатое затухание вверх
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

  // Текущая активная строка: яркий жёлтый акцент #FFCC00 и лёгкий scale(1.03), не сдвигающий соседей
  if (distance === 0) {
    return {
      opacity: 1,
      transform: "scale(1.03) translateY(0px)",
      color: "#FFCC00",
      willChange: "transform, opacity",
      pointerEvents: "auto",
    };
  }

  // Ступенчатая прозрачность для будущих строк ниже активной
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
  isPlaying = false,
  track,
  currentTime,
  onSeek,
  onClose,
  onLyricsLoaded,
}) {
  const [loading, setLoading] = useState(false);
  const [rawLyrics, setRawLyrics] = useState(track?.lyrics || null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [offsetSec, setOffsetSec] = useState(() =>
    readSavedLyricsOffset(track?.id)
  );
  const [activeIndex, setActiveIndex] = useState(-1);
  const [breakState, setBreakState] = useState(EMPTY_BREAK_STATE);
  const [isManualScrollPaused, setIsManualScrollPaused] = useState(false);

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

  useEffect(() => {
    offsetSecRef.current = offsetSec;
  }, [offsetSec]);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    breakStateRef.current = breakState;
  }, [breakState]);

  // Отменяет любую активную JS-анимацию прокрутки перед запуском новой
  const cancelScrollAnimation = useCallback(() => {
    if (scrollAnimRafRef.current !== null) {
      cancelAnimationFrame(scrollAnimRafRef.current);
      scrollAnimRafRef.current = null;
    }
  }, []);

  /**
   * Плавная JS-анимация прокрутки контейнера (easeOutCubic за 450 мс).
   * Обязательно отменяет предыдущий requestAnimationFrame, исключая «перелёт» и рывки.
   */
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
    setIsEditing(false);
    setSaveError("");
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

    // 1. Если в Supabase уже есть синхронизированный LRC — показываем мгновенно
    if (existing && hasLrcTimestamps(existing)) {
      setRawLyrics(existing);
      setLoading(false);
      return;
    }

    // Если есть обычный текст без таймкодов — показываем сразу, а в фоне ищем LRC
    setRawLyrics(existing);
    setLoading(!existing);

    fetchAndSaveLyrics(track).then((found) => {
      if (!active) return;
      if (found) {
        setRawLyrics(found);
        if (found !== existing) {
          onLyricsLoaded(track.id, found);
        }
      }
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [track?.id, cancelScrollAnimation]);

  // Очистка таймеров и анимаций при размонтировании компонента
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

  /**
   * Прямое 60 FPS обновление DOM-стилей 4 переливающихся точек или цифры обратного отсчёта
   * без лишних перерисовок React.
   */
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

        // Комбинация прогресса ожидания и бегущей волны слева направо
        const fill = Math.max(0, Math.min(1, progress * 4 - d));
        const wave = 0.5 + 0.5 * Math.sin(effectiveTime * 4.2 - d * 0.95);
        const colorMix = Math.min(1, fill * 0.7 + wave * 0.45);

        const g = Math.round(255 - 51 * colorMix); // 255 (#FFFFFF) -> 204 (#FFCC00)
        const b = Math.round(255 - 255 * colorMix); // 255 -> 0
        const opacity = Math.min(1, 0.25 + 0.75 * Math.min(1, fill * 0.55 + wave * 0.55));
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

      // Доля секунды внутри текущего числа (0 -> 1): плавный импульс перед следующей цифрой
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

  /**
   * Вычисляет активную строку и состояние вступления/проигрыша по effectiveTime.
   * Вызывает setState только при фактической смене строки, режима или цифры отсчёта.
   */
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

  // Синхронизируем активную строку и индикатор при паузе, внешней перемотке или изменении offsetSec
  useEffect(() => {
    const audio = audioRef?.current;
    const baseTime =
      audio && Number.isFinite(audio.currentTime)
        ? audio.currentTime
        : currentTime || 0;
    syncTimeDerivedState(baseTime + offsetSec);
  }, [currentTime, offsetSec, audioRef, syncTimeDerivedState]);

  // Мгновенно применяем визуал к только что смонтированным точкам или цифре обратного отсчёта
  useEffect(() => {
    if (breakState.targetIndex === null || !parsed.synced) return;
    const audio = audioRef?.current;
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
  }, [breakState, parsed, breakSlots, audioRef, currentTime, paintBreakVisuals]);

  /**
   * Высокочастотный 60 FPS трекинг audio.currentTime через requestAnimationFrame во время игры.
   * Вычисляет effectiveTime = audio.currentTime + offsetSec, обновляет точки/отсчёт без лагов
   * и вызывает setState только в момент реальной смены строки или этапа отсчёта.
   */
  useEffect(() => {
    if (!isPlaying || isEditing || !parsed.synced || parsed.lines.length === 0) {
      return;
    }

    let rafId = 0;

    const tick = () => {
      const audio = audioRef?.current;
      if (audio && Number.isFinite(audio.currentTime)) {
        syncTimeDerivedState(audio.currentTime + offsetSecRef.current);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, isEditing, parsed, audioRef, syncTimeDerivedState]);

  // Поисковый запрос по очищенным названию и исполнителю
  const searchUrl = useMemo(() => {
    if (!track) return "https://www.google.com";
    const { title, artist } = cleanTrackMetadata(track.title, track.artist);
    const query = [artist, title || track.title, "текст песни lyrics"]
      .filter(Boolean)
      .join(" ");
    return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  }, [track?.artist, track?.title]);

  // Изменение и сохранение сдвига тайминга (-0.5с / сброс в 0.0с / +0.5с)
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

  // Фиксация ручной прокрутки пользователем -> пауза автопрокрутки на 4 секунды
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

  // Перетаскивание скроллбара мышью (не срабатывает при обычном клике на строку)
  const handleContainerPointerDown = useCallback(
    (e) => {
      if (e.target === scrollContainerRef.current) {
        handleManualScrollIntent();
      }
    },
    [handleManualScrollIntent]
  );

  /**
   * Вычисляет целевой scrollTop строго через разницу getBoundingClientRect()
   * целевого элемента (строки или индикатора проигрыша) и контейнера,
   * удерживая фокус на уровне 35% от верхнего края.
   */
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

  // Автопрокрутка при смене активной строки или переходе в индикатор вступления/проигрыша
  useEffect(() => {
    if (isEditing || !parsed.synced) return;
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
    isEditing,
    parsed.synced,
    isManualScrollPaused,
    scrollToElement,
    scrollToLineIndex,
  ]);

  // Перемотка трека по клику на строку с учётом текущего сдвига offsetSec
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
    onSeek(seekTime);
    scrollToLineIndex(idx);
  };

  const handleOpenEditor = () => {
    cancelScrollAnimation();
    setDraftText(rawLyrics || "");
    setSaveError("");
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setSaveError("");
  };

  const handleSave = async () => {
    if (!track) return;
    setIsSaving(true);
    setSaveError("");

    try {
      const saved = await saveTrackLyrics(track.id, draftText);
      setRawLyrics(saved);
      onLyricsLoaded(track.id, saved);
      setIsEditing(false);
    } catch (err) {
      setSaveError("Не удалось сохранить в Supabase: " + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  // Мягкая вертикальная градиентная маска для караоке-контейнера
  const showKaraokeMask =
    !isEditing && !loading && parsed.synced && parsed.lines.length > 0;
  const containerMaskStyle = showKaraokeMask
    ? {
        scrollBehavior: "auto",
        maskImage:
          "linear-gradient(to bottom, transparent 0%, black 18%, black 78%, transparent 100%)",
        WebkitMaskImage:
          "linear-gradient(to bottom, transparent 0%, black 18%, black 78%, transparent 100%)",
      }
    : { scrollBehavior: "auto" };

  return (
    <div className="fixed inset-0 z-50 bg-[#121212] flex flex-col overflow-hidden">
      {/* Верхняя панель без обложки: трек + регулятор сдвига тайминга + кнопка редактирования */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 md:px-6 py-3 border-b border-[#2A2A2A] bg-[#121212] shrink-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-[#FFFFFF] truncate">
              {track?.title}
            </span>
            {parsed.synced && !isEditing && (
              <span className="px-1.5 py-0.5 text-[10px] font-medium tracking-wider uppercase bg-[#181818] border border-[#2A2A2A] text-[#FFCC00] shrink-0">
                LRC
              </span>
            )}
          </div>
          <div className="text-xs text-[#8A8A8A] truncate">{track?.artist}</div>
        </div>

        {!isEditing ? (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Компактный регулятор сдвига тайминга (-0.5с / сброс 0.0с / +0.5с) */}
            {parsed.synced && (
              <div
                className="flex items-center bg-[#181818] border border-[#2A2A2A] shrink-0"
                title="Сдвиг тайминга текста (для клипов с длинным вступлением)"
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
                  title="Нажмите, чтобы сбросить сдвиг в 0.0с"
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

            <button
              type="button"
              onClick={handleOpenEditor}
              className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors shrink-0"
            >
              <Pencil size={14} strokeWidth={1.75} />
              <span className="hidden sm:inline">
                Редактировать / Добавить текст
              </span>
              <span className="sm:hidden">Текст</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] disabled:opacity-40 transition-colors"
            >
              <X size={14} strokeWidth={1.75} />
              <span>Отмена</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] disabled:opacity-40 transition-colors"
            >
              <Check size={14} strokeWidth={2} />
              <span>{isSaving ? "Сохранение..." : "Сохранить"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Режим редактирования текста */}
      {isEditing ? (
        <div className="flex-1 flex flex-col px-4 sm:px-8 md:px-16 py-6 max-w-4xl w-full mx-auto min-h-0">
          {saveError && (
            <div className="mb-3 px-3 py-2 bg-[#181818] border border-[#2A2A2A] text-xs text-[#FFFFFF]">
              {saveError}
            </div>
          )}

          <div className="text-xs text-[#8A8A8A] mb-2">
            Можно вставить обычный текст или LRC с таймкодами вида [00:15.00]
            Строка.
          </div>

          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="Вставь или введи текст песни..."
            autoFocus
            className="flex-1 w-full p-4 bg-[#181818] border border-[#2A2A2A] text-sm md:text-base text-[#F5F5F5] placeholder-[#666666] leading-relaxed resize-none focus:outline-none focus:border-[#8A8A8A] font-mono"
          />

          <div className="flex items-center justify-end gap-2 mt-4 pb-14">
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={isSaving}
              className="px-4 py-2 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] disabled:opacity-40 transition-colors"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="px-5 py-2 text-xs font-medium bg-[#FFCC00] text-[#000000] hover:bg-[#FFD633] disabled:opacity-40 transition-colors"
            >
              {isSaving ? "Сохранение..." : "Сохранить"}
            </button>
          </div>
        </div>
      ) : (
        /* Режим караоке / просмотра текста (без scroll-smooth для точной JS-анимации без «перелёта») */
        <div
          ref={scrollContainerRef}
          onWheel={handleManualScrollIntent}
          onTouchMove={handleManualScrollIntent}
          onPointerDown={handleContainerPointerDown}
          style={containerMaskStyle}
          className="flex-1 overflow-y-auto overflow-x-hidden w-full"
        >
          {loading && (
            <div className="h-full flex items-center justify-center px-4 sm:px-8 text-lg text-[#8A8A8A]">
              Поиск текста песни...
            </div>
          )}

          {!loading && parsed.lines.length === 0 && (
            <div className="max-w-xl mx-auto px-4 sm:px-8 text-center space-y-4 pt-16">
              <div className="text-lg text-[#8A8A8A]">
                Текст для этого трека не найден на lrclib.net.
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleOpenEditor}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#FFFFFF] hover:bg-[#202020] transition-colors"
                >
                  <Pencil size={14} strokeWidth={1.75} />
                  <span>Добавить текст вручную</span>
                </button>

                <a
                  href={searchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors"
                >
                  <Search size={14} strokeWidth={1.75} />
                  <span>Найти текст в поиске</span>
                </a>
              </div>
            </div>
          )}

          {/* Синхронизированный караоке-режим (.lrc): фиксированный размер шрифта и межстрочный интервал */}
          {!loading && parsed.synced && parsed.lines.length > 0 && (
            <div className="w-full max-w-3xl mx-auto px-6 sm:px-10 pt-[35vh] pb-[65vh] space-y-5 text-center overflow-x-hidden">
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
                    {/* Слот индикатора вступления / длинного проигрыша прямо над следующей строкой */}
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

          {/* Обычный текст без таймкодов — аккуратно по центру */}
          {!loading && !parsed.synced && parsed.lines.length > 0 && (
            <div className="w-full max-w-3xl mx-auto px-6 sm:px-10 py-12 pb-32 space-y-4 text-center overflow-x-hidden">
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
      )}

      {/* Кнопка сворачивания текста строго в правом нижнем углу */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Свернуть текст"
        title="Вернуться к списку треков"
        className="fixed bottom-6 right-6 w-12 h-12 flex items-center justify-center bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#2A2A2A] hover:text-[#FFFFFF] transition-colors"
      >
        <Minimize2 size={20} strokeWidth={1.75} />
      </button>
    </div>
  );
}