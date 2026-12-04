import { useEffect, useState } from "react"

import { api } from "@/lib/api"

/** One bucket of a node's history, on the hub's own grid. */
export type MetricRow = {
  /** Seconds since the epoch. */
  ts: number
  cpu: number
  cpu_max?: number
  mem_used: number
  disk_used: number
  net_rx: number
  net_tx: number
  net_rx_max?: number
  net_tx_max?: number
  /** Swap in use, in bytes. Absent from a hub predating 1.4.1. */
  swap_used?: number
  /** TCP connection count. Absent from a hub predating 1.4.1. */
  tcp?: number
  /** UDP socket count. Absent from a hub predating 1.4.1. */
  udp?: number
  /** Process count. Absent from a hub predating 1.4.1. */
  procs?: number
  /** How many minutes this bucket covers, on an hourly tier. */
  minutes?: number
}

export type PingRow = {
  task_id: number
  /** Seconds since the epoch. */
  ts: number
  /** Median round trip in ms, null when every probe in the bucket timed out. */
  latency: number | null
  /** Min/max span within the bucket, when answers varied. */
  band?: [number, number]
  /** Percentage of probes lost in this bucket. */
  loss?: number
}

export type HistorySeries = "metrics" | "ping"

export type HistoryPayload = {
  metrics: MetricRow[]
  ping: PingRow[]
  probes: Record<string, string>
  loss: Record<string, number>
}

const EMPTY: HistoryPayload = { metrics: [], ping: [], probes: {}, loss: {} }

/**
 * A node's history for the last `hours`, scoped to the tab (`metrics` or `ping`)
 * currently on screen so the hub only scans the half that will be drawn.
 *
 * Each answer is held alongside the `query` key that asked for it, so switching
 * ranges or tabs never draws stale data while the new request is in flight and
 * needs no synchronous reset inside the effect.
 */
export function useHistory(nodeId: number, hours: number, series: HistorySeries) {
  const [attempt, setAttempt] = useState(0)
  const query = `${nodeId}/${hours}/${series}/${attempt}`
  const [answer, setAnswer] = useState<{ query: string; data: HistoryPayload; error: string } | null>(null)

  useEffect(() => {
    let live = true
    // One point per device pixel the chart can draw. The hub buckets the window to
    // whatever count is asked for, so asking for more than the plot is wide would
    // be read, shipped and never drawn; asking for fewer would leave the line
    // visibly stepped on a dense screen.
    const points = Math.round(innerWidth * (devicePixelRatio || 1))
    api<Partial<HistoryPayload>>(`/nodes/${nodeId}/metrics?series=${series}&hours=${hours}&points=${points}`)
      .then((d) => {
        if (!live) return
        setAnswer({
          query,
          data: {
            metrics: d.metrics ?? [],
            ping: d.ping ?? [],
            probes: d.probes ?? {},
            loss: d.loss ?? {},
          },
          error: "",
        })
      })
      .catch((e: Error) => {
        if (live) setAnswer({ query, data: EMPTY, error: e.message })
      })
    return () => {
      live = false
    }
  }, [query, nodeId, hours, series])

  const current = answer?.query === query ? answer : null
  return {
    data: current ? current.data : null,
    error: current ? current.error : "",
    retry: () => setAttempt((n) => n + 1),
  }
}
