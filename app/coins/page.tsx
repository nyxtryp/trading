"use client";
import { useEffect, useRef, useState } from "react";
type SocialSignal = { profiles: number; boosts: number; takeovers: number; links: number; score: number };
type Candidate = {
  symbol: string; price: number; change24h: number; change3h: number; change6h: number; quoteVolume24h: number;
  volumeRatio1m: number; volumeRatio5m: number; volumeRatio15m: number; sustainedVolumeRatio: number;
  largeTradeCount: number; largeTradeVolumeRatio: number; largeBuyShare: number; largeTradeSampled: boolean; compression1h: number; compression4h: number;
  oiChange1h: number | null; funding: number | null; takerBuyRatio: number;
  support: number; resistance: number; change1m: number; change5m: number; change15m: number; change1h: number;
  score: number; signals: string[]; entry: number; stop: number; target: number; structure: string;
  stage: "early" | "pre-pump" | "impulse" | "pullback" | "extended" | "bearish" | "absorption";
  timeframeStatus: { "1h": string; "15m": string; "5m": string; "1m": string };
  extension15m: number; social: SocialSignal;
  personalBaselineScore?: number; baselineSamples?: number; relativeVolume1m?: number | null; relativeVolume5m?: number | null; relativeVolume15m?: number | null; baselineSignals?: string[];
};
type BaselineSample = { symbol: string; price: number; volume1m: number; volume5m: number; volume15m: number; sustainedVolume: number; oiChange1h: number | null; takerBuyRatio: number; change1h: number; socialScore: number; largeBuyShare: number | null };
type BaselineStats = { count: number; score: number; relativeVolume1m: number | null; relativeVolume5m: number | null; relativeVolume15m: number | null; signals: string[] };
type ScanResult = { checkedAt: string; source: string; universeSize: number; eligibleMarketCount?: number; rotationOffset?: number; scannedCount: number; requestedCount?: number; unavailableCount?: number; currentCandidateCount?: number; totalCandidateCount?: number; hiddenCandidateCount?: number; candidates: Candidate[]; baselineSamples?: BaselineSample[]; priceSnapshots?: { symbol: string; price: number }[]; limitations: string[]; error?: string; socialFeedCount?: number };
type HistoryItem = { id: string; checkedAt: string; count: number; top: string[] };
type ServerEvent = { symbol: string; price: number; score: number; stage: Candidate["stage"]; firstSeenAt: string; lastSeenAt: string; eventAt: string; signals: string[] };
type EvaluationSummary = Record<"m15" | "m30" | "h1" | "h3", { samples: number; positive: number; winRate: number | null; averageReturn: number | null }>;
type SavedCandidate = Candidate & { firstSeen: string; lastSeen: string };
const DETECTIONS_KEY = "trading180-coin-detections";
const HISTORY_KEY = "trading180-coin-scan-history";
const DETECTION_TTL = 2 * 60 * 60 * 1000;
const BASELINE_INTERVAL = 15 * 60 * 1000;
const money = (n: number) => n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : n >= 1 ? n.toFixed(4) : n.toPrecision(5);
const pct = (n: number | null, digits = 2) => n === null ? "Нет данных" : `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
const fundingPct = (n: number | null) => n === null ? "Нет данных" : `${(n * 100).toFixed(4)}%`;
const compact = (n: number) => n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${(n / 1e3).toFixed(0)}K`;
const ageLabel = (from: string) => { const m = Math.max(0, Math.floor((Date.now() - Date.parse(from)) / 60000)); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60} мин`; };
const stageLabel = (stage: Candidate["stage"]) => ({ early: "Ранняя аномалия", "pre-pump": "Подготовка", impulse: "Начало импульса", pullback: "Откат в восходящем тренде", extended: "Уже разогнана", bearish: "Продавцы активны", absorption: "Объём есть, цена не реагирует" })[stage];
const isCurrentCandidate = (x: unknown): x is SavedCandidate => {
  if (!x || typeof x !== "object") return false;
  const c = x as Partial<SavedCandidate>;
  return typeof c.symbol === "string" && typeof c.firstSeen === "string" && typeof c.lastSeen === "string" &&
    typeof c.volumeRatio1m === "number" && typeof c.volumeRatio5m === "number" &&
    typeof c.volumeRatio15m === "number" && typeof c.change3h === "number" && typeof c.sustainedVolumeRatio === "number" && typeof c.largeTradeCount === "number" && typeof c.largeTradeSampled === "boolean" && typeof c.largeTradeVolumeRatio === "number" && typeof c.compression1h === "number" && typeof c.compression4h === "number" && typeof c.social === "object" && !!c.social && typeof c.timeframeStatus === "object" && !!c.timeframeStatus;
};
export default function CoinSearchPage() {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [detections, setDetections] = useState<SavedCandidate[]>([]);
  const [serverEvents, setServerEvents] = useState<ServerEvent[]>([]);
  const [evaluation, setEvaluation] = useState<EvaluationSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [lastRun, setLastRun] = useState("");
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const detectionsRef = useRef<SavedCandidate[]>([]);
  const scanBusy = useRef(false);
  const baselineStatsRef = useRef<Record<string, BaselineStats>>({});
  const baselineFetchedAt = useRef(0);

  useEffect(() => {
    void fetch("/api/coins/events?limit=80", { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(data => { if (data?.events) setServerEvents(data.events as ServerEvent[]); if (data?.evaluation) setEvaluation(data.evaluation as EvaluationSummary); }).catch(() => {});
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      if (saved) setHistory(JSON.parse(saved));
      const stored = localStorage.getItem(DETECTIONS_KEY);
      if (stored) {
        const valid = (JSON.parse(stored) as unknown[]).filter(isCurrentCandidate).filter(x => Date.now() - Date.parse(x.lastSeen) < DETECTION_TTL);
        detectionsRef.current = valid;
        setDetections(valid);
        if (valid.length) setResult({ checkedAt: valid[0].lastSeen, source: "Binance Futures + DexScreener", universeSize: 0, scannedCount: 0, candidates: valid, limitations: [] });
        localStorage.setItem(DETECTIONS_KEY, JSON.stringify(valid));
      }
    } catch { /* ignore invalid local history */ }
  }, []);
  useEffect(() => {
    setResult(current => current ? { ...current, candidates: detections } : current);
  }, [detections]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = detectionsRef.current.filter(x => Date.now() - Date.parse(x.lastSeen) < DETECTION_TTL);
      detectionsRef.current = next;
      setDetections(next);
      localStorage.setItem(DETECTIONS_KEY, JSON.stringify(next));
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  async function scan() {
    if (scanBusy.current) return;
    scanBusy.current = true;
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/coins", { cache: "no-store" });
      const data = await response.json() as ScanResult;
      if (!response.ok) throw new Error(data.error || "Не удалось выполнить поиск");
      setLastRun(data.checkedAt);
      if (Date.now() - baselineFetchedAt.current >= BASELINE_INTERVAL) {
        try {
          const baselineResponse = await fetch("/api/coins/baseline", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ checkedAt: data.checkedAt, samples: data.baselineSamples ?? [] }),
            cache: "no-store",
          });
          if (baselineResponse.ok) {
            const baselineData = await baselineResponse.json() as { stats?: Record<string, BaselineStats> };
            baselineStatsRef.current = baselineData.stats ?? {};
            baselineFetchedAt.current = Date.now();
          }
        } catch { /* the live scan remains available if baseline storage is temporarily unavailable */ }
      }
      try {
        await fetch("/api/coins/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ checkedAt: data.checkedAt, prices: data.priceSnapshots ?? [], events: data.candidates.map(candidate => ({
            symbol: candidate.symbol, price: candidate.price, score: candidate.score, stage: candidate.stage,
            signals: candidate.signals, change3h: candidate.change3h, change6h: candidate.change6h,
            volumeRatio1m: candidate.volumeRatio1m, volumeRatio5m: candidate.volumeRatio5m,
            volumeRatio15m: candidate.volumeRatio15m, sustainedVolumeRatio: candidate.sustainedVolumeRatio,
            oiChange1h: candidate.oiChange1h, takerBuyRatio: candidate.takerBuyRatio, quoteVolume24h: candidate.quoteVolume24h,
          })) }),
          cache: "no-store",
        });
        const journalResponse = await fetch("/api/coins/events?limit=80", { cache: "no-store" });
        if (journalResponse.ok) {
          const journalData = await journalResponse.json() as { events?: ServerEvent[]; evaluation?: EvaluationSummary };
          setServerEvents(journalData.events ?? []);
          if (journalData.evaluation) setEvaluation(journalData.evaluation);
        }
      } catch { /* local scan results remain available if the journal is temporarily unavailable */ }
      const currentCandidates = data.candidates.map(candidate => {
        // The API now uses personal-baseline anomalies for discovery and scoring.
        // Keep the client-side fallback only for older deployments/responses.
        const stats = baselineStatsRef.current[candidate.symbol];
        return candidate.personalBaselineScore === undefined && stats
          ? { ...candidate, score: Math.min(100, candidate.score + stats.score), personalBaselineScore: stats.score, baselineSamples: stats.count, relativeVolume1m: stats.relativeVolume1m, relativeVolume5m: stats.relativeVolume5m, relativeVolume15m: stats.relativeVolume15m, baselineSignals: stats.signals }
          : candidate;
      });
      const previous = new Map(detectionsRef.current.filter(x => Date.parse(data.checkedAt) - Date.parse(x.lastSeen) < DETECTION_TTL).map(x => [x.symbol, x]));
      for (const candidate of currentCandidates) {
        const old = previous.get(candidate.symbol);
        previous.set(candidate.symbol, { ...candidate, firstSeen: old?.firstSeen ?? data.checkedAt, lastSeen: data.checkedAt });
      }
      const currentSymbols = new Set(currentCandidates.map(candidate => candidate.symbol));
      const merged = [...previous.values()].sort((a, b) => Number(currentSymbols.has(b.symbol)) - Number(currentSymbols.has(a.symbol)) || b.score - a.score || Date.parse(b.lastSeen) - Date.parse(a.lastSeen));
      detectionsRef.current = merged;
      setDetections(merged);
      localStorage.setItem(DETECTIONS_KEY, JSON.stringify(merged));
      setResult({ ...data, currentCandidateCount: currentCandidates.length, candidates: merged, limitations: [...data.limitations, "Личная 7-дневная норма хранится на сервере в Upstash Redis и собирается Vercel Schedules каждые 15 минут независимо от открытого браузера. Персональный бонус применяется после 24 замеров (около 6 часов)."] });
      const item: HistoryItem = { id: data.checkedAt, checkedAt: data.checkedAt, count: data.candidates.length, top: data.candidates.slice(0, 5).map(x => x.symbol) };
      setHistory(current => {
        const next = [item, ...current.filter(x => x.id !== item.id)].slice(0, 20);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
        return next;
      });
    } catch (e) { setError(e instanceof Error ? e.message : "Ошибка соединения"); }
    finally { scanBusy.current = false; setLoading(false); }
  }

  useEffect(() => {
    const first = window.setTimeout(() => { void scan(); }, 1500);
    const interval = window.setInterval(() => { void scan(); }, 180000);
    return () => { window.clearTimeout(first); window.clearInterval(interval); };
  }, []);

  return <main className="shell">
    <header className="top"><div><div className="brand">TRADING <span>180 DAYS</span></div><div className="sub">Раннее обнаружение пампов · Binance Futures · LONG only</div></div><div className="top-actions"><a className="nav-link" href="/">← К торговому плану</a><div className="live"><i /> BINANCE</div></div></header>
    <section className="panel coin-intro">
      <div className="eyebrow">BINANCE USDⓈ-M FUTURES</div><h1>Охота за ранними пампами</h1>
      <p>Ловим не только резкие свечи, но и плавный разгон: рост объёма относительно собственной нормы, ускорение за 15 минут и движение за 1–3 часа. Текущий поиск обновляется при открытой странице; серверная история каждой монеты собирается каждые 15 минут независимо от браузера.</p>
      <div className="scanner-summary"><div><b>320 рынков за проход</b><span>40 крупнейших + ротация остальных активных контрактов</span></div><div><b>1m / 5m / 15m</b><span>аномалии и устойчивый рост активности</span></div><div><b>DEX social</b><span>профили, бусты и community takeover</span></div></div>
      <button className="primary scan-button" onClick={scan} disabled={loading}>{loading ? <><span className="spinner" /> Проверяю рынок…</> : <><span>⌕</span> Найти ранние аномалии</>}</button>
      <div className="scan-foot">{lastRun ? `Последняя проверка: ${new Date(lastRun).toLocaleString("ru-RU")} · автообновление каждые 3 минуты` : "Первый поиск запускается автоматически. Текущий список обновляется каждые 3 минуты, пока страница открыта; фоновая база собирается сервером каждые 15 минут."}</div>
      {error && <div className="scan-error">{error}</div>}
    </section>
    {loading && <section className="panel scan-loading"><div className="spinner large" /><b>Сканирую Binance Futures</b><span>Проверяю ротационную выборку активных рынков, устойчивое ускорение, OI и бесплатные DEX social feeds.</span></section>}
    {result && !loading && <>
      <section className="scan-result-head"><div><div className="eyebrow">РЕЗУЛЬТАТ СКАНИРОВАНИЯ</div><h2>Аномалии по стадии и силе</h2><p>Обработано {result.scannedCount} из {result.requestedCount ?? result.universeSize}; без данных: {result.unavailableCount ?? 0}. В текущем проходе: {result.currentCandidateCount ?? result.candidates.length}. Всего аномалий: {result.totalCandidateCount ?? result.candidates.length}; показано с историей: {result.candidates.length}; скрыто из-за лимита: {result.hiddenCandidateCount ?? 0}.</p></div><div className="result-count"><b>{result.candidates.length}</b><span>монет</span></div></section>
      <section className="panel scanner-journal">
        <div className="scanner-journal-head">
          <div><div className="eyebrow">ИСТОРИЯ ОБНАРУЖЕНИЙ · ХРАНЕНИЕ 35 ДНЕЙ</div><h2>Что сканер заметил первым</h2><p>Показываем новые обнаружения и существенные изменения, а не каждое повторное сканирование.</p></div>
          <div className="journal-count"><b>{serverEvents.length}</b><span>последних событий</span></div>
        </div>
        {evaluation && <div className="scanner-evaluation-grid">
          {(["m15", "m30", "h1", "h3"] as const).map((period, index) => {
            const item = evaluation[period];
            const label = ["15 мин", "30 мин", "1 час", "3 часа"][index];
            return <div className="scanner-evaluation-item" key={period}>
              <span>{label} после обнаружения</span>
              <b>{item.winRate === null ? "Сбор данных" : `${item.winRate.toFixed(0)}% в плюс`}</b>
              <small>{item.samples} сигналов · средний результат {item.averageReturn === null ? "—" : `${item.averageReturn > 0 ? "+" : ""}${item.averageReturn.toFixed(2)}%`}</small>
            </div>;
          })}
        </div>}
        {serverEvents.length > 0 ? <div className="scanner-journal-list">{serverEvents.slice(0, 6).map(event => <div className="scanner-journal-item" key={event.symbol + "-" + event.eventAt}>
          <div className="journal-coin"><b>{event.symbol.replace("USDT", "")}</b><span>{event.score}/100</span></div>
          <div className="journal-stage">{stageLabel(event.stage)}</div>
          <div className="journal-time">впервые {ageLabel(event.firstSeenAt)} назад · событие {ageLabel(event.eventAt)} назад</div>
        </div>)}</div> : <div className="journal-empty">Пока нет записанных обнаружений. Журнал заполнится после следующих серверных циклов.</div>}
      </section>
      {result.candidates.length === 0 ? <section className="panel empty-result"><b>Новых аномалий пока нет</b><p>Автопоиск продолжится через три минуты. Отсутствие сигнала не заменяем случайными монетами.</p></section> :
        <div className="coin-results">{result.candidates.map((coin, index) => {
          const saved = coin as SavedCandidate;
          const expanded = expandedSymbol === coin.symbol;
          const activeNow = !!lastRun && saved.lastSeen === lastRun;
          const socialCount = coin.social ? coin.social.profiles + coin.social.boosts + coin.social.takeovers : 0;
          return <article className="panel coin-card" key={coin.symbol}>
            <div className="coin-card-top"><div className="coin-name"><span className="coin-rank">{index + 1}</span><div><h3>{coin.symbol.replace("USDT", "")}<small>/ USDT</small></h3><span className="coin-price">${money(coin.price)}</span></div></div><div className="coin-score-wrap"><div className="coin-score"><b>{coin.score}</b><small>/100</small></div><div className="coin-status" data-ready={coin.stage !== "extended" && coin.stage !== "bearish" && coin.stage !== "pullback" && coin.stage !== "absorption"} data-stage={coin.stage}>{stageLabel(coin.stage)}</div></div></div>
            <div className="coin-quick-stats"><div><span>Объём 1m</span><b>{coin.volumeRatio1m.toFixed(1)}×</b></div><div><span>Объём 5m</span><b>{coin.volumeRatio5m.toFixed(1)}×</b></div><div><span>К своей норме 5m</span><b>{typeof (coin as SavedCandidate & { relativeVolume5m?: number | null }).relativeVolume5m === "number" ? `${(coin as SavedCandidate & { relativeVolume5m: number }).relativeVolume5m.toFixed(1)}×` : "сбор базы"}</b></div><div><span>Разгон 15m</span><b>{coin.sustainedVolumeRatio.toFixed(1)}×</b></div><div><span>OI / 1ч</span><b>{pct(coin.oiChange1h)}</b></div><div><span>DEX social</span><b>{socialCount ? `+${socialCount}` : "—"}</b></div><div><span>Крупные сделки</span><b>{coin.largeTradeSampled ? coin.largeTradeCount : "нет среза"}</b></div><div><span>Сжатие 1H/4H</span><b>{coin.compression1h.toFixed(1)}× / {coin.compression4h.toFixed(1)}×</b></div></div>
            <div className="coin-age-line"><b>{activeNow ? "Есть в текущем сканировании" : "Историческая находка · сейчас не подтверждена"}</b> · впервые: {ageLabel(saved.firstSeen)} назад · последний раз: {ageLabel(saved.lastSeen)} назад · 3ч: {pct(coin.change3h)}</div>
            <div className="coin-details"><button type="button" className="coin-details-toggle" aria-expanded={expanded} onClick={() => setExpandedSymbol(expanded ? null : coin.symbol)}><span>Сигналы, таймфреймы и уровни</span><span className="coin-toggle-icon">{expanded ? "−" : "+"}</span></button>
              {expanded && <div className="coin-details-content">
                <div className="coin-signal-list">{coin.signals.map(signal => <span key={signal}>• {signal}</span>)}{(coin as Candidate & { baselineSignals?: string[] }).baselineSignals?.map(signal => <span key={signal}>• Личная норма: {signal}</span>)}</div><div className="coin-baseline-note">Личная история: {(coin as Candidate & { baselineSamples?: number }).baselineSamples ?? 0} замеров за последние 7 дней · дополнительная сила по собственной норме: +{(coin as Candidate & { personalBaselineScore?: number }).personalBaselineScore ?? 0}/20</div>
                <div className="coin-stats"><div><span>Объём 1m / медиана часа</span><b>{coin.volumeRatio1m.toFixed(2)}×</b></div><div><span>Объём 5m / медиана 3ч</span><b>{coin.volumeRatio5m.toFixed(2)}×</b></div><div><span>Объём 15m / медиана 4.5ч</span><b>{coin.volumeRatio15m.toFixed(2)}×</b></div><div><span>Устойчивое ускорение</span><b>{coin.sustainedVolumeRatio.toFixed(2)}×</b></div><div><span>Крупные сделки / выборка</span><b>{coin.largeTradeSampled ? `${coin.largeTradeCount} · ${(coin.largeTradeVolumeRatio * 100).toFixed(1)}%` : "Не проверялись в этом проходе"}</b></div><div><span>Покупки в крупных сделках</span><b>{coin.largeTradeSampled ? `${(coin.largeBuyShare * 100).toFixed(1)}%` : "Нет данных"}</b></div><div><span>Сжатие диапазона 1H</span><b>{coin.compression1h.toFixed(2)}×</b></div><div><span>Сжатие диапазона 4H</span><b>{coin.compression4h.toFixed(2)}×</b></div><div><span>Open Interest / 1ч</span><b>{pct(coin.oiChange1h)}</b></div><div><span>Funding</span><b>{fundingPct(coin.funding)}</b></div><div><span>Оборот 24ч</span><b>{compact(coin.quoteVolume24h)}</b></div><div><span>Изменение 1m</span><b>{pct(coin.change1m)}</b></div><div><span>Изменение 5m</span><b>{pct(coin.change5m)}</b></div><div><span>Изменение 1h</span><b>{pct(coin.change1h)}</b></div><div><span>Изменение 3h</span><b>{pct(coin.change3h)}</b></div><div><span>DEX social score</span><b>{coin.social?.score ?? 0}/12</b></div></div>
                <div className="coin-levels"><div><span>Поддержка 5m</span><b>${money(coin.support)}</b></div><div><span>Сопротивление 5m</span><b>${money(coin.resistance)}</b></div><div><span>Структура</span><b>{coin.structure}</b></div></div>
                <div className="coin-trade-plan"><div className="trade-plan-title">Состояние таймфреймов</div><div className="coin-levels trade-levels">{(["1h", "15m", "5m", "1m"] as const).map(tf => <div key={tf}><span>{tf.toUpperCase()}</span><b>{coin.timeframeStatus[tf]}</b></div>)}</div>
                  {coin.stage === "absorption" ? <p className="negative">Покупки и объём повышены, но цена не отвечает ростом, а открытый интерес не подтверждает набор позиций. Возможны поглощение покупок или распределение. Оставить в наблюдении; ждать роста цены, удержания уровня и подтверждения OI. Не входить только по объёму.</p> : coin.stage === "bearish" ? <p className="negative">Аномалия сопровождается продажами без подтверждённого восходящего старшего тренда. Не рассматривать для LONG.</p> : coin.stage === "extended" ? <p className="negative">Движение уже растянуто. Не догонять; ждать нового накопления и ретеста.</p> : coin.stage === "pullback" ? <p className="negative">Старший тренд остаётся восходящим, но на младших таймфреймах идёт откат. Ждать удержания поддержки и возврата покупателей на 5m/1m — не входить во время продавливания.</p> : <p>Стадия: {stageLabel(coin.stage)}. Это наблюдение за аномалией, а не команда на вход. Перед сделкой отдельно проверять точку входа, поддержку и риск.</p>}
                </div>
              </div>}
            </div>
            <div className="coin-card-bottom"><span>Сила аномалии: {coin.score}/100</span><a href={`https://www.binance.com/en/futures/${coin.symbol}`} target="_blank" rel="noreferrer">Открыть на Binance ↗</a></div>
          </article>;
        })}</div>}
      <section className="panel scan-notes"><div className="eyebrow">ИСТОЧНИКИ И ОГРАНИЧЕНИЯ</div>{result.limitations.map((item, i) => <p key={i}>• {item}</p>)}<small>Источник: {result.source}. DEX tokens found: {result.socialFeedCount ?? 0}. Проверка: {new Date(result.checkedAt).toLocaleString("ru-RU")}.</small></section>
    </>}
    {history.length > 0 && <section className="panel scan-history"><div className="section-head"><div><div className="eyebrow">ЛОКАЛЬНАЯ ИСТОРИЯ</div><h2>Последние проверки</h2></div><button className="history-clear" onClick={() => { setHistory([]); localStorage.removeItem(HISTORY_KEY); }}>Очистить</button></div>{history.map(item => <div className="history-row" key={item.id}><span>{new Date(item.checkedAt).toLocaleString("ru-RU")}</span><b>{item.count} найдено</b><span>{item.top.join(", ") || "Аномалий нет"}</span></div>)}</section>}
    <footer>Binance Futures · Поиск ранних импульсов · LONG only · Автопроверка при открытой странице · серверная база 7 дней</footer>
  </main>;
}
