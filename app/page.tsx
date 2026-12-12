"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Trade = { id: string; traded_at: string; pnl: string; symbol?: string | null; note?: string | null };
type PlanDay = { day: number; date: string; plannedClose: number; originalTargetProfit: number; adjustment: number; targetProfit: number; pnl: number; count: number; status?: "future" | "today" | "met" | "missed" | "covered" | "bank_closed"; uncovered?: number; closedFromBank?: boolean };
type State = {
  started: boolean; error?: string; today?: string; currentDay?: number; actualCapital?: number;
  plannedCapital?: number; bank?: number; lag?: number; totalPnl?: number; todayPnl?: number;
  todayTrades?: number; totalAdjustments?: number; freeDays?: number; finished?: boolean; settings?: { initialCapital: number; dailyRate: number; duration: number; startDate: string };
  plan?: PlanDay[]; trades?: Trade[];
};
const fmt = (v = 0) => new Intl.NumberFormat("ru-RU", { style: "currency", currency: "USD" }).format(v);
const dateFmt = (v: string) => new Date(v + "T12:00:00").toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });

export default function Home() {
  const [data, setData] = useState<State | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [pin, setPin] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pnl, setPnl] = useState("");
  const [symbol, setSymbol] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [adjustDay, setAdjustDay] = useState<number | null>(null);
  const [adjustAmount, setAdjustAmount] = useState("");

  const refresh = useCallback(async () => {
    try {
      const auth = await fetch("/api/auth/me", { cache: "no-store" });
      const authJson = await auth.json();
      setAuthenticated(Boolean(authJson.authenticated));
      if (!authJson.authenticated) { setLoading(false); return; }
      const r = await fetch("/api/state", { cache: "no-store" });
      const json = await r.json();
      setData(r.ok ? json : { started: false, error: json.error || "Ошибка загрузки" });
    } catch { setData({ started: false, error: "Не удалось подключиться к серверу." }); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true); setMessage("");
    try {
      const r = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }) });
      const j = await r.json();
      if (!r.ok) { setMessage(j.error || "Не удалось войти."); return; }
      setPin(""); setAuthenticated(true); setLoading(true); await refresh();
    } catch { setMessage("Не удалось связаться с сервером."); }
    finally { setAuthBusy(false); }
  }
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setAuthenticated(false); setData(null); setLoading(false);
  }

  async function startPlan() {
    setBusy(true); setMessage("");
    try {
      const r = await fetch("/api/settings", { method: "POST" });
      const j = await r.json();
      if (!r.ok) { setMessage(j.error || "Не удалось запустить план."); return; }
      await refresh();
    } catch {
      setMessage("Не удалось связаться с сервером. Проверь соединение и обнови страницу.");
    } finally { setBusy(false); }
  }
  async function addAdjustment(day: number) {
    const amount = Number(adjustAmount.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) { setMessage("Введи сумму корректировки больше нуля."); return; }
    setBusy(true); setMessage("");
    try {
      const r = await fetch("/api/adjustments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ day, amount }) });
      const j = await r.json();
      if (!r.ok) { setMessage(j.error || "Не удалось скорректировать цель."); return; }
      setAdjustDay(null); setAdjustAmount("");
      await refresh();
    } catch {
      setMessage("Не удалось сохранить корректировку. Проверь соединение и обнови страницу.");
    } finally { setBusy(false); }
  }
  async function addTrade(e: React.FormEvent) {
    e.preventDefault();
    const value = Number(pnl.replace(",", "."));
    if (!Number.isFinite(value) || pnl.trim() === "") { setMessage("Введи результат сделки в долларах."); return; }
    setBusy(true); setMessage("");
    try {
      const r = await fetch("/api/trades", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pnl: value, symbol, note }) });
      const j = await r.json();
      if (!r.ok) { setMessage(j.error || "Не удалось сохранить сделку."); return; }
      setPnl(""); setSymbol(""); setNote("");
      await refresh();
    } catch {
      setMessage("Не удалось сохранить сделку. Проверь соединение и обнови страницу.");
    } finally { setBusy(false); }
  }
  const planRows = data?.plan || [];
  const trades = data?.trades || [];
  const currentDay = data?.currentDay || 0;
  const previewRows = useMemo(() => {
    const start = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const base = new Date(start + "T00:00:00Z").getTime();
    return Array.from({ length: 180 }, (_, i) => {
      const day = i + 1;
      const close = 100 * Math.pow(1.03, day);
      const previous = 100 * Math.pow(1.03, day - 1);
      const date = new Date(base + i * 86400000).toISOString().slice(0, 10);
      return { day, date, close, profit: close - previous };
    });
  }, []);

  if (loading) return <main className="shell"><div className="loading">Загружаю приложение…</div></main>;
  if (!authenticated) return <main className="shell auth-shell"><section className="panel auth-panel"><div className="brand">TRADING <span>180 DAYS</span></div><div className="eyebrow auth-eyebrow">ЛИЧНЫЙ ДОСТУП</div><h1>Вход в приложение</h1><p>Введи цифровой пароль, чтобы открыть торговый план.</p><form onSubmit={login}><label>Пароль<input autoFocus type="password" inputMode="numeric" pattern="[0-9]*" maxLength={16} value={pin} onChange={e => setPin(e.target.value.replace(/\\D/g, "").slice(0, 16))} placeholder="Цифровой пароль" /></label><button className="primary" disabled={authBusy || pin.length < 6}>{authBusy ? "Проверяю…" : "Войти"}</button></form>{message && <p className="message">{message}</p>}</section></main>;
  if (data?.error === "BLOB_READ_WRITE_TOKEN_NOT_CONFIGURED") return <main className="shell"><header className="top"><div className="brand">TRADING <span>180 DAYS</span></div></header><section className="panel"><h1>База данных не подключена</h1><p>Приложение уже собрано. К приватному хранилищу Vercel Blob не подключена переменная BLOB_READ_WRITE_TOKEN. Проверь подключение хранилища в настройках проекта Vercel.</p></section></main>;
  if (data?.error) return <main className="shell"><section className="panel"><h1>Ошибка</h1><p>{data.error}</p><button onClick={refresh}>Повторить</button></section></main>;

  return <main className="shell">
    <header className="top"><div><div className="brand">TRADING <span>180 DAYS</span></div><div className="sub">Личный торговый план · Москва (UTC+3)</div></div><div className="top-actions"><div className="live"><i /> LIVE</div><button className="logout-button" onClick={logout}>Выйти</button></div></header>
    {!data?.started ? <>
      <section className="hero panel"><div className="eyebrow">ГОТОВ К ЗАПУСКУ · 180 ДНЕЙ</div><h1>План роста капитала</h1><p>Стартовый капитал <b>$100</b>. Ежедневная цель <b>+3%</b> с капитализацией. Расписание ниже уже рассчитано на 180 дней и после запуска не будет пересчитываться.</p><div className="start-grid"><div><small>Стартовый капитал</small><strong>$100.00</strong></div><div><small>Ежедневный рост</small><strong>+3%</strong></div><div><small>Срок плана</small><strong>180 дней</strong></div></div><div className="launch-row"><div><b>План ещё не запущен</b><span>Дата старта закрепится только после нажатия кнопки.</span></div><button className="primary launch-button" onClick={startPlan} disabled={busy}>{busy ? "Запускаю…" : "Запустить план"}</button></div>{message && <p className="message">{message}</p>}</section>
      <section className="panel table-panel"><div className="section-head"><div><div className="eyebrow">ПРЕДВАРИТЕЛЬНЫЙ РАСЧЁТ</div><h2>Все 180 дней плана</h2></div><span className="pill">Без запуска</span></div><div className="table-wrap"><table><thead><tr><th>День</th><th>Дата старта*</th><th>Плановая прибыль</th><th>Капитал на конец дня</th></tr></thead><tbody>{previewRows.map(row => <tr key={row.day}><td>{row.day}</td><td>{dateFmt(row.date)}</td><td className="positive">{fmt(row.profit)}</td><td>{fmt(row.close)}</td></tr>)}</tbody></table></div><p className="hint">* Даты показаны предварительно от сегодняшнего дня по Москве. При запуске план фиксирует дату и весь график. До нажатия кнопки никаких данных не записывается.</p></section>
    </> :
    <>
      <section className="metrics">
        <div className="metric"><small>ФАКТИЧЕСКИЙ КАПИТАЛ</small><strong>{fmt(data.actualCapital)}</strong><span>Старт {fmt(data.settings?.initialCapital)}</span></div>
        <div className="metric"><small>ПЛАН НА СЕГОДНЯ</small><strong>{fmt(data.plannedCapital)}</strong><span>День {currentDay} из 180</span></div>
        <div className="metric accent"><small>БАНК ОПЕРЕЖЕНИЯ</small><strong>{fmt(data.bank)}</strong><span>Накопленное опережение</span></div>
        <div className="metric warn"><small>ОТСТАВАНИЕ</small><strong>{fmt(data.lag)}</strong><span>Непокрытый разрыв с планом</span></div>
        <div className="metric free-days"><small>ЗАПАСНЫЕ ДНИ</small><strong>{data.freeDays || 0}</strong><span>Оплачены заранее, дата ещё не наступила</span></div>
      </section>
      <section className="columns">
        <div className="panel"><div className="section-head"><div><div className="eyebrow">СЕГОДНЯ · {data.today}</div><h2>Результат дня</h2></div><span className="pill">{data.todayTrades} сделок</span></div><div className="today-numbers"><div><small>Результат сделок</small><strong className={(data.todayPnl || 0) >= 0 ? "positive" : "negative"}>{fmt(data.todayPnl)}</strong></div><div><small>До плана на день</small><strong>{fmt(Math.max(0, (planRows[currentDay - 1]?.targetProfit || 0) - (data.todayPnl || 0)))}</strong></div></div>
          <form onSubmit={addTrade} className="trade-form"><h3>Добавить закрытую сделку</h3><label>Результат сделки, $ (прибыль + / убыток −)<input value={pnl} onChange={e => setPnl(e.target.value)} inputMode="decimal" placeholder="Например: 2.50" /></label><div className="form-row"><label>Монета, необязательно<input value={symbol} onChange={e => setSymbol(e.target.value)} placeholder="BTCUSDT" /></label><label>Комментарий, необязательно<input value={note} onChange={e => setNote(e.target.value)} placeholder="Причина входа…" /></label></div><button className="primary" disabled={busy}>{busy ? "Сохраняю…" : "Сохранить сделку"}</button>{message && <p className="message">{message}</p>}</form>
        </div>
        <div className="panel"><div className="eyebrow">КОНТРОЛЬ ПЛАНА</div><h2>Сводка за 180 дней</h2><div className="summary-line"><span>Общий результат сделок</span><b className={(data.totalPnl || 0) >= 0 ? "positive" : "negative"}>{fmt(data.totalPnl)}</b></div><div className="summary-line"><span>Дата старта</span><b>{data.settings?.startDate}</b></div><div className="summary-line"><span>Часовой пояс</span><b>Europe/Moscow</b></div><div className="summary-line"><span>Пересчёт банка</span><b>После каждой сделки</b></div><div className="summary-line"><span>Снятие прибыли</span><b>Не предусмотрено</b></div><p className="hint">В журнал заносятся только закрытые сделки. Все результаты суммируются за московские сутки. Банк не уходит в минус: нехватка показывается отдельно как отставание.</p></div>
      </section>
      <section className="panel table-panel"><div className="section-head"><div><div className="eyebrow">НЕИЗМЕННЫЙ ПЛАН</div><h2>Все 180 дней</h2></div><span className="pill">+3% ежедневно</span></div><div className="table-wrap"><table><thead><tr><th>День</th><th>Дата</th><th>Плановый капитал</th><th>Исходная цель</th><th>Корректировка</th><th>Итоговая цель</th><th>Факт за день</th><th>Сделок</th><th>Статус</th><th>Действие</th></tr></thead><tbody>{planRows.map(row => <tr key={row.day} className={row.status === "today" ? "current" : row.status === "met" ? "day-met" : row.status === "covered" || row.status === "bank_closed" ? "day-covered" : row.status === "missed" ? "day-missed" : "day-future"}><td>{row.day}</td><td>{dateFmt(row.date)}</td><td>{fmt(row.plannedClose)}</td><td>{fmt(row.originalTargetProfit)}</td><td>{row.adjustment > 0 ? <span className="positive">−{fmt(row.adjustment)}</span> : "—"}</td><td>{fmt(row.targetProfit)}</td><td className={row.pnl >= 0 ? "positive" : "negative"}>{fmt(row.pnl)}</td><td>{row.count}</td><td><span className={"status status-" + (row.status || "future")}>{row.status === "today" ? "Сегодня · открыт" : row.status === "met" ? "Выполнен" : row.status === "bank_closed" ? "Закрыт из банка" : row.status === "covered" ? "Закрыт профицитом" : row.status === "missed" ? "Не выполнен · остаток " + fmt(row.uncovered || 0) : "Будущий"}</span></td><td className="action-cell">{row.targetProfit > 0 && (data.bank || 0) > 0 ? (adjustDay === row.day ? <div className="adjust-inline"><input aria-label={"Сумма корректировки дня " + row.day} value={adjustAmount} onChange={e => setAdjustAmount(e.target.value)} inputMode="decimal" placeholder="Сумма $" /><button disabled={busy} onClick={() => addAdjustment(row.day)}>Применить</button><button className="secondary" disabled={busy} onClick={() => { setAdjustDay(null); setAdjustAmount(""); }}>×</button></div> : <button className="adjust-button" disabled={busy} onClick={() => { setAdjustDay(row.day); setAdjustAmount(""); }}>Снизить цель</button>) : "—"}</td></tr>)}</tbody></table></div><p className="hint">Ручные корректировки: {fmt(data.totalAdjustments || 0)}. Они уменьшают банк и цель выбранного дня, но не меняют фактический капитал и исходный график. Зелёный — дневная цель выполнена. «Закрыт из банка» — день заранее оплачен из банка. Счётчик запасных дней показывает только такие даты, которые ещё не наступили; в наступившую дату запас автоматически считается использованным, без повторного списания. «Закрыт профицитом» — недобор компенсирован превышением плана в другие дни. Красный — непокрытая часть недобора. Сегодняшний день остаётся открытым до 00:00 по Москве.</p></section>
      <section className="panel table-panel"><div className="section-head"><div><div className="eyebrow">ЖУРНАЛ</div><h2>Последние сделки</h2></div><span className="pill">{trades.length === 500 ? "Последние 500" : trades.length + " записей"}</span></div>{trades.length === 0 ? <p className="hint">Пока сделок нет. Добавь первую закрытую сделку выше.</p> : <div className="table-wrap"><table><thead><tr><th>Время</th><th>Монета</th><th>Результат</th><th>Комментарий</th></tr></thead><tbody>{trades.map(t => <tr key={t.id}><td>{new Date(t.traded_at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })}</td><td>{t.symbol || "—"}</td><td className={Number(t.pnl) >= 0 ? "positive" : "negative"}>{fmt(Number(t.pnl))}</td><td>{t.note || "—"}</td></tr>)}</tbody></table></div>}</section>
    </>}
    <footer>Trading 180 Days · расчёты по московскому времени · прибыль остаётся в капитале</footer>
  </main>;
}
