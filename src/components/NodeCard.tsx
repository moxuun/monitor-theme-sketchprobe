import { memo, useEffect, useRef, useState } from "react"

import type { Node } from "@/lib/api"
import { expiryOf, loadColor, statusOf } from "@/lib/derive"
import { baseOf, monthUsage, pair, percent, rate } from "@/lib/format"
import { Link } from "@/lib/route"
import type { LatencyResult } from "@/lib/latency"
import { Badge } from "@/components/Badge"
import { Flag } from "@/components/Flag"
import { Icon } from "@/components/Icon"
import { LatencySpark } from "@/components/LatencySpark"
import { Meter } from "@/components/Meter"
import { SketchBox } from "@/sketch/Sketch"

/**
 * A card that holds still while it is off screen (beyond half a viewport above
 * or below). On a large fleet, live frames arrive every two seconds while only
 * a dozen cards are visible; freezing off-screen cards spares both React and
 * rough.js until the reader scrolls near them.
 */
export function NodeCard({ node, latency }: { node: Node; latency?: LatencyResult }) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(true)

  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === "undefined") return
    const watch = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1].isIntersecting),
      { rootMargin: "50% 0px" },
    )
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const [shownNode, setShownNode] = useState(node)
  const [shownLatency, setShownLatency] = useState(latency)
  if (near && shownNode !== node) setShownNode(node)
  if ((near || shownLatency === undefined) && shownLatency !== latency) setShownLatency(latency)

  return (
    <div ref={ref} className="card-slot">
      <LiveCard node={shownNode} latency={shownLatency} />
    </div>
  )
}

const LiveCard = memo(function LiveCard({ node, latency }: { node: Node; latency?: LatencyResult }) {
  const m = node.metrics
  const status = statusOf(node)
  const expiry = expiryOf(node)
  const used = monthUsage(node)
  const base = baseOf(node)
  const trafficPct = percent(used, node.traffic_limit)

  return (
    // The ground is the same pencil wash whether the node is up or down. Filled
    // in `--muted`, an offline card read as a hole punched in the page and drew
    // the eye harder than anything on it -- and an offline card carries the
    // fewest figures of all, so what it drew the eye to was an empty patch. The
    // status is on the badge beside the name, which is where it is looked for.
    <SketchBox className="card" seedKey={`card-${node.id}`} radius={11} fill="var(--hatch)">
      {/* A real anchor over the whole card rather than a click handler on the
          box: it is reachable by keyboard and announced as a link, and a middle
          or modified click opens the node in its own tab. */}
      <Link className="card-hit" href={`/node/${node.id}`}>
        <span className="sr-only">查看 {node.name}</span>
      </Link>

      <div className="card-head">
        <Flag country={node.country} className="card-flag" />
        <span className="card-name">{node.name}</span>
        {/* Grouped so the pair moves as one: when both do not fit beside the
            name they take a line of their own instead of squeezing it. */}
        <span className="card-badges">
          {expiry ? <Badge tone={expiry.tone}>{expiry.text}</Badge> : null}
          <Badge tone={status.tone} dot={status.dot}>
            {status.mark ? <Icon name={status.mark} size={12} /> : null}
            {status.text}
          </Badge>
        </span>
      </div>

      {/* A remark is an annotation, so it is drawn as one: a dashed pen box on
          a patch of clean paper rather than a line of grey text. The ellipsis
          stays on the text inside, so the frame is never clipped. */}
      {node.public_remark ? (
        <SketchBox className="card-remark" seedKey={`card-remark-${node.id}`} radius={7} dashed stroke="var(--rule)" strokeWidth={1.2}>
          <span className="card-remark-text">
            <Icon name="comment" size={14} className="mark-inline" />
            {node.public_remark}
          </span>
        </SketchBox>
      ) : null}

      {m ? (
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
          {/* Only where there is a cap. An uncapped node drawn at zero against
              nothing would read as an empty quota rather than as no quota. */}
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
      ) : null}

      {node.online ? (
        <div className="card-latency">
          {!latency ? (
            <span>读取中…</span>
          ) : latency.error ? (
            <span>延迟暂不可用</span>
          ) : latency.lines.length === 0 ? (
            <span>暂无探测记录</span>
          ) : (
            <dl className="card-latency-lines">
              {latency.lines.map((line) => (
                <div key={line.id}>
                  <dt>{line.name}</dt>
                  <LatencySpark samples={line.series} />
                  <dd className={line.value === null ? "latency-timeout" : undefined}>
                    {line.value === null ? "超时" : `${Number(line.value.toFixed(1))} ms`}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      ) : null}

      <div className="card-foot">
        {m ? (
          <span className="io">
            <span className="io-item down">
              <Icon name="down" size={12} />
              {rate(m.net_rx)}
            </span>
            <span className="io-item up">
              <Icon name="up" size={12} />
              {rate(m.net_tx)}
            </span>
          </span>
        ) : node.group ? (
          // The group moves to the left when there is no throughput to show, so
          // the row never has a side that is blank for no reason.
          <span className="tiny">{node.group}</span>
        ) : null}
        {/* An ungrouped node says nothing here rather than announcing that it
            has no group. */}
        {m && node.group ? <span className="tiny">{node.group}</span> : null}
      </div>
    </SketchBox>
  )
})
