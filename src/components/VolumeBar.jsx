import React, { useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";

export default function VolumeBar({ volume = 0.8, onChange, onToggleMute }) {
  const trackRef = useRef(null);
  const [prevVolume, setPrevVolume] = useState(0.7);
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
    if (clamped > 0) setPrevVolume(clamped);
    onChange(clamped);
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
      return;
    }
    if (safeVolume > 0) {
      setPrevVolume(safeVolume);
      onChange(0);
    } else {
      onChange(prevVolume > 0 ? prevVolume : 0.7);
    }
  };

  const pct = Math.round(safeVolume * 100);

  return (
    <aside className="hidden md:flex flex-col items-center w-14 bg-[#181818] border-l border-[#2A2A2A] py-4 shrink-0 select-none">
      <div className="text-[11px] tabular-nums text-[#8A8A8A] mb-3">{pct}</div>

      {/* Вертикальный ползунок громкости во всю высоту с жёлтым заполнением #FFCC00 */}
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
      >
        <div className="relative w-1.5 h-full bg-[#2A2A2A] rounded-full">
          <div
            className="absolute bottom-0 left-0 right-0 bg-[#FFCC00] rounded-full"
            style={{ height: `${pct}%` }}
          />
          <div
            className={`absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-3 h-3 rounded-full bg-[#FFCC00] pointer-events-none transition-transform duration-100 ${
              isDragging ? "scale-125" : "scale-95 group-hover:scale-110"
            }`}
            style={{ bottom: `${pct}%` }}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={handleMuteClick}
        aria-label={safeVolume === 0 ? "Включить звук" : "Отключить звук"}
        title={safeVolume === 0 ? "Вернуть громкость" : "Отключить звук"}
        className={`mt-3 p-1.5 border transition-colors ${
          safeVolume === 0
            ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
            : "border-transparent text-[#FFCC00] hover:text-[#FFD633]"
        }`}
      >
        {safeVolume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
    </aside>
  );
}