import React, { useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";

/**
 * Вертикальная панель громкости для ПК во всю высоту экрана.
 * Умный режим Mute:
 * - При нажатии на кнопку Mute значение volume НЕ сбрасывается в 0 — ползунок и шкала остаются на месте,
 *   но визуально тускнеют (серый #666666 / opacity-40 вместо #FFCC00);
 * - Пока isMuted === true, ползунок можно свободно двигать в тишине, меняя целевой уровень громкости;
 * - При снятии Mute звук сразу включается на установленную ползунком громкость.
 */
export default function VolumeBar({
  volume = 0.8,
  isMuted = false,
  onChange,
  onToggleMute,
}) {
  const trackRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);

  const safeVolume = Number.isFinite(volume)
    ? Math.max(0, Math.min(1, volume))
    : 0.8;

  const updateVolumeFromPointer = (clientY) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = 1 - (clientY - rect.top) / rect.height;
    const clamped = Math.max(0, Math.min(1, ratio));
    if (onChange) {
      onChange(clamped);
    }
  };

  const handlePointerDown = (e) => {
    e.preventDefault();
    if (e.currentTarget.setPointerCapture) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Игнорируем, если устройство не поддерживает pointer capture
      }
    }
    setIsDragging(true);
    updateVolumeFromPointer(e.clientY);
  };

  const handlePointerMove = (e) => {
    if (!isDragging && e.buttons !== 1) return;
    updateVolumeFromPointer(e.clientY);
  };

  const handlePointerEnd = () => {
    setIsDragging(false);
  };

  const handleMuteClick = () => {
    if (onToggleMute) {
      onToggleMute();
    }
  };

  const pct = Math.round(safeVolume * 100);
  const precisePct = (safeVolume * 100).toFixed(3);
  const visuallyMuted = Boolean(isMuted);

  return (
    <aside className="hidden md:flex flex-col items-center w-14 h-full bg-[#181818] border-l border-[#2A2A2A] py-4 shrink-0 select-none">
      {/* Текущий выбранный уровень громкости (тускнеет в режиме Mute, но не сбрасывается в 0) */}
      <div
        className={`text-[11px] tabular-nums mb-3 transition-colors ${
          visuallyMuted ? "text-[#666666] opacity-50" : "text-[#8A8A8A]"
        }`}
      >
        {pct}
      </div>

      {/* Вертикальный ползунок громкости: двигается и в режиме Mute, меняя целевой уровень в тишине */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className="group relative flex-1 w-8 flex justify-center cursor-pointer touch-none"
        role="slider"
        aria-label="Громкость"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        title={
          visuallyMuted
            ? `Звук выключен (целевой уровень: ${pct}%)`
            : `Громкость: ${pct}%`
        }
      >
        <div className="relative w-1.5 h-full bg-[#2A2A2A] rounded-full">
          <div
            className={`absolute bottom-0 left-0 right-0 rounded-full ${
              visuallyMuted ? "bg-[#666666] opacity-40" : "bg-[#FFCC00]"
            }`}
            style={{ height: `${precisePct}%` }}
          />
          <div
            className={`absolute left-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full pointer-events-none ${
              visuallyMuted
                ? "bg-[#666666] opacity-60"
                : "bg-[#FFCC00]"
            } ${
              isDragging ? "scale-125" : "scale-95 group-hover:scale-110"
            }`}
            style={{ bottom: `calc(${precisePct}% - 7px)` }}
          />
        </div>
      </div>

      {/* Кнопка переключения Mute / Unmute */}
      <button
        type="button"
        onClick={handleMuteClick}
        aria-label={visuallyMuted ? "Включить звук" : "Отключить звук"}
        title={
          visuallyMuted
            ? `Включить звук (${pct}%)`
            : "Отключить звук (уровень ползунка сохранится)"
        }
        className={`mt-3 p-1.5 border transition-colors ${
          visuallyMuted || safeVolume === 0
            ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
            : "border-transparent text-[#FFCC00] hover:text-[#FFD633]"
        }`}
      >
        {visuallyMuted || safeVolume === 0 ? (
          <VolumeX size={16} />
        ) : (
          <Volume2 size={16} />
        )}
      </button>
    </aside>
  );
}