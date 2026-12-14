import type { ReactNode } from "react";

const modules = [
  { id: "plan", label: "Торговый план", href: "/", icon: "◫" },
  { id: "scanner", label: "Сканер рынка", href: "/coins", icon: "⌁" },
] as const;

export default function WorkspaceFrame({ active, children }: { active: "plan" | "scanner"; children: ReactNode }) {
  return (
    <div className="app-frame">
      <header className="module-header">
        <a className="module-brand" href="/" aria-label="Trading — главная">
          <span className="module-brand-mark">T</span>
          <span className="module-brand-name">TRADING<small>WORKSPACE</small></span>
        </a>
        <span className="module-divider" />
        <nav className="module-nav" aria-label="Модули проекта">
          <span className="module-nav-label">МОДУЛИ</span>
          {modules.map(module => (
            <a
              key={module.id}
              href={module.href}
              className={active === module.id ? "module-tab active" : "module-tab"}
              aria-current={active === module.id ? "page" : undefined}
            >
              <span className="module-tab-icon">{module.icon}</span>
              {module.label}
            </a>
          ))}
        </nav>
      </header>
      <main className="shell"><div className="workspace-content">{children}</div></main>
    </div>
  );
}
