"use client";

import { useEffect, useMemo, useState } from "react";

type SearchSettings = {
  social: boolean;
  volume: boolean;
  oi: boolean;
  funding: boolean;
  liquidations: boolean;
  buyers: boolean;
  technical: boolean;
  volumeMultiple: number;
  socialWindow: string;
  includeWatchlist: boolean;
};

type SearchRecord = { id: string; createdAt: string; notes: string };

const DEFAULTS: SearchSettings = {
  social: true,
  volume: true,
  oi: true,
  funding: true,
  liquidations: true,
  buyers: true,
  technical: true,
  volumeMultiple: 3,
  socialWindow: "1–3 часа",
  includeWatchlist: true,
};

const SETTINGS_KEY = "trading180-coin-search-settings";
const HISTORY_KEY = "trading180-coin-search-history";

export default function CoinSearchPage() {
  const [settings, setSettings] = useState<SearchSettings>(DEFAULTS);
  const [prompt, setPrompt] = useState("");
  const [history, setHistory] = useState<SearchRecord[]>([]);
  const [resultText, setResultText] = useState("");
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      const savedHistory = localStorage.getItem(HISTORY_KEY);
      if (saved) setSettings({ ...DEFAULTS, ...JSON.parse(saved) });
      if (savedHistory) setHistory(JSON.parse(savedHistory));
    } catch { /* повреждённые локальные данные не блокируют страницу */ }
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings, ready]);

  useEffect(() => {
    if (ready) localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  }, [history, ready]);

  const selectedSignals = useMemo(() => [
    settings.social && "ускорение социальных упоминаний и рост числа уникальных авторов",
    settings.volume && `аномальный объём: от ${settings.volumeMultiple}× собственной обычной нормы монеты на 5m/15m/1h/24h`,
    settings.oi && "рост Open Interest именно на Binance Futures, особенно вместе с ростом цены",
    settings.funding && "нейтральный или отрицательный funding, без перегрева лонгов",
    settings.liquidations && "необычные ликвидации и изменение потоков ликвидности",
    settings.buyers && "усиление покупателей: taker buy, CVD, реакция цены и стакан, если данные доступны",
    settings.technical && "техническая структура: импульс, откат, удержание поддержки или подготовка к пробою",
  ].filter(Boolean), [settings]);

  function generatePrompt() {
    const text = `Проведи актуальный поиск монет для LONG на Binance USDⓈ-M Futures. Ищи ранние аномалии относительно собственной обычной активности каждой монеты, а не просто лидеров роста.

Главное правило: НЕ требуй совпадения всех критериев. Достаточно одного убедительного необычного признака, чтобы включить монету в список и проверить её подробнее. Не дели поиск на два этапа и не отбрасывай кандидата только потому, что остальные сигналы пока не подтвердились.

Проверяй:
- ${selectedSignals.join("\n- ") || "любые заметные рыночные и технические отклонения"}.
- Социальное окно: последние ${settings.socialWindow}.
- Подтверждение структуры: 5m и 1m; общий контекст также 15m и 1h.
- Ищи монеты до основного импульса или в начале движения. Не предлагай догонять уже сильно пампнувшую монету.
- Только LONG. SHORT не предлагать.
- Минимальный потенциальный ход от входа: 1%.

Для каждой найденной монеты укажи: тикер, текущую цену и точное время проверки; что именно аномально и насколько это выше собственной нормы; объём, изменение OI, funding, ликвидации и силу покупателей — только если есть достоверные данные; поддержку и сопротивление; структуру 1h/15m/5m/1m; конкретную цену входа или условие входа, стоп и ближайшую цель; потенциальный процент движения; что отменит сценарий.

Если интересного входа сейчас нет — прямо напиши «входа сейчас нет». Не выдумывай данные. Отдельно отмечай, какие показатели недоступны или не подтверждены. Ищи по всему доступному списку USDT-перпетуалов Binance, а не только по топу роста.

Мои ограничения: Binance Futures; только LONG; плечо до 10x. Максимальный риск по всей позиции — 1% от текущего торгового капитала (депозита), сумма риска должна пересчитываться от актуального капитала: например, при $100 это максимум $1, при $200 — максимум $2. Это риск на всю позицию, а не стоп в 1% от цены. Первый вход обычно 3% доступной маржи; усреднение допускается максимум в 3 этапа. Рассчитывай размер позиции и стоп так, чтобы суммарный убыток при срабатывании стопа, включая усреднения и комиссии, не превышал 1% текущего капитала. Не предлагай сделку, если это невозможно обеспечить.`;
    setPrompt(text);
    setNotice("Запрос сформирован. Скопируй его и отправь в ChatGPT.");
  }

  async function copyPrompt() {
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setNotice("Запрос скопирован.");
    } catch {
      setNotice("Не удалось скопировать автоматически. Выдели текст запроса и скопируй вручную.");
    }
  }

  function saveResult() {
    if (!resultText.trim()) { setNotice("Вставь результат поиска перед сохранением."); return; }
    const next = [{ id: String(Date.now()), createdAt: new Date().toISOString(), notes: resultText.trim() }, ...history].slice(0, 30);
    setHistory(next);
    setResultText("");
    setNotice("Результат сохранён в истории на этом устройстве.");
  }

  function update(key: keyof SearchSettings, value: boolean | number | string) {
    setSettings(current => ({ ...current, [key]: value }));
  }

  return <main className="shell">
    <header className="top">
      <div><div className="brand">TRADING <span>180 DAYS</span></div><div className="sub">Поиск ранних возможностей на Binance Futures · LONG only</div></div>
      <div className="top-actions"><a className="nav-link" href="/">← К торговому плану</a><div className="live"><i /> SEARCH</div></div>
    </header>

    <section className="panel coin-intro">
      <div className="eyebrow">ПОИСК РАННИХ ИМПУЛЬСОВ</div>
      <h1>Поиск монет</h1>
      <p>Настрой признаки, по которым нужно искать необычную активность. Необязательно, чтобы совпали все пункты: достаточно одного сильного отклонения, чтобы проверить монету и найти возможный вход.</p>
    </section>

    <section className="panel coin-settings">
      <div className="section-head"><div><div className="eyebrow">ПАРАМЕТРЫ</div><h2>Что отслеживать</h2></div><span className="pill">Настройки сохраняются автоматически</span></div>
      <div className="signal-grid">
        <label className="signal-option"><input type="checkbox" checked={settings.social} onChange={e => update("social", e.target.checked)} /><span><b>Социальная активность</b><small>Всплеск упоминаний, авторов и обсуждений</small></span></label>
        <label className="signal-option"><input type="checkbox" checked={settings.volume} onChange={e => update("volume", e.target.checked)} /><span><b>Аномальный объём</b><small>Объём выше обычного уровня монеты</small></span></label>
        <label className="signal-option"><input type="checkbox" checked={settings.oi} onChange={e => update("oi", e.target.checked)} /><span><b>Open Interest</b><small>Рост OI, особенно вместе с ценой</small></span></label>
        <label className="signal-option"><input type="checkbox" checked={settings.funding} onChange={e => update("funding", e.target.checked)} /><span><b>Funding</b><small>Нейтральное или отрицательное значение</small></span></label>
        <label className="signal-option"><input type="checkbox" checked={settings.liquidations} onChange={e => update("liquidations", e.target.checked)} /><span><b>Ликвидации</b><small>Необычные ликвидации и потоки</small></span></label>
        <label className="signal-option"><input type="checkbox" checked={settings.buyers} onChange={e => update("buyers", e.target.checked)} /><span><b>Активность покупателей</b><small>Taker buy, CVD, стакан — если доступны</small></span></label>
        <label className="signal-option"><input type="checkbox" checked={settings.technical} onChange={e => update("technical", e.target.checked)} /><span><b>Техническая структура</b><small>Импульс, откат, поддержка или пробой</small></span></label>
      </div>
      <div className="coin-controls">
        <label>Порог аномального объёма<select value={settings.volumeMultiple} onChange={e => update("volumeMultiple", Number(e.target.value))}><option value={2}>От 2× нормы</option><option value={3}>От 3× нормы</option><option value={5}>От 5× нормы</option></select></label>
        <label>Период социальной активности<select value={settings.socialWindow} onChange={e => update("socialWindow", e.target.value)}><option>1 час</option><option>1–3 часа</option><option>3–6 часов</option></select></label>
      </div>
      <div className="rules-note"><b>Важно:</b> поиск не должен ждать полного совпадения фильтров. Один сильный сигнал — повод включить монету в проверку. Вход — только после оценки структуры и риска.</div>
      <button className="primary generate-button" onClick={generatePrompt}>Сформировать запрос для поиска</button>
    </section>

    {prompt && <section className="panel">
      <div className="section-head"><div><div className="eyebrow">ГОТОВЫЙ ЗАПРОС</div><h2>Отправь его в ChatGPT</h2></div><button className="copy-button" onClick={copyPrompt}>Скопировать запрос</button></div>
      <textarea className="prompt-area" value={prompt} onChange={e => setPrompt(e.target.value)} rows={18} />
      {notice && <p className="message">{notice}</p>}
    </section>}

    <section className="panel">
      <div className="eyebrow">ИСТОРИЯ ПРОВЕРОК</div><h2>Сохрани результат поиска</h2>
      <p className="hint">После ответа ChatGPT вставь сюда результат и сохрани. Записи хранятся в браузере на этом устройстве.</p>
      <textarea className="result-area" value={resultText} onChange={e => setResultText(e.target.value)} rows={5} placeholder="Вставь сюда найденные монеты, уровни и выводы…" />
      <button className="primary save-result-button" onClick={saveResult}>Сохранить результат</button>
      {notice && !prompt && <p className="message">{notice}</p>}
      {history.length > 0 && <div className="history-list">{history.map(item => <article className="history-item" key={item.id}>
        <div className="history-head"><b>{new Date(item.createdAt).toLocaleString("ru-RU")}</b><button className="delete-button" onClick={() => setHistory(current => current.filter(x => x.id !== item.id))}>Удалить</button></div>
        <p>{item.notes}</p>
      </article>)}</div>}
    </section>
    <footer>Поиск монет · параметры и история сохраняются локально в браузере</footer>
  </main>;
}
