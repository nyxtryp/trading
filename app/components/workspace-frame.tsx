"use client";

import { useState, type ReactNode } from "react";

export default function WorkspaceFrame({ active, children }: { active: "plan" | "scanner"; children: ReactNode }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const expanded = pinned || hovered;

  return (
    <div className="app-frame">
      <div
        className={expanded ? "workspace-menu-wrap expanded" : "workspace-menu-wrap"}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <button
          type="button"
          className="workspace-menu-button"
          aria-label={expanded ? "Закрыть меню модулей" : "Открыть меню модулей"}
          aria-expanded={expanded}
          onClick={() => setPinned(value => !value)}
        >
          <span className="menu-glyph"><i /><i /><i /></span>
          <span>МЕНЮ</span>
        </button>
        {expanded && (
          <aside className="workspace-rail">
            <a className="rail-brand" href="/"><span className="rail-mark">T</span><span>TRADING<small>CAPITAL WORKSPACE</small></span></a>
            <div className="rail-label">РАБОЧЕЕ ПРОСТРАНСТВО</div>
            <nav className="rail-nav">
              <a className={active === "plan" ? "rail-link active" : "rail-link"} href="/" onClick={() => { setPinned(false); setHovered(false); }}><span className="rail-icon">◫</span><span>Торговый план<small>Капитал и результаты</small></span></a>
              <a className={active === "scanner" ? "rail-link active" : "rail-link"} href="/coins" onClick={() => { setPinned(false); setHovered(false); }}><span className="rail-icon">⌁</span><span>Сканер рынка<small>Ранние импульсы</small></span></a>
            </nav>
            <div className="rail-spacer" />
            <div className="rail-market"><span className="market-dot" /> BINANCE FUTURES<small>LONG ONLY · MARKET INTELLIGENCE</small></div>
            <div className="rail-foot">TRADING 180<br />Личная торговая система</div>
          </aside>
        )}
      </div>
      <main className="shell"><div className="workspace-content">{children}</div></main>
    </div>
  );
}
