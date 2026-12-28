import React, { useEffect, useState } from "react";
import {
  Menu,
  ArrowLeftRight,
  Volume2,
  VolumeX,
  Trash2,
  Music,
  Heart,
  Waves,
  RefreshCw,
  X,
} from "lucide-react";

/**
 * Компактная мобильная шапка (< 768px) по макетам Krita:
 * - Верхняя строка: ☰ Меню слева; компактные 🗑 Удалённое, ⇄ Синхронизация и 🔊/🔇 Звук справа.
 * - Вторая полоса-переключатель зависит от текущей категории:
 *   • внутри «Облачного диска» (my / liked): «Мои треки» | «Любимое»;
 *   • внутри «ЯНДЕКС» (yandex_wave / yandex_likes): «Моя волна» | «Мои треки Яндекс».
 */
export default function MobileHeader({
  activeView = { type: "my" },
  onSelectView,
  myCount = 0,
  likedCount = 0,
  yandexWaveCount = 0,
  yandexLikesCount = 0,
  deletedCount = 0,
  syncEnabled = true,
  isSyncingNow = false,
  onToggleSyncEnabled,
  onSyncNow,
  isMuted = false,
  onToggleMute,
  onOpenMenu,
}) {
  const [isSyncMenuOpen, setIsSyncMenuOpen] = useState(false);

  // Закрываем всплывающую панель синхронизации при смене раздела
  useEffect(() => {
    setIsSyncMenuOpen(false);
  }, [activeView?.type, activeView?.email]);

  const isCloudCategory =
    activeView?.type === "my" || activeView?.type === "liked";
  const isYandexCategory =
    activeView?.type === "yandex_wave" || activeView?.type === "yandex_likes";
  const isDeletedActive = activeView?.type === "deleted";

  return (
    <div className="flex flex-col md:hidden shrink-0 bg-[#181818] border-b border-[#2A2A2A]">
      {/* Строка 1: ☰ Меню | быстрые компактные кнопки (Удалённое, Синхронизация ⇄, Звук) */}
      <header className="flex items-center justify-between gap-2 px-2.5 py-2 border-b border-[#2A2A2A]">
        <button
          type="button"
          onClick={() => {
            setIsSyncMenuOpen(false);
            if (onOpenMenu) onOpenMenu();
          }}
          aria-label="Открыть меню"
          className="flex items-center gap-1.5 px-3 py-1.5 bg-[#121212] border border-[#2A2A2A] text-xs font-medium text-[#FFFFFF] hover:bg-[#242424] shrink-0 transition-colors"
        >
          <Menu size={15} strokeWidth={1.75} />
          <span>Меню</span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Компактный быстрый переход в «Удалённое» (без перегрузки строки) */}
          <button
            type="button"
            onClick={() => {
              setIsSyncMenuOpen(false);
              onSelectView({ type: "deleted" });
            }}
            aria-label="Удалённое"
            title={`Удалённое (${deletedCount})`}
            className={`h-8 px-2 flex items-center justify-center gap-1 border text-xs tabular-nums transition-colors ${
              isDeletedActive
                ? "bg-[#242424] border-[#FFCC00] text-[#FFCC00]"
                : "bg-[#121212] border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#242424]"
            }`}
          >
            <Trash2 size={14} strokeWidth={1.75} />
            {deletedCount > 0 && <span>{deletedCount}</span>}
          </button>

          {/* Кнопка ⇄ Синхронизация */}
          <button
            type="button"
            onClick={() => setIsSyncMenuOpen((prev) => !prev)}
            aria-label="Синхронизация между устройствами"
            title={
              syncEnabled ? "Синхронизация: Вкл" : "Синхронизация: Выкл"
            }
            className={`w-8 h-8 flex items-center justify-center border transition-colors ${
              isSyncMenuOpen
                ? "bg-[#242424] border-[#FFCC00] text-[#FFCC00]"
                : syncEnabled
                ? "bg-[#121212] border-[#2A2A2A] text-[#FFCC00] hover:bg-[#242424]"
                : "bg-[#121212] border-[#2A2A2A] text-[#8A8A8A] hover:bg-[#242424]"
            }`}
          >
            <ArrowLeftRight size={15} strokeWidth={1.75} />
          </button>

          {/* Компактная кнопка звука Вкл/Выкл (без процентов) */}
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? "Включить звук" : "Отключить звук"}
            title={isMuted ? "Вернуть громкость" : "Отключить звук"}
            className={`w-8 h-8 flex items-center justify-center border transition-colors ${
              isMuted
                ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
                : "bg-[#121212] border-[#2A2A2A] text-[#FFCC00] hover:bg-[#242424]"
            }`}
          >
            {isMuted ? (
              <VolumeX size={15} strokeWidth={1.75} />
            ) : (
              <Volume2 size={15} strokeWidth={1.75} />
            )}
          </button>
        </div>
      </header>

      {/* Компактное меню управления синхронизацией */}
      {isSyncMenuOpen && (
        <div className="px-3 py-2.5 bg-[#121212] border-b border-[#2A2A2A] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[#8A8A8A]">
              Синхронизация между устройствами:{" "}
              <span
                className={
                  syncEnabled
                    ? "text-[#FFCC00] font-medium"
                    : "text-[#F5F5F5] font-medium"
                }
              >
                {syncEnabled ? "Вкл" : "Выкл"}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setIsSyncMenuOpen(false)}
              aria-label="Закрыть панель синхронизации"
              className="p-1 text-[#8A8A8A] hover:text-[#FFFFFF]"
            >
              <X size={14} />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleSyncEnabled}
              className={`flex-1 px-3 py-1.5 text-xs font-medium border transition-colors ${
                syncEnabled
                  ? "bg-[#181818] border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424]"
                  : "bg-[#FFCC00] border-[#FFCC00] text-[#000000] hover:bg-[#FFD633]"
              }`}
            >
              {syncEnabled ? "Выключить" : "Включить"}
            </button>

            <button
              type="button"
              onClick={onSyncNow}
              disabled={!syncEnabled || isSyncingNow}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-40 transition-colors"
            >
              <RefreshCw
                size={12}
                className={isSyncingNow ? "animate-spin" : ""}
              />
              <span>Синхронизировать сейчас</span>
            </button>
          </div>
        </div>
      )}

      {/* Строка 2: Полоса вкладок внутри категории «Облачный диск» (YouTube) */}
      {isCloudCategory && (
        <nav className="grid grid-cols-2">
          <button
            type="button"
            onClick={() => onSelectView({ type: "my" })}
            className={`flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium border-r border-[#2A2A2A] transition-colors ${
              activeView.type === "my"
                ? "bg-[#121212] text-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Music size={14} strokeWidth={1.75} />
            <span>Мои треки</span>
            <span className="text-[11px] text-[#8A8A8A] tabular-nums">
              {myCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectView({ type: "liked" })}
            className={`flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium transition-colors ${
              activeView.type === "liked"
                ? "bg-[#121212] text-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Heart size={14} strokeWidth={1.75} />
            <span>Любимое</span>
            <span className="text-[11px] text-[#8A8A8A] tabular-nums">
              {likedCount}
            </span>
          </button>
        </nav>
      )}

      {/* Строка 2: Полоса вкладок внутри категории «ЯНДЕКС» */}
      {isYandexCategory && (
        <nav className="grid grid-cols-2">
          <button
            type="button"
            onClick={() => onSelectView({ type: "yandex_wave" })}
            className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 text-xs font-medium border-r border-[#2A2A2A] transition-colors ${
              activeView.type === "yandex_wave"
                ? "bg-[#121212] text-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Waves size={14} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">Моя волна</span>
            <span className="text-[11px] text-[#8A8A8A] tabular-nums shrink-0">
              {yandexWaveCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectView({ type: "yandex_likes" })}
            className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 text-xs font-medium transition-colors ${
              activeView.type === "yandex_likes"
                ? "bg-[#121212] text-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Music size={14} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">Мои треки Яндекс</span>
            <span className="text-[11px] text-[#8A8A8A] tabular-nums shrink-0">
              {yandexLikesCount}
            </span>
          </button>
        </nav>
      )}
    </div>
  );
}