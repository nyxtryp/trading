import { ImageResponse } from "next/og";

type Kline = (string | number)[];
type ChartInput = {
  symbol: string;
  direction: "LONG" | "SHORT";
  timeframe: string;
  type: "LOW" | "HIGH";
  level: number;
  target: number;
  price: number;
  potentialPct: number;
  confirmedAt: string;
  pivotTime: number;
  candles: Kline[];
};

const n = (value: unknown) => Number(value ?? 0);
const fmt = (value: number) => value >= 1 ? value.toFixed(5).replace(/0+$/, "").replace(/\.$/, "") : value.toPrecision(6);
const timeLabel = (value: number) => new Date(value).toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export async function renderFractalChart(input: ChartInput): Promise<Uint8Array> {
  const candles = input.candles.slice(-28);
  const values = candles.flatMap(c => [n(c[2]), n(c[3])]).concat([input.level, input.target, input.price]);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.13, rawMax * 0.001);
  const min = rawMin - pad;
  const max = rawMax + pad;
  const plotTop = 142;
  const plotHeight = 390;
  const plotLeft = 76;
  const plotWidth = 1000;
  const y = (price: number) => plotTop + ((max - price) / (max - min)) * plotHeight;
  const step = plotWidth / Math.max(candles.length, 1);
  const candleWidth = Math.max(8, Math.min(20, step * 0.56));
  const pivotIndex = candles.findIndex(c => n(c[0]) === input.pivotTime);
  if (pivotIndex < 1 || pivotIndex >= candles.length - 1) {
    throw new Error("Pivot candle timestamp is missing from chart data");
  }
  const pivot = candles[pivotIndex];
  const left = candles[pivotIndex - 1];
  const right = candles[pivotIndex + 1];
  const pivotExtreme = n(input.type === "LOW" ? pivot[3] : pivot[2]);
  const leftExtreme = n(input.type === "LOW" ? left[3] : left[2]);
  const rightExtreme = n(input.type === "LOW" ? right[3] : right[2]);
  if (input.type === "LOW" ? !(pivotExtreme < leftExtreme && pivotExtreme < rightExtreme) : !(pivotExtreme > leftExtreme && pivotExtreme > rightExtreme)) {
    throw new Error("Chart OHLC does not confirm the selected " + input.type + " fractal");
  }
  if (Math.abs(pivotExtreme - input.level) > Math.max(Math.abs(input.level) * 1e-10, 1e-12)) {
    throw new Error("Chart pivot price does not match signal level");
  }
  const isLong = input.direction === "LONG";
  const accent = isLong ? "#27d6a0" : "#ff657a";
  const confirmed = new Date(input.confirmedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const pivotLabel = timeLabel(n(pivot[0]));
  const confirmationLabel = timeLabel(n(right[0]));

  const candleNodes = candles.map((c, i) => {
    const open = n(c[1]), high = n(c[2]), low = n(c[3]), close = n(c[4]);
    const up = close >= open;
    const x = plotLeft + i * step + step / 2;
    const bodyTop = y(Math.max(open, close));
    const bodyBottom = y(Math.min(open, close));
    const isPivot = i === pivotIndex;
    const isRight = i === pivotIndex + 1;
    const color = isPivot ? "#f5c451" : up ? "#25c99a" : "#f05e73";
    return (
      <div key={i} style={{ display: "flex", position: "absolute", left: x - candleWidth / 2, top: y(high) - plotTop, width: candleWidth, height: Math.max(2, y(low) - y(high)), background: "transparent", opacity: isPivot || isRight ? 1 : 0.86, borderRadius: 2 }}>
        <div style={{ display: "flex", position: "absolute", left: candleWidth / 2 - 1, top: 0, width: 2, height: "100%", background: color }} />
        <div style={{ display: "flex", position: "absolute", left: 0, top: Math.max(0, bodyTop - y(high)), width: candleWidth, height: Math.max(4, bodyBottom - bodyTop), background: color, border: isPivot ? "2px solid #fff1bd" : "none", borderRadius: 2 }} />
        {isPivot && <div style={{ display: "flex", position: "absolute", left: -12, top: isLong ? y(low) - y(high) + 8 : -28, color: "#f5c451", fontSize: 20, fontWeight: 900 }}>{isLong ? "▲" : "▼"}</div>}
      </div>
    );
  });

  const line = (value: number, color: string, label: string, top: number, dashed = false) => (
    <div key={label} style={{ display: "flex", position: "absolute", left: plotLeft, top, width: plotWidth, height: 1, borderTop: dashed ? `2px dashed ${color}` : `2px solid ${color}` }}>
      <div style={{ display: "flex", position: "absolute", right: 0, top: -19, padding: "4px 8px", borderRadius: 5, background: color, color: "#071018", fontSize: 13, fontWeight: 800 }}>{label} {fmt(value)}</div>
    </div>
  );

  return new Uint8Array(await new ImageResponse(
    <div style={{ width: 1200, height: 675, display: "flex", flexDirection: "column", background: "#08111e", color: "#eaf1fa", fontFamily: "Arial", padding: 28 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 30, fontWeight: 800, letterSpacing: 0.5 }}>AICFA <span style={{ color: "#7d91aa", marginLeft: 12 }}>· {input.symbol}</span></div>
          <div style={{ display: "flex", color: "#9db0c7", fontSize: 17, marginTop: 6 }}>{input.timeframe} · FRACTAL {input.type} · подтверждён {confirmed} МСК</div>
        </div>
        <div style={{ display: "flex", background: isLong ? "#123c35" : "#421e2a", color: accent, border: `1px solid ${accent}`, borderRadius: 12, padding: "12px 22px", fontSize: 24, fontWeight: 900 }}>{input.direction}</div>
      </div>
      <div style={{ display: "flex", marginTop: 18, gap: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", background: "#111e2e", border: "1px solid #26384d", borderRadius: 10, padding: "10px 16px", flex: 1 }}>
          <div style={{ display: "flex",  color: "#91a5bd", fontSize: 13 }}>УРОВЕНЬ ФРАКТАЛА</div>
          <div style={{ display: "flex",  color: "#f5c451", fontSize: 22, fontWeight: 800, marginTop: 4 }}>{fmt(input.level)}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", background: "#111e2e", border: "1px solid #26384d", borderRadius: 10, padding: "10px 16px", flex: 1 }}>
          <div style={{ display: "flex",  color: "#91a5bd", fontSize: 13 }}>ТЕКУЩАЯ ЦЕНА</div>
          <div style={{ display: "flex",  color: "#eaf1fa", fontSize: 22, fontWeight: 800, marginTop: 4 }}>{fmt(input.price)}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", background: "#111e2e", border: "1px solid #26384d", borderRadius: 10, padding: "10px 16px", flex: 1 }}>
          <div style={{ display: "flex",  color: "#91a5bd", fontSize: 13 }}>ЦЕЛЬ · ПОТЕНЦИАЛ</div>
          <div style={{ display: "flex",  color: accent, fontSize: 22, fontWeight: 800, marginTop: 4 }}>{fmt(input.target)} · {input.potentialPct.toFixed(2)}%</div>
        </div>
      </div>
      <div style={{ position: "relative", display: "flex", marginTop: 16, height: 420, background: "#0b1726", border: "1px solid #23364b", borderRadius: 12, overflow: "hidden" }}>
        <div style={{ display: "flex", position: "absolute", left: 0, top: 0, width: 1110, height: plotHeight }}>
          {[0, 1, 2, 3, 4].map(i => <div key={i} style={{ display: "flex", position: "absolute", left: plotLeft, top: i * (plotHeight / 4), width: plotWidth, borderTop: "1px solid #1b2b3d" }} />)}
          {line(input.level, "#f5c451", input.type === "LOW" ? "ПОДДЕРЖКА" : "СОПРОТИВЛЕНИЕ", y(input.level) - plotTop)}
          {line(input.target, accent, "ЦЕЛЬ", y(input.target) - plotTop, true)}
          {line(input.price, "#8ca5c3", "ЦЕНА", y(input.price) - plotTop, true)}
          {candleNodes}
        </div>
        <div style={{ position: "absolute", left: plotLeft + pivotIndex * step - 44, top: 394, display: "flex", color: "#f5c451", fontSize: 12, fontWeight: 800, whiteSpace: "nowrap" }}>ПИВОТ {pivotLabel}</div>
        <div style={{ position: "absolute", left: plotLeft + (pivotIndex + 1) * step - 44, top: 410, display: "flex", color: "#8ca5c3", fontSize: 12, fontWeight: 800, whiteSpace: "nowrap" }}>ПОДТВЕРЖДЕНИЕ {confirmationLabel}</div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, color: "#8297b0", fontSize: 13 }}>
        <div>BINANCE USDⓈ-M · OHLC · время свечей МСК</div>
        <div>Жёлтая свеча — экстремум · следующая — подтверждение</div>
      </div>
    </div>,
    { width: 1200, height: 675 }
  ).arrayBuffer());
}
