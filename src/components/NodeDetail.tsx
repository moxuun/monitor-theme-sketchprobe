import { useMemo, useState, type ReactNode } from "react"

import type { Node } from "@/lib/api"
import { cx } from "@/lib/cx"
import { ago, loadColor, statusOf } from "@/lib/derive"
import {
  FOREVER,
  axisBytes,
  baseOf,
  bytes,
  cpuName,
  cycle,
  daysUntil,
  money,
  monthUsage,
  osName,
  pair,
  percent,
  rate,
  uptime,
  windows,
} from "@/lib/format"
import { useHistory, type HistorySeries, type MetricRow } from "@/lib/history"
import { Badge } from "@/components/Badge"
import { LatencyChart, ResourceChart, type ProbeSeries } from "@/components/Chart"
import { Flag } from "@/components/Flag"
import { Icon, type IconName } from "@/components/Icon"
import { Meter } from "@/components/Meter"
import { OsIcon } from "@/components/OsIcon"
import { SketchBox, SketchRing } from "@/sketch/Sketch"

// Nord colored-pencil strokes for multi-probe latency lines: frost blue, aurora
// green, coral red, plum, and ochre gold, backed by distinct dash patterns when
// more than three probes share a chart.
const PROBE_PALETTE: readonly { color: string; dash?: string }[] = [
  { color: "var(--accent)" },
  { color: "var(--ok)" },
  { color: "var(--coral)" },
  { color: "var(--plum)", dash: "6 3" },
  { color: "var(--warn)", dash: "3 3" },
]

/**
 * Whether any bucket in the window carries a field.
 *
 * The four fields below arrived in hub 1.4.1, and a theme is loaded by whatever
 * hub the operator runs: on an older one they are simply absent from every row,
 * and a panel of empty axes says less than no panel at all. `undefined` is the
 * test rather than falsiness, so a genuine run of zeroes -- a machine with no
 * TCP connections -- still counts as data.
 */
function has(rows: MetricRow[] | null, pick: (r: MetricRow) => number | undefined): boolean {
  return rows === null || rows.some((r) => pick(r) !== undefined)
}

/** One entry of a chart's key: the pen it is drawn in, and what it is. */
function Key({ color, label, value }: { color: string; label: string; value?: string }) {
  return (
    <span className="chart-key">
      <i style={{ background: color }} />
      {label}
      {value ? ` ${value}` : ""}
    </span>
  )
}

function Fact({
  label,
  children,
  hand,
  title,
}: {
  label: ReactNode
  children: ReactNode
  hand?: boolean
  title?: string
}) {
  return (
    <div className="fact">
      <span className="fact-key">{label}</span>
      <span
        className={cx("fact-value", hand && "hand")}
        title={title ?? (typeof children === "string" ? children : undefined)}
      >
        {children}
      </span>
    </div>
  )
}

function Panel({
  title,
  icon,
  now,
  children,
}: {
  title: string
  icon?: IconName
  now: ReactNode
  children: ReactNode
}) {
  return (
    <SketchBox className="panel" seedKey={`panel-${title}`} radius={10}>
      <div className="panel-head">
        <span className="panel-title with-icon">
          {icon ? <Icon name={icon} size={14} /> : null}
          {title}
        </span>
        <span className="panel-now">{now}</span>
      </div>
      {children}
    </SketchBox>
  )
}

export function NodeDetail({ node, historyDays }: { node: Node; historyDays: number }) {
  const offered = useMemo(() => windows(historyDays), [historyDays])
  const defaultHours = offered[Math.min(1, offered.length - 1)].hours
  const [view, setView] = useState<HistorySeries>("metrics")
  const [picked, setPicked] = useState<{ metrics: number; ping: number }>({
    metrics: defaultHours,
    ping: defaultHours,
  })
  const hours = picked[view]
  const [smooth, setSmooth] = useState(false)
  const [hiddenProbes, setHiddenProbes] = useState<number[]>([])
  const { data, error, retry } = useHistory(node.id, hours, view)

  const rows = data ? data.metrics : null
  const m = node.metrics
  const status = statusOf(node)
  const days = node.expires_in ?? daysUntil(node.expires_at)
  const used = monthUsage(node)
  const base = baseOf(node)
  const trafficPct = percent(used, node.traffic_limit)
  const swapCap = (rows ?? []).reduce((top, r) => Math.max(top, r.swap_used ?? 0), node.swap_total)

  const probes = useMemo<ProbeSeries[]>(() => {
    if (!data) return []
    const ids = [...new Set(data.ping.map((p) => p.task_id))]
    return ids
      .map((id, idx) => {
        const points = data.ping.filter((p) => p.task_id === id).sort((a, b) => a.ts - b.ts)
        const style = PROBE_PALETTE[idx % PROBE_PALETTE.length]
        return {
          id,
          name: data.probes[String(id)] ?? `探测 ${id}`,
          color: style.color,
          dash: style.dash,
          points,
          loss: data.loss[String(id)] ?? 0,
        }
      })
      .filter((s) => s.points.length > 0)
  }, [data])

  const visibleProbes = useMemo(
    () => probes.filter((p) => !hiddenProbes.includes(p.id)),
    [probes, hiddenProbes],
  )

  return (
    <div className="stack">
      <SketchBox className="detail-head" seedKey={`head-${node.id}`} radius={12}>
        <div className="detail-title">
          <Flag country={node.country} className="detail-flag" />
          <div>
            <div className="detail-name-row">
              <h1>{node.name}</h1>
            </div>
            <div className="row tiny muted">
              {node.group ? (
                <>
                  <span>{node.group}</span>
                  <span>·</span>
                </>
              ) : null}
              <span className="with-icon">
                {node.os ? <OsIcon os={node.os} variant="inline" size={16} /> : null}
                {node.os ? osName(node.os) : "未上报系统信息"}
              </span>
            </div>
          </div>
        </div>
        <div className="row">
          <Badge tone={status.tone} dot={status.dot}>
            {status.mark ? <Icon name={status.mark} size={12} /> : null}
            {status.text}
          </Badge>
          {m ? <Badge tone="off">已运行 {uptime(m.uptime)}</Badge> : null}
        </div>
      </SketchBox>

      {node.public_remark ? (
        <SketchBox className="notice" seedKey={`remark-${node.id}`} dashed stroke="var(--rule)" strokeWidth={1.2}>
          <Icon name="comment" size={15} className="mark-inline" />
          {node.public_remark}
        </SketchBox>
      ) : null}

      {m ? (
        <SketchBox className="tile" seedKey={`load-${node.id}`} radius={10}>
          <div className="card-meters">
            <Meter name="CPU" pct={m.cpu} color={loadColor(m.cpu)} label={`${m.cpu.toFixed(0)}%`} seedKey={`${node.id}-cpu`} />
            <Meter
              name="内存"
              pct={percent(m.mem_used, m.mem_total)}
              color={loadColor(percent(m.mem_used, m.mem_total))}
              label={pair(m.mem_used, m.mem_total)}
              seedKey={`${node.id}-mem`}
            />
            <Meter
              name="磁盘"
              pct={percent(m.disk_used, m.disk_total)}
              color={loadColor(percent(m.disk_used, m.disk_total))}
              label={pair(m.disk_used, m.disk_total)}
              seedKey={`${node.id}-disk`}
            />
            {node.traffic_limit > 0 ? (
              <Meter
                name="流量"
                pct={trafficPct}
                color={loadColor(trafficPct, "var(--plum)")}
                label={pair(used, node.traffic_limit, base)}
                seedKey={`${node.id}-traffic`}
              />
            ) : null}
          </div>
        </SketchBox>
      ) : null}

      <SketchBox className="facts" seedKey={`facts-${node.id}`} radius={10}>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="terminal" size={13} />
              内核
            </span>
          }
        >
          {node.kernel || "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="layers" size={13} />
              架构
            </span>
          }
        >
          {[node.arch, node.virt && node.virt !== "none" ? node.virt : ""].filter(Boolean).join(" · ") || "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="chip" size={13} />
              处理器
            </span>
          }
          hand
        >
          {node.cpu_name
            ? `${cpuName(node.cpu_name)} · ${node.cpu_cores} 核`
            : node.cpu_cores > 0
              ? `${node.cpu_cores} 核`
              : "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="ram" size={13} />
              内存
            </span>
          }
        >
          {node.mem_total ? bytes(node.mem_total) : "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="disk" size={13} />
              磁盘
            </span>
          }
        >
          {node.disk_total ? bytes(node.disk_total) : "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="probe" size={13} />
              探针
            </span>
          }
        >
          {node.agent_version || "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="clock" size={13} />
              最后上报
            </span>
          }
        >
          {node.online ? "刚刚" : node.last_seen_ago ? `${ago(node.last_seen_ago)}前` : "—"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="network" size={13} />
              今日流量
            </span>
          }
          title={`下行 ${bytes(node.day_rx, undefined, base)} · 上行 ${bytes(node.day_tx, undefined, base)}`}
        >
          {`↓ ${bytes(node.day_rx, undefined, base)} ↑ ${bytes(node.day_tx, undefined, base)}`}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="quota" size={13} />
              本月流量
            </span>
          }
        >
          {node.traffic_limit > 0
            ? pair(used, node.traffic_limit, base)
            : `${bytes(used, undefined, base)} / ${FOREVER}`}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="sum" size={13} />
              累计流量
            </span>
          }
          title={`下行 ${bytes(node.total_rx, undefined, base)} · 上行 ${bytes(node.total_tx, undefined, base)}`}
        >
          {bytes(node.total_rx + node.total_tx, undefined, base)}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="tag" size={13} />
              计费
            </span>
          }
        >
          {node.price > 0 ? `${money(node.price, node.currency || "CNY")} / ${cycle(node.billing_cycle)}` : "免费"}
        </Fact>
        <Fact
          label={
            <span className="with-icon">
              <Icon name="calendar" size={13} />
              到期
            </span>
          }
        >
          {days === null || days === undefined
            ? FOREVER
            : days < 0
              ? `已过期 ${-days} 天`
              : node.expires_at
                ? `${node.expires_at} · 剩 ${days} 天`
                : `剩 ${days} 天`}
        </Fact>
      </SketchBox>

      <div className="history-bar">
        <div className="tabs" role="group" aria-label="历史视图">
          {(
            [
              ["metrics", "资源走势"],
              ["ping", "网络延迟"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className="tab"
              type="button"
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {view === key ? <SketchRing seedKey={`view-${key}`}>{label}</SketchRing> : label}
            </button>
          ))}
        </div>
        <span className="history-sep" aria-hidden="true" />
        <div className="tabs" role="group" aria-label="时间范围">
          {offered.map((w) => (
            <button
              key={w.hours}
              className="tab"
              type="button"
              aria-pressed={w.hours === hours}
              onClick={() => setPicked((prev) => ({ ...prev, [view]: w.hours }))}
            >
              {w.hours === hours ? <SketchRing seedKey={`win-${w.hours}`}>{w.label}</SketchRing> : w.label}
            </button>
          ))}
        </div>
        {view === "ping" ? (
          <label className="sketch-check">
            <input type="checkbox" checked={smooth} onChange={(e) => setSmooth(e.target.checked)} />
            <span>削峰</span>
          </label>
        ) : null}
        <span className="spacer" />
        <span className="tiny muted">历史保留 {historyDays} 天</span>
      </div>

      {error ? (
        <SketchBox className="notice" seedKey="detail-error">
          <span className="error">
            <Icon name="alert" size={14} /> 读取历史数据失败：{error}
          </span>
          <button className="nav-item" type="button" onClick={retry}>
            重试
          </button>
        </SketchBox>
      ) : null}

      {view === "ping" ? (
        <Panel
          title="网络延迟"
          icon="probe"
          now={
            probes.length > 0 ? (
              <span className="tiny muted">{smooth ? "已启用削峰过滤" : "悬停查看时刻与丢包"}</span>
            ) : (
              "—"
            )
          }
        >
          {!data ? (
            <div className="chart-empty">正在读取延迟记录…</div>
          ) : probes.length === 0 ? (
            <div className="chart-empty">这段时间没有延迟数据</div>
          ) : (
            <>
              {visibleProbes.length === 0 ? (
                <div className="chart-empty">没有选中任何探测线路</div>
              ) : (
                <LatencyChart probes={visibleProbes} hours={hours} smooth={smooth} height={240} />
              )}
              <div className="probe-chips" role="group" aria-label="探测线路">
                {probes.map((p) => {
                  const active = !hiddenProbes.includes(p.id)
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="probe-chip"
                      aria-pressed={active}
                      onClick={() =>
                        setHiddenProbes((prev) => (active ? [...prev, p.id] : prev.filter((id) => id !== p.id)))
                      }
                    >
                      <i style={{ background: p.color }} />
                      <span>{p.name}</span>
                      {p.loss > 0 ? (
                        <span className="probe-loss">
                          丢 {p.loss < 1 ? "<1" : Math.round(p.loss)}%
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </Panel>
      ) : (
        <div className="panels">
          <Panel title="CPU 使用率" icon="gauge" now={m ? `${m.cpu.toFixed(1)}%` : "—"}>
            <ResourceChart
              rows={rows ?? []}
              hours={hours}
              axis={{ kind: "linear", unit: "percent", floor: 20, cap: 100 }}
              format={(v) => `${v.toFixed(0)}%`}
              readoutFormat={(v) => `${v.toFixed(1)}%`}
              series={[{ label: "CPU", pick: (r) => r.cpu, peak: (r) => r.cpu_max, color: "var(--accent)", fill: true }]}
            />
          </Panel>
          <Panel title="内存占用" icon="ram" now={m ? pair(m.mem_used, m.mem_total) : "—"}>
            <ResourceChart
              rows={rows ?? []}
              hours={hours}
              axis={{ kind: "linear", unit: "bytes", floor: node.mem_total * 0.15, cap: node.mem_total }}
              format={axisBytes}
              readoutFormat={(v) => bytes(v)}
              series={[{ label: "内存", pick: (r) => r.mem_used, color: "var(--plum)", fill: true }]}
            />
          </Panel>
          <Panel title="磁盘占用" icon="disk" now={m ? pair(m.disk_used, m.disk_total) : "—"}>
            <ResourceChart
              rows={rows ?? []}
              hours={hours}
              axis={{ kind: "linear", unit: "bytes", floor: node.disk_total * 0.15, cap: node.disk_total }}
              format={axisBytes}
              readoutFormat={(v) => bytes(v)}
              series={[{ label: "磁盘", pick: (r) => r.disk_used, color: "var(--ok)", fill: true }]}
            />
          </Panel>
          {has(rows, (r) => r.swap_used) && (rows === null || swapCap > 0) ? (
            <Panel
              title="交换分区"
              icon="ram"
              now={m ? (m.swap_total > 0 ? pair(m.swap_used, m.swap_total) : "未启用") : "—"}
            >
              <ResourceChart
                rows={rows ?? []}
                hours={hours}
                axis={{ kind: "linear", unit: "bytes", floor: swapCap * 0.15, cap: swapCap }}
                format={axisBytes}
                readoutFormat={(v) => bytes(v)}
                series={[{ label: "Swap", pick: (r) => r.swap_used, color: "var(--warn)", fill: true }]}
              />
            </Panel>
          ) : null}
          <Panel
            title="网络速率"
            icon="network"
            now={
              <>
                <Key color="var(--accent)" label="↓" value={m ? rate(m.net_rx) : "—"} />
                <Key color="var(--plum)" label="↑" value={m ? rate(m.net_tx) : "—"} />
              </>
            }
          >
            <ResourceChart
              rows={rows ?? []}
              hours={hours}
              axis={{ kind: "log" }}
              format={axisBytes}
              readoutFormat={rate}
              series={[
                { label: "↓", pick: (r) => r.net_rx, peak: (r) => r.net_rx_max, peakBand: true, color: "var(--accent)" },
                { label: "↑", pick: (r) => r.net_tx, peak: (r) => r.net_tx_max, peakBand: true, color: "var(--plum)" },
              ]}
            />
          </Panel>
          {has(rows, (r) => r.tcp) || has(rows, (r) => r.udp) ? (
            <Panel
              title="连接数"
              icon="server"
              now={
                <>
                  <Key color="var(--accent)" label="TCP" value={m ? String(m.tcp) : "—"} />
                  <Key color="var(--ok)" label="UDP" value={m ? String(m.udp) : "—"} />
                </>
              }
            >
              <ResourceChart
                rows={rows ?? []}
                hours={hours}
                axis={{ kind: "linear", unit: "count" }}
                format={(v) => v.toFixed(0)}
                series={[
                  { label: "TCP", pick: (r) => r.tcp, color: "var(--accent)" },
                  { label: "UDP", pick: (r) => r.udp, color: "var(--ok)" },
                ]}
              />
            </Panel>
          ) : null}
          {has(rows, (r) => r.procs) ? (
            <Panel title="进程数" icon="chip" now={m ? String(m.procs) : "—"}>
              <ResourceChart
                rows={rows ?? []}
                hours={hours}
                axis={{ kind: "linear", unit: "count" }}
                format={(v) => v.toFixed(0)}
                series={[{ label: "进程", pick: (r) => r.procs, color: "var(--warn)", fill: true }]}
              />
            </Panel>
          ) : null}
        </div>
      )}
    </div>
  )
}
