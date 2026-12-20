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
  personalBaselineScore?: number; baselineSamples?: number; relativeVolume1m?: number | null; relativeVolume5m?: number | null; relativeVolume15m?: number | null; baselineSignals?: string[]; longConfirmed?: boolean; entryCondition?: string;
  fractals?: Record<"1m" | "5m" | "15m" | "1h" | "4h" | "1d", { high: number | null; low: number | null; highAge: number | null; lowAge: number | null; higherLows: boolean; lowPivotGreen: boolean; lowRightGreen: boolean; highPivotRed: boolean; highRightRed: boolean; lowRejectionWick: boolean; highRejectionWick: boolean }>;
  fractalSetup?: boolean; fractalScore?: number; fractalReversal?: boolean; freshFractalTimeframes?: string[]; bullishRejectionTimeframes?: string[]; bearishRejectionTimeframes?: string[];
};
type ScanResult = { checkedAt: string; source: string; universeSize: number; eligibleMarketCount?: number; rotationOffset?: number; scannedCount: number; requestedCount?: number; unavailableCount?: number; currentCandidateCount?: number; totalCandidateCount?: number; hiddenCandidateCount?: number; candidates: Candidate[]; priceSnapshots?: { symbol: string; price: number }[]; limitations: string[]; error?: string; socialFeedCount?: number };
type SavedCandidate = Candidate & { firstSeen: string; lastSeen: string };
const DETECTIONS_KEY = "trading180-coin-detections";
const DETECTION_TTL = 2 * 60 * 60 * 1000;
const money = (n: number) => n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : n >= 1 ? n.toFixed(4) : n.toPrecision(5);
const pct = (n: number | null, digits = 2) => n === null ? "Нет данных" : `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
const fundingPct = (n: number | null) => n === null ? "Нет данных" : `${(n * 100).toFixed(4)}%`;
const compact = (n: number) => n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${(n / 1e3).toFixed(0)}K`;
const ageLabel = (from: string) => { const m = Math.max(0, Math.floor((Date.now() - Date.parse(from)) / 60000)); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60} мин`; };
const stageLabel = (stage: Candidate["stage"]) => ({ early: "Ранняя аномалия", "pre-pump": "Подготовка", impulse: "Начало импульса", pullback: "Откат в восходящем тренде", extended: "Уже разогнана", bearish: "Продавцы активны", absorption: "Объём есть, цена не реагирует" })[stage];
const entryReadiness = (coin: SavedCandidate, now: number) => {
  let score = Math.min(15, coin.score * 0.15);
  const positiveTf = [coin.change1h, coin.change15m, coin.change5m, coin.change1m].filter(x => x > 0).length;
  score += positiveTf * 4;
  if (coin.stage === "bearish") score -= 50;
  if (coin.stage === "extended") score -= 35;
  if (coin.stage === "absorption") score -= 25;
  if (coin.stage === "pullback") score -= 10;
  if (coin.longConfirmed) score += 22;
  if (coin.fractalSetup) score += Math.min(10, coin.fractalScore ?? 0);
  if (coin.fractalReversal) score += 12;
  if (coin.bullishRejectionTimeframes?.length) score += Math.min(12, coin.bullishRejectionTimeframes.length * 6);
  if (coin.resistance > 0 && coin.price > coin.resistance * 1.001) score += 18;
  else if (coin.resistance > 0 && coin.price >= coin.resistance * 0.975) score += 8;
  if (coin.support > 0 && coin.price >= coin.support && coin.price <= coin.support * 1.02) score += 14;
  if (coin.takerBuyRatio >= 0.62) score += 12;
  else if (coin.takerBuyRatio >= 0.56) score += 9;
  else if (coin.takerBuyRatio >= 0.53) score += 6;
  else if (coin.takerBuyRatio < 0.45) score -= 10;
  if (coin.oiChange1h != null) {
    if (coin.oiChange1h >= 1) score += 10;
    else if (coin.oiChange1h >= 0.3) score += 6;
    else if (coin.oiChange1h < -0.5) score -= 6;
  }
  if (coin.volumeRatio5m >= 2) score += 8;
  else if (coin.volumeRatio5m >= 1.5) score += 5;
  if (coin.sustainedVolumeRatio >= 1.5) score += 7;
  else if (coin.sustainedVolumeRatio >= 1.2) score += 4;
  if (coin.extension15m >= 3.5) score -= 12;
  else if (coin.extension15m >= 2.5) score -= 6;
  if (coin.funding != null && coin.funding >= 0.0005) score -= 8;
  else if (coin.funding != null && coin.funding >= 0.0003) score -= 4;
  const ageMinutes = Math.max(0, (now - Date.parse(coin.lastSeen)) / 60000);
  score -= Math.min(30, ageMinutes * 1.5);
  return Math.max(0, Math.min(100, Math.round(score)));
};
const entryStatus = (coin: Candidate, readiness: number) => {
  if (coin.stage === "bearish" || coin.stage === "extended" || coin.stage === "absorption") return "Не входить";
  if (coin.longConfirmed) return "Пробой подтверждён · ждать ретест";
  if (coin.stage === "pullback") return "Откат · ждать удержания";
  if (readiness >= 65) return "Близко к входу";
  if (readiness >= 45) return "Ждать подтверждения";
  return "Ранняя заготовка";
};
const opportunityRank = (coin: SavedCandidate, now: number) => entryReadiness(coin, now);
const isCurrentCandidate = (x: unknown): x is SavedCandidate => {
  if (!x || typeof x !== "object") return false;
  const c = x as Partial<SavedCandidate>;
  return typeof c.symbol === "string" && typeof c.firstSeen === "string" && typeof c.lastSeen === "string" &&
    typeof c.volumeRatio1m === "number" && typeof c.volumeRatio5m === "number" &&
    typeof c.volumeRatio15m === "number" && typeof c.change3h === "number" && typeof c.sustainedVolumeRatio === "number" && typeof c.largeTradeCount === "number" && typeof c.largeTradeSampled === "boolean" && typeof c.largeTradeVolumeRatio === "number" && typeof c.compression1h === "number" && typeof c.compression4h === "number" && typeof c.social === "object" && !!c.social && typeof c.timeframeStatus === "object" && !!c.timeframeStatus;
};
export default function CoinSearchPage() {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [detections, setDetections] = useState<SavedCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastRun, setLastRun] = useState("");
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const detectionsRef = useRef<SavedCandidate[]>([]);
  const scanBusy = useRef(false);
  const hasResult = useRef(false);

  useEffect(() => {
    try {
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
      const now = Date.now();
      const next = detectionsRef.current.filter(x => now - Date.parse(x.lastSeen) < DETECTION_TTL).sort((a, b) => opportunityRank(b, now) - opportunityRank(a, now) || Date.parse(b.lastSeen) - Date.parse(a.lastSeen));
      detectionsRef.current = next;
      setDetections(next);
      localStorage.setItem(DETECTIONS_KEY, JSON.stringify(next));
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  async function scan() {
    if (scanBusy.current) return;
    scanBusy.current = true;
    if (!hasResult.current) setLoading(true);
    setRefreshing(true); setError("");
    try {
      const response = await fetch("/api/coins", { cache: "no-store" });
      const data = await response.json() as ScanResult;
      if (!response.ok) throw new Error(data.error || "Не удалось выполнить поиск");
      hasResult.current = true;
      setLastRun(data.checkedAt);
      const currentCandidates = data.candidates;
      const previous = new Map(detectionsRef.current.filter(x => Date.parse(data.checkedAt) - Date.parse(x.lastSeen) < DETECTION_TTL).map(x => [x.symbol, x]));
      for (const candidate of currentCandidates) {
        const old = previous.get(candidate.symbol);
        previous.set(candidate.symbol, { ...candidate, firstSeen: old?.firstSeen ?? data.checkedAt, lastSeen: data.checkedAt });
      }
      const sortNow = Date.parse(data.checkedAt);
      const merged = [...previous.values()].sort((a, b) => opportunityRank(b, sortNow) - opportunityRank(a, sortNow) || Date.parse(b.lastSeen) - Date.parse(a.lastSeen));
      detectionsRef.current = merged;
      setDetections(merged);
      localStorage.setItem(DETECTIONS_KEY, JSON.stringify(merged));
      setResult({ ...data, currentCandidateCount: currentCandidates.length, candidates: merged, limitations: data.limitations });
    } catch (e) { setError(e instanceof Error ? e.message : "Ошибка соединения"); }
    finally { scanBusy.current = false; setLoading(false); setRefreshing(false); }
  }

  useEffect(() => {
    const first = window.setTimeout(() => { void scan(); }, 1500);
    const interval = window.setInterval(() => { void scan(); }, 60000);
    return () => { window.clearTimeout(first); window.clearInterval(interval); };
  }, []);

  return <main className="shell">
    <header className="top"><div><div className="brand">TRADING <span>180 DAYS</span></div><div className="sub">Раннее обнаружение пампов · Binance Futures · LONG only</div></div><div className="top-actions"><a className="nav-link" href="/">← К торговому плану</a><div className="live"><i /> BINANCE</div></div></header>
    <section className="panel coin-intro">
      <div className="eyebrow">BINANCE USDⓈ-M FUTURES</div><h1>Охота за ранними пампами</h1>
      <p>Сканер сам ищет ранние движения на Binance Futures и поднимает самые интересные монеты наверх. Тебе достаточно посмотреть короткую рекомендацию: присмотреться, ждать входа или не входить.</p>
      <button className="primary scan-button" onClick={scan} disabled={loading || refreshing}>{loading ? <><span className="spinner" /> Первый поиск…</> : refreshing ? <><span className="spinner" /> Обновляю данные…</> : <><span>⌕</span> Найти ранние аномалии</>}</button>
      <div className="scan-foot">{lastRun ? `Данные обновлены: ${new Date(lastRun).toLocaleString("ru-RU")} · карточки обновляются в фоне каждую минуту` : "Первый поиск запускается автоматически. Карточки будут обновляться в фоне, без перезагрузки страницы."}</div>
      {error && <div className="scan-error">{error}</div>}
    </section>
    {loading && <section className="panel scan-loading"><div className="spinner large" /><b>Сканирую Binance Futures</b><span>Проверяю ротационную выборку активных рынков, устойчивое ускорение, OI и бесплатные DEX social feeds.</span></section>}
    {result && <>
      <section className="scan-result-head"><div><div className="eyebrow">СЕЙЧАС НА РЫНКЕ</div><h2>Монеты для наблюдения</h2><p>Сверху — монеты с наиболее готовыми условиями для LONG. Рейтинг учитывает структуру, покупателей, OI, объём, перегрев и свежесть сигнала.</p></div><div className="result-count"><b>{result.currentCandidateCount ?? result.candidates.length}</b><span>сейчас</span></div></section>
      {result.candidates.length === 0 ? <section className="panel empty-result"><b>Подходящих сигналов пока нет</b><p>Автопоиск продолжится примерно через минуту. Отсутствие сигнала не заменяем случайными монетами.</p></section> :
        <div className="coin-results">{result.candidates.map((coin, index) => {
          const saved = coin as SavedCandidate;
          const expanded = expandedSymbol === coin.symbol;
          return <article className="panel coin-card" key={coin.symbol}>
            <div className="coin-card-top"><div className="coin-name"><span className="coin-rank">{index + 1}</span><div><h3>{coin.symbol.replace("USDT", "")}<small>/ USDT</small></h3><span className="coin-price">${money(coin.price)}</span></div></div><div className="coin-score-wrap"><div className="coin-score"><b>{entryReadiness(saved, Date.now())}</b><small>/100</small></div><div className="coin-status" data-state={entryStatus(coin, entryReadiness(saved, Date.now())).includes("Не входить") ? "avoid" : entryStatus(coin, entryReadiness(saved, Date.now())).includes("Ранняя") || entryStatus(coin, entryReadiness(saved, Date.now())).includes("Ждать подтверждения") ? "watch" : "wait"}>{entryStatus(coin, entryReadiness(saved, Date.now()))}</div></div></div>
            <div className="coin-quick-stats"><div><span>Объём за 5 мин</span><b>{coin.volumeRatio5m.toFixed(1)}×</b></div><div><span>Open Interest / 1ч</span><b>{pct(coin.oiChange1h)}</b></div><div><span>Доля покупок</span><b>{(coin.takerBuyRatio * 100).toFixed(0)}%</b></div></div><div className="coin-reason">{coin.signals.slice(0, 2).join(" · ") || stageLabel(coin.stage)}</div><div className="coin-levels-simple"><div><span>Вход</span><b>${coin.longConfirmed ? "Ждать ретест" : "Не подтверждён"}</b></div><div><span>Поддержка</span><b>${money(coin.support)}</b></div><div><span>Сопротивление</span><b>${money(coin.resistance)}</b></div></div>
            <div className="coin-age-line">{lastRun && Date.parse(lastRun) - Date.parse(saved.lastSeen) < 120000 ? "Есть в последнем проходе" : "Не попала в последний проход · последняя фиксация"} · впервые: {ageLabel(saved.firstSeen)} назад · последний раз находили: {ageLabel(saved.lastSeen)} назад</div>
            <div className="coin-details"><button type="button" className="coin-details-toggle" aria-expanded={expanded} onClick={() => setExpandedSymbol(expanded ? null : coin.symbol)}><span>Подробнее: сигналы и таймфреймы</span><span className="coin-toggle-icon">{expanded ? "−" : "+"}</span></button>
              {expanded && <div className="coin-details-content">
                <div className="coin-signal-list">{coin.signals.map(signal => <span key={signal}>• {signal}</span>)}{(coin as Candidate & { baselineSignals?: string[] }).baselineSignals?.map(signal => <span key={signal}>• Личная норма: {signal}</span>)}</div><div className="coin-baseline-note">Собственная норма: {(coin as Candidate & { baselineSamples?: number }).baselineSamples ?? 0} исторических 15m свечей · отклонение объёма: {coin.relativeVolume15m == null ? "недостаточно истории" : `${coin.relativeVolume15m.toFixed(1)}× от 7-дневной медианы`}</div>
                <div className="coin-stats"><div><span>Объём 1m / медиана часа</span><b>{coin.volumeRatio1m.toFixed(2)}×</b></div><div><span>Объём 5m / медиана 3ч</span><b>{coin.volumeRatio5m.toFixed(2)}×</b></div><div><span>Объём 15m / медиана 4.5ч</span><b>{coin.volumeRatio15m.toFixed(2)}×</b></div><div><span>Устойчивое ускорение</span><b>{coin.sustainedVolumeRatio.toFixed(2)}×</b></div><div><span>Крупные сделки / выборка</span><b>{coin.largeTradeSampled ? `${coin.largeTradeCount} · ${(coin.largeTradeVolumeRatio * 100).toFixed(1)}%` : "Не проверялись в этом проходе"}</b></div><div><span>Покупки в крупных сделках</span><b>{coin.largeTradeSampled ? `${(coin.largeBuyShare * 100).toFixed(1)}%` : "Нет данных"}</b></div><div><span>Сжатие диапазона 1H</span><b>{coin.compression1h.toFixed(2)}×</b></div><div><span>Сжатие диапазона 4H</span><b>{coin.compression4h.toFixed(2)}×</b></div><div><span>Open Interest / 1ч</span><b>{pct(coin.oiChange1h)}</b></div><div><span>Funding</span><b>{fundingPct(coin.funding)}</b></div><div><span>Оборот 24ч</span><b>{compact(coin.quoteVolume24h)}</b></div><div><span>Изменение 1m</span><b>{pct(coin.change1m)}</b></div><div><span>Изменение 5m</span><b>{pct(coin.change5m)}</b></div><div><span>Изменение 1h</span><b>{pct(coin.change1h)}</b></div><div><span>Изменение 3h</span><b>{pct(coin.change3h)}</b></div><div><span>DEX social score</span><b>{coin.social?.score ?? 0}/12</b></div></div>
                <div className="coin-levels"><div><span>Поддержка 5m</span><b>${money(coin.support)}</b></div><div><span>Сопротивление 5m</span><b>${money(coin.resistance)}</b></div><div><span>Структура</span><b>{coin.structure}</b></div></div>
                <div className="coin-fractals"><div className="trade-plan-title">Фрактальная структура · 1m / 5m / 15m / 1h / 4h / 1d</div><div className="coin-stats">{(["1m", "5m", "15m", "1h", "4h", "1d"] as const).map(tf => { const f = coin.fractals?.[tf]; return <div key={tf}><span>{tf.toUpperCase()} · последний фрактал</span><b>{f ? `Мин. ${f.low === null ? "—" : money(f.low)} · Макс. ${f.high === null ? "—" : money(f.high)}` : "Нет данных"}</b><small>{f ? `Повышение минимумов: ${f.higherLows ? "да" : "нет"} · LOW: средняя ${f.lowPivotGreen ? "зелёная" : "не зелёная"}, правая ${f.lowRightGreen ? "зелёная" : "не зелёная"}, нижний фитиль ${f.lowRejectionWick ? "выраженный" : "обычный"} · HIGH: средняя ${f.highPivotRed ? "красная" : "не красная"}, правая ${f.highRightRed ? "красная" : "не красная"}, верхний фитиль ${f.highRejectionWick ? "выраженный" : "обычный"} · возраст мин.: ${f.lowAge === null ? "—" : f.lowAge + " свеч."}` : ""}</small></div>; })}</div><p>{coin.fractalSetup ? `Фрактальная конфигурация обнаружена${coin.fractalReversal ? ` · свежий разворотный LOW на ${coin.freshFractalTimeframes?.join(", ")}` : ""} · вклад в оценку: ${coin.fractalScore ?? 0}/20. Уровни рассчитаны только по подтверждённым фракталам.` : "Сильной фрактальной конфигурации пока нет."} Фрактал — три свечи: одна слева, центральная экстремальная, одна справа. Подтверждение после закрытия правой свечи. Цвета средней и правой свечей, а также длина фитиля усиливают оценку, но не отменяют геометрический фрактал. Выраженный фитиль занимает не менее 35% диапазона средней свечи.</p></div>
                <div className="coin-trade-plan"><div className="trade-plan-title">Состояние таймфреймов</div><div className="coin-levels trade-levels">{(["1h", "15m", "5m", "1m"] as const).map(tf => <div key={tf}><span>{tf.toUpperCase()}</span><b>{coin.timeframeStatus[tf]}</b></div>)}</div>
                  {coin.stage === "absorption" ? <p className="negative">Покупки и объём повышены, но цена не отвечает ростом, а открытый интерес не подтверждает набор позиций. Возможны поглощение покупок или распределение. Оставить в наблюдении; ждать роста цены, удержания уровня и подтверждения OI. Не входить только по объёму.</p> : coin.stage === "bearish" ? <p className="negative">Аномалия сопровождается продажами без подтверждённого восходящего старшего тренда. Не рассматривать для LONG.</p> : coin.stage === "extended" ? <p className="negative">Движение уже растянуто. Не догонять; ждать нового накопления и ретеста.</p> : coin.stage === "pullback" ? <p className="negative">Старший тренд остаётся восходящим, но на младших таймфреймах идёт откат. Ждать удержания поддержки и возврата покупателей на 5m/1m — не входить во время продавливания.</p> : <p>{coin.entryCondition || "Подтверждённой точки входа пока нет."} Сканер обнаруживает аномалию; это не команда на вход. Вход рассматривается только после подтверждения структуры и ретеста.</p>}
                </div>
              </div>}
            </div>
            <div className="coin-card-bottom"><span>Сила аномалии: {coin.score}/100 · готовность ко входу: {entryReadiness(saved, Date.now())}/100</span><a href={`https://www.binance.com/en/futures/${coin.symbol}`} target="_blank" rel="noreferrer">Открыть на Binance ↗</a></div>
          </article>;
        })}</div>}
    </>}
    <footer>Binance Futures · LONG only · Список обновляется автоматически</footer>
  </main>;
}
