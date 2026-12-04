import { memo, useEffect, useMemo, useRef, useState } from "react"

import {
  RATE_FLOOR,
  axisTop,
  byteTop,
  countTop,
  despike,
  despikeWindow,
  quarters,
  rateAxis,
  tickClock,
  timeTicks,
} from "@/lib/format"
import type { MetricRow, PingRow } from "@/lib/history"
import { generator, pathStyle, toPaths } from "@/sketch/core"
import { axes, gridLine } from "@/sketch/shapes"
import { useBoxSize, usePenFactor, useSketchSeed } from "@/sketch/Sketch"

/**
 * `percent` snaps to decimal decades, which is right for a utilisation axis and
 * wrong for bytes -- see `byteTop`.
 */
export type Axis =
  | { kind: "linear"; unit: "percent" | "bytes"; floor: number; cap: number }
  | { kind: "linear"; unit: "count" }
  | { kind: "log" }

export type Series = {
  label?: string
  pick: (row: MetricRow) => number | undefined
  /** Optional bucket peak (such as `net_rx_max`) for hover readout and optional band shading. */
  peak?: (row: MetricRow) => number | undefined
  /** Draw the mean-to-peak band and dashed peak ceiling (used for log network rates). */
  peakBand?: boolean
  color: string
  /** Shade the area beneath this line. Only one series per chart should. */
  fill?: boolean
}

export type ProbeSeries = {
  id: number
  name: string
  color: string
  dash?: string
  points: PingRow[]
  loss: number
}

type Scale = {
  ticks: number[]
  /** A value to a y coordinate inside the plot area, measured from its top. */
  y: (v: number) => number
}

function linearScale(top: number, height: number): Scale {
  const safe = top > 0 ? top : 1
  return { ticks: quarters(top), y: (v) => height - (Math.min(Math.max(0, v), safe) / safe) * height }
}

function logScale(domain: [number, number], ticks: number[], height: number): Scale {
  const [lo, hi] = domain
  const span = Math.log(hi) - Math.log(lo)
  return { ticks, y: (v) => height - ((Math.log(Math.min(hi, Math.max(lo, v))) - Math.log(lo)) / span) * height }
}

const MS_STEPS = [1, 2, 5, 10, 15, 20, 25, 50, 75, 100, 150, 200, 250, 500, 1000]

/**
 * Scale for round-trip latency in ms. Anchors at zero when values reach down
 * near it, and frames the active band on integer steps when a route sits high
 * (e.g. 155-185 ms across an ocean) so wobbles are not flattened against zero.
 */
function msScale(minVal: number, maxVal: number, height: number): Scale {
  const hi = Math.max(maxVal, minVal + 4, 4)
  if (minVal < hi * 0.4) {
    const top = countTop(hi)
    return linearScale(top, height)
  }
  const rawSpan = Math.max(4, (hi - minVal) * 1.25)
  const step = MS_STEPS.find((s) => s * 4 >= rawSpan) ?? Math.ceil(rawSpan / 400) * 100
  const bottom = Math.max(0, Math.floor((minVal - step * 0.25) / step) * step)
  const top = bottom + step * 4
  const ticks = [0, 1, 2, 3, 4].map((i) => bottom + step * i)
  return {
    ticks,
    y: (v) => height - ((Math.min(top, Math.max(bottom, v)) - bottom) / (top - bottom)) * height,
  }
}

const PAD = { left: 58, right: 10, top: 10, bottom: 20 }

/**
 * Advance width of one character of the chart's 10 px monospace tick label.
 */
const CHAR_W = 6.2

const READOUT_TIME = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
})

function buildXTicks(from: number, to: number, iw: number, hours: number, x: (ms: number) => number) {
  const candidates = timeTicks(from, to, Math.max(2, Math.min(6, Math.floor(iw / 72))))
  const clock = tickClock(candidates, hours)
  const xTicks: number[] = []
  for (const t of candidates) {
    const prev = xTicks[xTicks.length - 1]
    if (prev !== undefined) {
      const prevWidth = clock(prev).length * CHAR_W
      const prevRight = x(prev) + (xTicks.length === 1 ? prevWidth : prevWidth / 2)
      if (x(t) - clock(t).length * CHAR_W - prevRight < 4) continue
    }
    xTicks.push(t)
  }
  return { xTicks, clock }
}

function nearestByTs<T extends { ts: number }>(rows: T[], targetSec: number): number {
  let lo = 0
  let hi = rows.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].ts < targetSec) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(rows[lo - 1].ts - targetSec) <= Math.abs(rows[lo].ts - targetSec)) {
    return lo - 1
  }
  return lo
}

function axisEqual(a: Axis, b: Axis): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === "log" && b.kind === "log") return true
  if (a.kind === "linear" && b.kind === "linear") {
    if (a.unit !== b.unit) return false
    if (a.unit === "count" && b.unit === "count") return true
    if (a.unit !== "count" && b.unit !== "count") return a.floor === b.floor && a.cap === b.cap
  }
  return false
}

const finite = (v: number | undefined | null): v is number =>
  v !== undefined && v !== null && Number.isFinite(v)

/**
 * One resource over time, drawn as an instrument reading on hand-drawn axes.
 *
 * The split is the whole point of the theme: the axes and gridlines are rough.js
 * shapes, because they are structure, and the series are plain SVG paths,
 * because they are data. Memoised on data and geometry so the live push every
 * two seconds updates panel header figures without re-rendering the charts.
 */
export const ResourceChart = memo(
  function ResourceChart({
    rows,
    series,
    axis,
    format,
    readoutFormat,
    hours,
    height = 220,
  }: {
    rows: MetricRow[]
    series: Series[]
    axis: Axis
    format: (v: number) => string
    readoutFormat?: (v: number) => string
    /** The window the rows cover, which decides the time format on the axis. */
    hours: number
    height?: number
  }) {
    const [ref, [w, h]] = useBoxSize<HTMLDivElement>()
    const factor = usePenFactor()
    const seed = useSketchSeed()
    const [hoverIdx, setHoverIdx] = useState<number | null>(null)

    useEffect(() => setHoverIdx(null), [rows, hours])

    const latest = useRef({ series, format, readoutFormat })
    latest.current = { series, format, readoutFormat }
    const kind = axis.kind
    const unit = axis.kind === "linear" ? axis.unit : "bytes"
    const floor = axis.kind === "linear" && axis.unit !== "count" ? axis.floor : 0
    const cap = axis.kind === "linear" && axis.unit !== "count" ? axis.cap : 0

    const plot = useMemo(() => {
      const iw = w - PAD.left - PAD.right
      const ih = h - PAD.top - PAD.bottom
      if (iw <= 12 || ih <= 12 || rows.length < 1) return null

      const values: number[] = []
      for (const s of latest.current.series) {
        for (const r of rows) {
          const v = s.pick(r)
          if (finite(v)) values.push(v)
          if (s.peakBand) {
            const pk = s.peak?.(r)
            if (finite(pk)) values.push(pk)
          }
        }
      }
      if (!values.length) return null

      const scale: Scale =
        kind === "log"
          ? (() => {
              const { domain, ticks } = rateAxis(Math.max(1, Math.min(...values)), Math.max(...values))
              return logScale(domain, ticks, ih)
            })()
          : linearScale(
              unit === "count"
                ? countTop(Math.max(...values))
                : (unit === "bytes" ? byteTop : axisTop)(Math.max(...values), floor, cap),
              ih,
            )

      const from = rows[0].ts * 1000
      const to = rows[rows.length - 1].ts * 1000
      const span = Math.max(1, to - from)
      const lone = rows.length === 1
      const x = (ms: number) => (lone ? iw / 2 : ((ms - from) / span) * iw)

      const gaps = rows.slice(1).map((r, i) => r.ts - rows[i].ts).sort((a, b) => a - b)
      const usual = gaps[(gaps.length - 1) >> 1] ?? 0

      const lift = (v: number) => (kind === "log" ? Math.max(v, RATE_FLOOR) : v)

      const drawn = latest.current.series.map((s) => {
        const lines: string[] = []
        const areas: string[] = []
        const peakBands: string[] = []
        const peakEdges: string[] = []
        const dots: string[] = []
        let run: string[] = []
        let loRun: string[] = []
        let hiRun: string[] = []
        let hasPeak = false
        let first = 0
        let last = 0
        const flush = () => {
          if (run.length > 1) {
            lines.push(`M${run.join("L")}`)
            areas.push(`M${run[0]}L${run.slice(1).join("L")}L${last.toFixed(1)},${ih}L${first.toFixed(1)},${ih}Z`)
            if (hasPeak && hiRun.length === loRun.length) {
              peakEdges.push(`M${hiRun.join("L")}`)
              peakBands.push(`M${hiRun.join("L")}L${[...loRun].reverse().join("L")}Z`)
            }
          } else if (run.length === 1) {
            dots.push(run[0])
          }
          run = []
          loRun = []
          hiRun = []
          hasPeak = false
        }
        rows.forEach((r, i) => {
          const raw = s.pick(r)
          if (!finite(raw)) {
            flush()
            return
          }
          if (i > 0 && usual > 0 && r.ts - rows[i - 1].ts > 2 * usual) flush()
          const v = lift(raw)
          const px = x(r.ts * 1000)
          if (!run.length) first = px
          last = px
          const pt = `${px.toFixed(1)},${scale.y(v).toFixed(1)}`
          run.push(pt)
          if (s.peakBand && s.peak) {
            const pkRaw = s.peak(r)
            const pk = finite(pkRaw) ? Math.max(v, lift(pkRaw)) : v
            if (finite(pkRaw) && pkRaw > raw) hasPeak = true
            loRun.push(pt)
            hiRun.push(`${px.toFixed(1)},${scale.y(pk).toFixed(1)}`)
          }
        })
        flush()
        return { lines, areas, peakBands, peakEdges, dots }
      })

      const rough = [
        ...axes(generator, iw, ih, { factor, seed }),
        ...scale.ticks.map((t, i) => gridLine(generator, iw, scale.y(t), { factor, seed: seed + i * 7 })),
      ].flatMap(toPaths)

      const { xTicks, clock } = buildXTicks(from, to, iw, hours, x)

      return {
        iw,
        ih,
        from,
        span,
        lone,
        usual,
        scale,
        x,
        rough,
        drawn,
        yLabels: scale.ticks.map((t) => ({ t, y: scale.y(t) })),
        xLabels: xTicks.map((t) => ({ t, x: x(t) })),
        clock,
      }
    }, [rows, w, h, kind, unit, floor, cap, factor, seed, hours])

    const active = useMemo(() => {
      if (!plot || hoverIdx === null || hoverIdx < 0 || hoverIdx >= rows.length) return null
      const row = rows[hoverIdx]
      const px = plot.x(row.ts * 1000)
      const fmt = latest.current.readoutFormat ?? latest.current.format
      const points: { key: number; label?: string; color: string; cy: number; text: string }[] = []
      latest.current.series.forEach((s, idx) => {
        const raw = s.pick(row)
        if (!finite(raw)) return
        const drawnVal = kind === "log" ? Math.max(raw, RATE_FLOOR) : raw
        const pk = s.peak?.(row)
        const text = finite(pk) && pk > raw ? `${fmt(raw)} (峰 ${fmt(pk)})` : fmt(raw)
        points.push({ key: idx, label: s.label, color: s.color, cy: plot.scale.y(drawnVal), text })
      })
      if (!points.length) return null
      return {
        px,
        side: px > plot.iw / 2 ? ("left" as const) : ("right" as const),
        time: READOUT_TIME.format(row.ts * 1000),
        points,
      }
    }, [plot, hoverIdx, rows, kind])

    return (
      <div
        className="chart"
        ref={ref}
        style={{ height }}
        onPointerMove={(e) => {
          if (!plot || rows.length === 0) return
          const box = e.currentTarget.getBoundingClientRect()
          const relX = e.clientX - box.left - PAD.left
          if (relX < -6 || relX > plot.iw + 6) {
            setHoverIdx(null)
            return
          }
          if (plot.lone) {
            setHoverIdx(0)
            return
          }
          const clampedX = Math.max(0, Math.min(plot.iw, relX))
          const targetSec = (plot.from + (clampedX / plot.iw) * plot.span) / 1000
          const idx = nearestByTs(rows, targetSec)
          const px = plot.x(rows[idx].ts * 1000)
          const maxSnap = plot.usual > 0 ? Math.max(24, ((plot.usual * 2000) / plot.span) * plot.iw) : 36
          setHoverIdx(Math.abs(px - clampedX) <= maxSnap ? idx : null)
        }}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
          {plot ? (
            <>
              <g transform={`translate(${PAD.left} ${PAD.top})`}>
                {plot.rough.map((p, i) => (
                  <path key={i} d={p.d} style={pathStyle(p)} />
                ))}
                {plot.drawn.map((d, si) => (
                  <g key={si}>
                    {series[si]?.fill
                      ? d.areas.map((a, i) => <path key={`a${i}`} d={a} fill={series[si].color} opacity={0.13} />)
                      : null}
                    {d.peakBands.map((b, i) => (
                      <path key={`pb${i}`} d={b} fill={series[si]?.color} opacity={0.11} />
                    ))}
                    {d.peakEdges.map((pe, i) => (
                      <path
                        key={`pe${i}`}
                        d={pe}
                        fill="none"
                        stroke={series[si]?.color}
                        strokeWidth={1}
                        strokeDasharray="2 3"
                        opacity={0.75}
                      />
                    ))}
                    {d.lines.map((line, i) => (
                      <path
                        key={`l${i}`}
                        d={line}
                        fill="none"
                        stroke={series[si]?.color}
                        strokeWidth={1.7}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    ))}
                    {d.dots.map((p, i) => {
                      const [cx, cy] = p.split(",")
                      return <circle key={`d${i}`} cx={cx} cy={cy} r={1.8} fill={series[si]?.color} />
                    })}
                  </g>
                ))}
                {active ? (
                  <g className="chart-Active">
                    <line
                      x1={active.px}
                      y1={0}
                      x2={active.px}
                      y2={plot.ih}
                      stroke="var(--muted)"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    {active.points.map((pt) => (
                      <circle
                        key={pt.key}
                        cx={active.px}
                        cy={pt.cy}
                        r={3.2}
                        fill={pt.color}
                        stroke="var(--paper)"
                        strokeWidth={1.4}
                      />
                    ))}
                  </g>
                ) : null}
              </g>
              {plot.yLabels.map(({ t, y }, i) => (
                <text key={i} x={PAD.left - 7} y={PAD.top + y} textAnchor="end" dominantBaseline="middle">
                  {latest.current.format(t)}
                </text>
              ))}
              {plot.xLabels.map(({ t, x }, i) => (
                <text
                  key={i}
                  x={PAD.left + x}
                  y={h - 5}
                  textAnchor={i === 0 ? "start" : i === plot.xLabels.length - 1 ? "end" : "middle"}
                >
                  {plot.clock(t)}
                </text>
              ))}
            </>
          ) : null}
        </svg>
        {active ? (
          <div className="chart-readout" data-side={active.side}>
            <span className="chart-readout-time">{active.time}</span>
            {active.points.map((pt) => (
              <span key={pt.key} className="chart-readout-item">
                <i style={{ background: pt.color }} />
                {pt.label ? `${pt.label} ` : ""}
                {pt.text}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    )
  },
  (prev, next) =>
    prev.rows === next.rows &&
    prev.hours === next.hours &&
    prev.height === next.height &&
    axisEqual(prev.axis, next.axis) &&
    prev.series.length === next.series.length &&
    prev.series.every(
      (s, i) =>
        s.color === next.series[i]?.color &&
        s.fill === next.series[i]?.fill &&
        s.label === next.series[i]?.label &&
        Boolean(s.peak) === Boolean(next.series[i]?.peak) &&
        Boolean(s.peakBand) === Boolean(next.series[i]?.peakBand),
    ),
)

/**
 * Multi-probe round-trip latency history on hand-drawn axes, with optional
 * Hampel despiking, single-probe min/max smoke band, and hover loss readout.
 */
export const LatencyChart = memo(function LatencyChart({
  probes,
  hours,
  smooth,
  height = 240,
}: {
  probes: ProbeSeries[]
  hours: number
  smooth: boolean
  height?: number
}) {
  const [ref, [w, h]] = useBoxSize<HTMLDivElement>()
  const factor = usePenFactor()
  const seed = useSketchSeed("latency-chart")
  const [hoverTs, setHoverTs] = useState<number | null>(null)

  useEffect(() => setHoverTs(null), [probes, hours, smooth])

  const prepared = useMemo(() => {
    return probes.map((p) => {
      if (!smooth) {
        return {
          ...p,
          samples: p.points.map((pt) => ({
            ts: pt.ts,
            val: pt.latency,
            band: pt.band ?? (pt.latency === null ? null : ([pt.latency, pt.latency] as [number, number])),
            loss: pt.loss ?? 0,
          })),
        }
      }
      const win = despikeWindow(p.points)
      const mid = despike(p.points.map((pt) => pt.latency), win)
      const lo = despike(p.points.map((pt) => pt.band?.[0] ?? pt.latency), win)
      const hi = despike(p.points.map((pt) => pt.band?.[1] ?? pt.latency), win)
      return {
        ...p,
        samples: p.points.map((pt, i) => {
          const v = mid[i]
          const l = lo[i]
          const u = hi[i]
          const band: [number, number] | null =
            v === null || l === null || u === null ? null : [Math.min(l, u, v), Math.max(l, u, v)]
          return { ts: pt.ts, val: v, band, loss: pt.loss ?? 0 }
        }),
      }
    })
  }, [probes, smooth])

  const plot = useMemo(() => {
    const iw = w - PAD.left - PAD.right
    const ih = h - PAD.top - PAD.bottom
    if (iw <= 12 || ih <= 12 || prepared.length === 0) return null

    const singleBand = prepared.length === 1
    let minVal = Infinity
    let maxVal = -Infinity
    let minTs = Infinity
    let maxTs = -Infinity
    const stampSet = new Set<number>()

    for (const p of prepared) {
      for (const s of p.samples) {
        stampSet.add(s.ts)
        if (s.ts < minTs) minTs = s.ts
        if (s.ts > maxTs) maxTs = s.ts
        if (s.val !== null) {
          if (s.val < minVal) minVal = s.val
          if (s.val > maxVal) maxVal = s.val
          if (singleBand && s.band) {
            if (s.band[0] < minVal) minVal = s.band[0]
            if (s.band[1] > maxVal) maxVal = s.band[1]
          }
        }
      }
    }
    if (!Number.isFinite(minVal) || !Number.isFinite(minTs)) return null

    const stamps = [...stampSet].sort((a, b) => a - b).map((ts) => ({ ts }))
    const scale = msScale(minVal, maxVal, ih)
    const from = minTs * 1000
    const to = maxTs * 1000
    const span = Math.max(1, to - from)
    const lone = stamps.length === 1
    const x = (ms: number) => (lone ? iw / 2 : ((ms - from) / span) * iw)

    const drawn = prepared.map((p) => {
      const gaps = p.samples.slice(1).map((s, i) => s.ts - p.samples[i].ts).sort((a, b) => a - b)
      const usual = gaps[(gaps.length - 1) >> 1] ?? 0
      const lines: string[] = []
      const bands: string[] = []
      const dots: string[] = []
      let run: string[] = []
      let loRun: string[] = []
      let hiRun: string[] = []
      let hasSpan = false
      const flush = () => {
        if (run.length > 1) {
          lines.push(`M${run.join("L")}`)
          if (singleBand && hasSpan && loRun.length === hiRun.length) {
            bands.push(`M${hiRun.join("L")}L${[...loRun].reverse().join("L")}Z`)
          }
        } else if (run.length === 1) {
          dots.push(run[0])
        }
        run = []
        loRun = []
        hiRun = []
        hasSpan = false
      }
      p.samples.forEach((s, i) => {
        if (s.val === null) {
          flush()
          return
        }
        if (i > 0 && usual > 0 && s.ts - p.samples[i - 1].ts > 2.5 * usual) flush()
        const px = x(s.ts * 1000)
        run.push(`${px.toFixed(1)},${scale.y(s.val).toFixed(1)}`)
        if (singleBand && s.band) {
          if (s.band[1] > s.band[0]) hasSpan = true
          loRun.push(`${px.toFixed(1)},${scale.y(s.band[0]).toFixed(1)}`)
          hiRun.push(`${px.toFixed(1)},${scale.y(s.band[1]).toFixed(1)}`)
        }
      })
      flush()
      const byTs = new Map(p.samples.map((s) => [s.ts, s]))
      return { id: p.id, name: p.name, color: p.color, dash: p.dash, lines, bands, dots, byTs }
    })

    const rough = [
      ...axes(generator, iw, ih, { factor, seed }),
      ...scale.ticks.map((t, i) => gridLine(generator, iw, scale.y(t), { factor, seed: seed + i * 7 })),
    ].flatMap(toPaths)

    const { xTicks, clock } = buildXTicks(from, to, iw, hours, x)

    return {
      iw,
      ih,
      from,
      span,
      lone,
      stamps,
      scale,
      x,
      rough,
      drawn,
      yLabels: scale.ticks.map((t) => ({ t, y: scale.y(t) })),
      xLabels: xTicks.map((t) => ({ t, x: x(t) })),
      clock,
    }
  }, [prepared, w, h, factor, seed, hours])

  const active = useMemo(() => {
    if (!plot || hoverTs === null) return null
    const px = plot.x(hoverTs * 1000)
    const items: { id: number; name: string; color: string; dash?: string; cy: number | null; text: string }[] = []
    for (const d of plot.drawn) {
      const sample = d.byTs.get(hoverTs)
      if (!sample) continue
      if (sample.val === null) {
        items.push({ id: d.id, name: d.name, color: d.color, dash: d.dash, cy: null, text: "超时" })
      } else {
        const lossText = sample.loss > 0 ? ` · 丢 ${Math.round(sample.loss)}%` : ""
        items.push({
          id: d.id,
          name: d.name,
          color: d.color,
          dash: d.dash,
          cy: plot.scale.y(sample.val),
          text: `${Math.round(sample.val)} ms${lossText}`,
        })
      }
    }
    if (!items.length) return null
    return {
      px,
      side: px > plot.iw / 2 ? ("left" as const) : ("right" as const),
      time: READOUT_TIME.format(hoverTs * 1000),
      items,
    }
  }, [plot, hoverTs])

  return (
    <div
      className="chart"
      ref={ref}
      style={{ height }}
      onPointerMove={(e) => {
        if (!plot || plot.stamps.length === 0) return
        const box = e.currentTarget.getBoundingClientRect()
        const relX = e.clientX - box.left - PAD.left
        if (relX < -6 || relX > plot.iw + 6) {
          setHoverTs(null)
          return
        }
        if (plot.lone) {
          setHoverTs(plot.stamps[0].ts)
          return
        }
        const clampedX = Math.max(0, Math.min(plot.iw, relX))
        const targetSec = (plot.from + (clampedX / plot.iw) * plot.span) / 1000
        const idx = nearestByTs(plot.stamps, targetSec)
        const ts = plot.stamps[idx].ts
        setHoverTs(Math.abs(plot.x(ts * 1000) - clampedX) <= 36 ? ts : null)
      }}
      onPointerLeave={() => setHoverTs(null)}
    >
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        {plot ? (
          <>
            <g transform={`translate(${PAD.left} ${PAD.top})`}>
              {plot.rough.map((p, i) => (
                <path key={i} d={p.d} style={pathStyle(p)} />
              ))}
              {plot.drawn.map((d) => (
                <g key={d.id}>
                  {d.bands.map((b, i) => (
                    <path key={`b${i}`} d={b} fill={d.color} opacity={0.14} />
                  ))}
                  {d.lines.map((line, i) => (
                    <path
                      key={`l${i}`}
                      d={line}
                      fill="none"
                      stroke={d.color}
                      strokeWidth={1.65}
                      strokeDasharray={d.dash}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  ))}
                  {d.dots.map((p, i) => {
                    const [cx, cy] = p.split(",")
                    return <circle key={`d${i}`} cx={cx} cy={cy} r={1.8} fill={d.color} />
                  })}
                </g>
              ))}
              {active ? (
                <g>
                  <line
                    x1={active.px}
                    y1={0}
                    x2={active.px}
                    y2={plot.ih}
                    stroke="var(--muted)"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                  {active.items.map((it) =>
                    it.cy !== null ? (
                      <circle
                        key={it.id}
                        cx={active.px}
                        cy={it.cy}
                        r={3.2}
                        fill={it.color}
                        stroke="var(--paper)"
                        strokeWidth={1.4}
                      />
                    ) : null,
                  )}
                </g>
              ) : null}
            </g>
            {plot.yLabels.map(({ t, y }, i) => (
              <text key={i} x={PAD.left - 7} y={PAD.top + y} textAnchor="end" dominantBaseline="middle">
                {`${Math.round(t)} ms`}
              </text>
            ))}
            {plot.xLabels.map(({ t, x }, i) => (
              <text
                key={i}
                x={PAD.left + x}
                y={h - 5}
                textAnchor={i === 0 ? "start" : i === plot.xLabels.length - 1 ? "end" : "middle"}
              >
                {plot.clock(t)}
              </text>
            ))}
          </>
        ) : null}
      </svg>
      {active ? (
        <div className="chart-readout" data-side={active.side}>
          <span className="chart-readout-time">{active.time}</span>
          {active.items.map((it) => (
            <span key={it.id} className="chart-readout-item">
              <i style={{ background: it.color }} />
              {it.name} {it.text}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
})
