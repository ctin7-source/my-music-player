import React, { useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";

export default function VolumeBar({ volume, onChange }) {
  const trackRef = useRef(null);
  const [prevVolume, setPrevVolume] = useState(0.8);

  const updateVolumeFromPointer = (clientY) => {
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = 1 - (clientY - rect.top) / rect.height;
    const clamped = Math.max(0, Math.min(1, ratio));
    onChange(clamped);
  };

  const handlePointerDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateVolumeFromPointer(e.clientY);
  };

  const handlePointerMove = (e) => {
    if (e.buttons !== 1) return;
    updateVolumeFromPointer(e.clientY);
  };

  const toggleMute = () => {
    if (volume > 0) {
      setPrevVolume(volume);
      onChange(0);
    } else {
      onChange(prevVolume || 0.8);
    }
  };

  return (
    <aside className="hidden md:flex flex-col items-center w-14 bg-[#181818] border-l border-[#2A2A2A] py-4 shrink-0 select-none">
      <div className="text-[11px] tabular-nums text-[#8A8A8A] mb-3">
        {Math.round(volume * 100)}
      </div>

      {/* Вертикальный ползунок во всю высоту рабочей области */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        className="relative flex-1 w-8 flex justify-center cursor-pointer touch-none"
        role="slider"
        aria-label="Громкость"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(volume * 100)}
      >
        <div className="relative w-1.5 h-full bg-[#2A2A2A]">
          <div
            className="absolute bottom-0 left-0 right-0 bg-[#FFFFFF]"
            style={{ height: `${volume * 100}%` }}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={toggleMute}
        aria-label="Отключить звук"
        className="mt-3 p-1.5 text-[#8A8A8A] hover:text-[#FFFFFF] transition-colors"
      >
        {volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
    </aside>
  );
}
