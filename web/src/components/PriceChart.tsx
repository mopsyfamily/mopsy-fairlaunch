"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PricePoint } from "@/lib/history";
import { fmtNum } from "@/lib/mopsy";
import { Segmented } from "./ui";

type Range = "all" | "24h" | "1h";
const H = 280;
const PAD = { l: 8, r: 64, t: 16, b: 28 };

const when = (t: number) =>
  new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Price over time, drawn from real points only (opening price, each swap, current price). Step line: price holds between trades. */
export function PriceChart({ points, quote, loading, error }: { points: PricePoint[]; quote?: string; loading: boolean; error?: Error | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [range, setRange] = useState<Range>("all");
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = useMemo(() => {
    if (range === "all" || points.length === 0) return points;
    const end = points[points.length - 1].t;
    const from = end - (range === "24h" ? 86_400 : 3_600);
    const inside = points.filter((p) => p.t >= from);
    const before = [...points].reverse().find((p) => p.t < from);
    // carry the last price before the window in, so the line starts where the market actually was
    return before ? [{ ...before, t: from, kind: "open" as const }, ...inside] : inside;
  }, [points, range]);

  const swaps = points.filter((p) => p.kind === "swap").length;
  const geo = useMemo(() => {
    if (shown.length < 2) return null;
    const t0 = shown[0].t;
    const t1 = shown[shown.length - 1].t || t0 + 1;
    const ps = shown.map((p) => p.price);
    let lo = Math.min(...ps);
    let hi = Math.max(...ps);
    if (hi === lo) {
      hi *= 1.05;
      lo *= 0.95;
    }
    const pad = (hi - lo) * 0.12;
    lo -= pad;
    hi += pad;
    const ticks = [0, 0.5, 1].map((f) => lo + (hi - lo) * (1 - f));
    // Right gutter sized to the longest axis label (11px tabular figures ~6.7px each), so tiny prices like
    // 0.00000001002 never spill past the chart on a phone.
    const r = Math.max(PAD.r, 16 + Math.max(...ticks.map((v) => fmtNum(v, 4).length)) * 6.7);
    const x = (t: number) => PAD.l + ((t - t0) / Math.max(1, t1 - t0)) * (w - PAD.l - r);
    const y = (p: number) => PAD.t + (1 - (p - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    let d = `M${x(shown[0].t)},${y(shown[0].price)}`;
    for (let i = 1; i < shown.length; i++) d += `H${x(shown[i].t)}V${y(shown[i].price)}`;
    const area = `${d}V${H - PAD.b}H${x(shown[0].t)}Z`;
    return { x, y, d, area, ticks, t0, t1, r };
  }, [shown, w]);

  const first = shown[0]?.price;
  const last = shown[shown.length - 1]?.price;
  const change = first && last ? (last / first - 1) * 100 : undefined;
  const hp = hover !== null ? shown[hover] : undefined;

  const pick = (clientX: number) => {
    if (!geo || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const px = clientX - r.left;
    let best = 0;
    let bd = Infinity;
    shown.forEach((p, i) => {
      const dd = Math.abs(geo.x(p.t) - px);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    setHover(best);
  };

  return (
    <section className="glass rounded-[28px] p-5 sm:p-7" aria-labelledby="chart-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="chart-title" className="label">
            Price, {quote ?? "quote"} per token
          </h2>
          <p className="num mt-2 text-[28px] leading-none">
            {hp ? fmtNum(hp.price, 6) : last !== undefined ? fmtNum(last, 6) : "—"}
            {!hp && change !== undefined && Number.isFinite(change) && (
              <span className={`ml-3 text-[14px] ${change >= 0 ? "text-up" : "text-down"}`}>
                {change >= 0 ? "up" : "down"} {Math.abs(change).toFixed(2)}%
              </span>
            )}
          </p>
          <p className="mt-1.5 min-h-[1.2em] text-[12.5px] text-text-3">
            {hp
              ? `${hp.kind === "swap" ? `${hp.side === "buy" ? "Buy" : "Sell"} of ${fmtNum(hp.volume ?? 0, 4)} ${quote}` : hp.kind === "open" ? "Opening price" : "Now"} · ≈ ${when(hp.t)}`
              : `${swaps} trade${swaps === 1 ? "" : "s"} since launch${range !== "all" ? ` · showing the last ${range}` : ""}`}
          </p>
        </div>
        <Segmented
          label="Chart range"
          value={range}
          onChange={(v) => {
            setRange(v);
            setHover(null);
          }}
          options={[
            { value: "1h", label: "1H" },
            { value: "24h", label: "24H" },
            { value: "all", label: "All" },
          ]}
        />
      </div>

      <div ref={box} className="relative mt-5" style={{ height: H }}>
        {loading ? (
          <div className="grid h-full place-items-center text-[13px] text-text-3">Reading trades from Elysium…</div>
        ) : error ? (
          <div className="grid h-full place-items-center px-6 text-center text-[13px] text-down">
            Trade history could not be read: {error.message.split("\n")[0]}
          </div>
        ) : !geo ? (
          <div className="grid h-full place-items-center px-6 text-center text-[13.5px] text-text-3">
            Not enough points to draw yet. The line starts with the opening price and grows with every trade.
          </div>
        ) : (
          <svg
            width={w}
            height={H}
            role="img"
            aria-label={`Price chart, ${shown.length} points, from ${fmtNum(first!, 6)} to ${fmtNum(last!, 6)} ${quote}`}
            tabIndex={0}
            className="block touch-none select-none rounded-xl"
            onPointerMove={(e) => pick(e.clientX)}
            onPointerLeave={() => setHover(null)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? shown.length) - 1));
              if (e.key === "ArrowRight") setHover((h) => Math.min(shown.length - 1, (h ?? -1) + 1));
              if (e.key === "Escape") setHover(null);
            }}
          >
            <defs>
              <linearGradient id="price-area-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgb(208 138 90 / 0.22)" />
                <stop offset="100%" stopColor="rgb(208 138 90 / 0)" />
              </linearGradient>
            </defs>
            {geo.ticks.map((v, i) => (
              <g key={i}>
                <line x1={PAD.l} x2={w - geo.r} y1={geo.y(v)} y2={geo.y(v)} stroke="rgb(255 255 255 / 0.06)" />
                <text x={w - geo.r + 10} y={geo.y(v) + 4} className="num" fontSize="11" fill="#8a847c">
                  {fmtNum(v, 4)}
                </text>
              </g>
            ))}
            <path d={geo.area} fill="url(#price-area-grad)" />
            <path d={geo.d} fill="none" stroke="#d08a5a" strokeWidth="1.6" strokeLinejoin="round" />
            {shown
              .filter((p) => p.kind === "swap")
              .map((p, i) => (
                <circle key={i} cx={geo.x(p.t)} cy={geo.y(p.price)} r="2" fill={p.side === "buy" ? "#9cc8a4" : "#e59a87"} />
              ))}
            <text x={PAD.l} y={H - 8} fontSize="11" fill="#8a847c">
              ≈ {when(geo.t0)}
            </text>
            <text x={w - geo.r} y={H - 8} fontSize="11" fill="#8a847c" textAnchor="end">
              ≈ {when(geo.t1)}
            </text>
            {hp && (
              <g>
                <line x1={geo.x(hp.t)} x2={geo.x(hp.t)} y1={PAD.t} y2={H - PAD.b} stroke="rgb(255 255 255 / 0.25)" strokeDasharray="3 3" />
                <circle cx={geo.x(hp.t)} cy={geo.y(hp.price)} r="4.5" fill="#050506" stroke="#efe9e1" strokeWidth="1.5" />
              </g>
            )}
          </svg>
        )}
        {geo && hp && (
          <div
            aria-hidden="true"
            className="glass glass-strong pointer-events-none absolute top-2 z-10 rounded-xl px-3 py-2 text-[11.5px] shadow-lg"
            style={
              geo.x(hp.t) > w * 0.62
                ? { right: Math.max(8, w - geo.x(hp.t) + 12) }
                : { left: Math.max(8, geo.x(hp.t) + 12) }
            }
          >
            <p className="num font-medium text-text">
              {fmtNum(hp.price, 6)} {quote}
            </p>
            <p className="text-text-3">
              {hp.kind === "swap" ? (hp.side === "buy" ? "Buy" : "Sell") : hp.kind === "open" ? "Opening" : "Now"} · {when(hp.t)}
            </p>
          </div>
        )}
      </div>
      <p className="mt-3 text-[11.5px] text-text-3">
        Buys in green, sells in red. Times are approximate, derived from block numbers. Arrow keys step through trades.
      </p>
    </section>
  );
}
