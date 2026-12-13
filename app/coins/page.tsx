"use client";

import { useEffect, useState } from "react";

type Candidate = {
  symbol: string; price: number; change24h: number; quoteVolume24h: number;
  volumeRatio: number; oiChange1h: number | null; funding: number | null;
  takerBuyRatio: number; support: number; resistance: number; change5m: number;
  score: number; signals: string[]; entry: number; stop: number; target: number;
  structure: string;
};
type ScanResult = {
  checkedAt: string; source: string; universeSize: number; scannedCount: number;
  requestedCount?: number; unavailableCount?: number; currentCandidateCount?: number;
  candidates: Candidate[]; limitations: string[]; error?: string;
};
type HistoryItem = { id: string; checkedAt: string; count: number; top: string[] };
type SavedCandidate = Candidate & { firstSeen: string; lastSeen: string };
const DETECTIONS_KEY = "trading180-coin-detections";
const DETECTION_TTL = 2 * 60 * 60 * 1000;
const ageLabel = (from: string) => { const m = Math.max(0, Math.floor((Date.now() - Date.parse(from)) / 60000)); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60} мин`; };

const HISTORY_KEY = "trading180-coin-scan-history";
const money = (n: number) => n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : n >= 1 ? n.toFixed(4) : n.toPrecision(5);
const pct = (n: number | null, digits = 2) => n === null ? "Нет данных" : `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
const fundingPct = (n: number | null) => n === null ? "Нет данных" : `${(n * 100).toFixed(4)}%`;
const compact = (n: number) => n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${(n / 1e3).toFixed(0)}K`;

export default function CoinSearchPage() {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [detections, setDetections] = useState<SavedCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [lastRun, setLastRun] = useState("");
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setDetections(current => {
        const next = current.filter(x => Date.now() - Date.parse(x.lastSeen) < DETECTION_TTL);
        localStorage.setItem(DETECTIONS_KEY, JSON.stringify(next));
        return next;
      });
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setResult(current => current ? { ...current, candidates: detections } : current);
  }, [detections]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      if (saved) setHistory(JSON.parse(saved));
      const stored = localStorage.getItem(DETECTIONS_KEY);
      if (stored) {
        const valid = (JSON.parse(stored) as SavedCandidate[]).filter(x => Date.now() - Date.parse(x.lastSeen) < DETECTION_TTL);
        setDetections(valid);
        if (valid.length) setResult({ checkedAt: valid[0].lastSeen, source: "Binance USDⓈ-M Futures public market data", universeSize: 0, scannedCount: 0, candidates: valid, limitations: [] });
        localStorage.setItem(DETECTIONS_KEY, JSON.stringify(valid));
      }
    } catch { /* ignore invalid local history */ }
  }, []);

  async function scan() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/coins", { cache: "no-store" });
      const data = await response.json() as ScanResult;
      if (!response.ok) throw new Error(data.error || "Не удалось выполнить поиск");
      setLastRun(data.checkedAt);
      const previous = new Map(detections.filter(x => Date.parse(data.checkedAt) - Date.parse(x.lastSeen) < DETECTION_TTL).map(x => [x.symbol, x]));
      for (const candidate of data.candidates) {
        const old = previous.get(candidate.symbol);
        previous.set(candidate.symbol, { ...candidate, firstSeen: old?.firstSeen ?? data.checkedAt, lastSeen: data.checkedAt });
      }
      const merged = [...previous.values()].sort((a, b) => b.score - a.score);
      setDetections(merged);
      localStorage.setItem(DETECTIONS_KEY, JSON.stringify(merged));
      setResult({ ...data, currentCandidateCount: data.candidates.length, candidates: merged });
      const item: HistoryItem = {
        id: data.checkedAt,
        checkedAt: data.checkedAt,
        count: data.candidates.length,
        top: data.candidates.slice(0, 5).map(x => x.symbol),
      };
      setHistory(current => {
        const next = [item, ...current.filter(x => x.id !== item.id)].slice(0, 20);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка соединения");
    } finally {
      setLoading(false);
    }
  }

  return <main className="shell">
    <header className="top">
      <div><div className="brand">TRADING <span>180 DAYS</span></div><div className="sub">Автоматический сканер Binance Futures · LONG only</div></div>
      <div className="top-actions"><a className="nav-link" href="/">← К торговому плану</a><div className="live"><i /> BINANCE</div></div>
    </header>

    <section className="panel coin-intro">
      <div className="eyebrow">BINANCE USDⓈ-M FUTURES</div>
      <h1>Поиск монет</h1>
      <p>Сканер сам проверяет ликвидные USDT-перпетуалы и ищет необычный объём, рост Open Interest и активность покупателей. Достаточно одного сильного отклонения, чтобы монета появилась в результатах.</p>
      <div className="scanner-summary">
        <div><b>120</b><span>монет с высокой ликвидностью</span></div>
        <div><b>5m</b><span>сравнение объёма с собственной нормой</span></div>
        <div><b>LONG</b><span>только поиск возможностей для роста</span></div>
      </div>
      <button className="primary scan-button" onClick={scan} disabled={loading}>
        {loading ? <><span className="spinner" /> Сканирую Binance Futures…</> : <><span>⌕</span> Найти монеты</>}
      </button>
      <div className="scan-foot">{lastRun ? `Последняя проверка: ${new Date(lastRun).toLocaleString("ru-RU")}` : "Нажми кнопку — поиск запустится автоматически, без ввода запросов."}</div>
      {error && <div className="scan-error">{error}</div>}
    </section>

    {loading && <section className="panel scan-loading">
      <div className="spinner large" />
      <b>Проверяю рынок Binance Futures</b>
      <span>Получаю объём, историю Open Interest, funding и структуру цены. Это может занять до минуты.</span>
    </section>}

    {result && !loading && <>
      <section className="scan-result-head">
        <div><div className="eyebrow">РЕЗУЛЬТАТ СКАНИРОВАНИЯ</div><h2>Найденные аномалии</h2><p>Данные получены по {result.scannedCount} из {result.requestedCount ?? result.universeSize} монет; без данных: {result.unavailableCount ?? 0}. Новых аномалий в этом скане: {result.currentCandidateCount ?? result.candidates.length}. Активных обнаружений: {result.candidates.length}.</p></div>
        <div className="result-count"><b>{result.candidates.length}</b><span>кандидатов</span></div>
      </section>
      {result.candidates.length === 0 ? <section className="panel empty-result">
        <b>Сильных аномалий пока не найдено</b><p>Это не ошибка. Попробуй повторить сканирование позже — сканер не будет придумывать сигналы, если рынок их не показывает.</p>
      </section> : <div className="coin-results">
        {result.candidates.map((coin, index) => {
          const actionable = coin.price >= coin.support && coin.change5m > 0.15 && coin.change5m <= 1 && coin.takerBuyRatio >= 0.55 && (coin.volumeRatio >= 1.8 || (coin.oiChange1h ?? 0) >= 1.5);
          return <article className="panel coin-card" key={coin.symbol}>
            <div className="coin-card-top">
              <div className="coin-name"><span className="coin-rank">{index + 1}</span><div><h3>{coin.symbol.replace("USDT", "")}<small>/ USDT</small></h3><span className="coin-price">${money(coin.price)}</span></div></div>
              <div className="coin-score-wrap"><div className="coin-score"><b>{coin.score}</b><small>/100</small></div><div className="coin-status" data-ready={actionable}>{actionable ? "LONG-кандидат" : "Наблюдение"}</div></div>
            </div>
            <div className="coin-quick-stats"><div><span>Объём 5m</span><b>{coin.volumeRatio.toFixed(1)}×</b></div><div><span>OI / 1ч</span><b>{pct(coin.oiChange1h)}</b></div><div><span>Taker buy</span><b>{(coin.takerBuyRatio * 100).toFixed(0)}%</b></div><div><span>Импульс 5m</span><b>{pct(coin.change5m)}</b></div></div>
            <div className="coin-age-line">В списке: {('firstSeen' in coin) ? ageLabel((coin as SavedCandidate).firstSeen) : 'сейчас'} · Последнее обнаружение: {('lastSeen' in coin) ? ageLabel((coin as SavedCandidate).lastSeen) + ' назад' : 'сейчас'}</div>
            <div className="coin-details"><button type="button" className="coin-details-toggle" aria-expanded={expandedSymbol === coin.symbol} onClick={() => setExpandedSymbol(current => current === coin.symbol ? null : coin.symbol)}><span>Подробности и LONG-сценарий</span><span className="coin-toggle-icon">{expandedSymbol === coin.symbol ? "−" : "+"}</span></button>{expandedSymbol === coin.symbol && <div className="coin-details-content"><div className="coin-signal-list">{coin.signals.map(signal => <span key={signal}>• {signal}</span>)}</div>
            <div className="coin-stats">
              <div><span>Объём / норма 5m</span><b className={coin.volumeRatio >= 2 ? "positive" : ""}>{coin.volumeRatio.toFixed(2)}×</b></div>
              <div><span>Open Interest / 1ч</span><b className={(coin.oiChange1h ?? 0) > 0 ? "positive" : ""}>{pct(coin.oiChange1h)}</b></div>
              <div><span>Funding</span><b>{fundingPct(coin.funding)}</b></div>
              <div><span>Покупки taker</span><b>{(coin.takerBuyRatio * 100).toFixed(1)}%</b></div>
              <div><span>Изменение 24ч</span><b className={coin.change24h >= 0 ? "positive" : "negative"}>{pct(coin.change24h)}</b></div>
              <div><span>Оборот 24ч</span><b>{compact(coin.quoteVolume24h)}</b></div>
            </div>
            <div className="coin-levels">
              <div><span>Поддержка</span><b>${money(coin.support)}</b></div>
              <div><span>Сопротивление</span><b>${money(coin.resistance)}</b></div>
            </div>
            <div className="coin-trade-plan">
              <div className="trade-plan-title">LONG-сценарий <small>{coin.structure}</small></div>
              {actionable ? <><div className="coin-levels trade-levels">
                <div><span>Возможная зона входа</span><b>${money(coin.entry)}</b></div>
                <div><span>Стоп-ориентир</span><b className="negative">${money(coin.stop)}</b></div>
                <div><span>Цель +1%</span><b className="positive">${money(coin.target)}</b></div>
              </div><p>Это ценовые ориентиры по 5m, не готовый сигнал и не расчёт риска. Размер позиции, плечо, комиссии и усреднения здесь не учитываются.</p></> : <p>Пока нет достаточного подтверждения для входа. Следи за удержанием поддержки или пробоем сопротивления с покупателями.</p>}
            </div>

            </div>}</div>
            <div className="coin-card-bottom"><span>Сила аномалии: {coin.score}/100</span><a href={`https://www.binance.com/en/futures/${coin.symbol}`} target="_blank" rel="noreferrer">Открыть на Binance ↗</a></div>
          </article>;
        })}
      </div>}
      <section className="panel scan-notes">
        <div className="eyebrow">ОГРАНИЧЕНИЯ ДАННЫХ</div>
        {result.limitations.map((item, i) => <p key={i}>• {item}</p>)}
        <small>Источник: {result.source}. Проверка: {new Date(result.checkedAt).toLocaleString("ru-RU")}.</small>
      </section>
    </>}

    {history.length > 0 && <section className="panel scan-history">
      <div className="section-head"><div><div className="eyebrow">ЛОКАЛЬНАЯ ИСТОРИЯ</div><h2>Последние проверки</h2></div><button className="history-clear" onClick={() => { setHistory([]); localStorage.removeItem(HISTORY_KEY); }}>Очистить</button></div>
      {history.map(item => <div className="history-row" key={item.id}><span>{new Date(item.checkedAt).toLocaleString("ru-RU")}</span><b>{item.count} найдено</b><span>{item.top.join(", ") || "Аномалий нет"}</span></div>)}
    </section>}
    <footer>Рыночные данные Binance · Только поиск LONG · Ценовые ориентиры не являются расчётом размера позиции или максимального риска</footer>
  </main>;
}
