import { useEffect, useState } from "react"

import { api } from "@/lib/api"

type Ping = { ts: number; task_id: number; latency: number | null }
type PingHistory = { ping?: Ping[]; probes?: Record<string, string> }
export type LatencySample = { ts: number; value: number | null }
export type Latency = {
  id: number
  name: string
  value: number | null
  /** The whole window, oldest first, so the row can draw how it got here. */
  series: LatencySample[]
}
export type LatencyResult = { lines: Latency[]; error: boolean }

// Keep the request limit and fresh readings across group tab switches and
// individual nodes coming online or offline, instead of wiping every card back
// to "读取中…" whenever the visible list changes.
const lanes: Promise<void>[] = [Promise.resolve(), Promise.resolve(), Promise.resolve()]
let nextLane = 0
const FRESH_MS = 55_000
const STALE_EVICT_MS = 300_000
const cache = new Map<number, { at: number; result: LatencyResult }>()

function snapshotOf(ids: number[]): Record<number, LatencyResult> {
  const out: Record<number, LatencyResult> = {}
  for (const id of ids) {
    const hit = cache.get(id)
    if (hit) out[id] = hit.result
  }
  return out
}

/** Minute-level probe samples from the hub, not a browser speed test. */
export function useLatencies(nodeIds: number[]) {
  const key = nodeIds.join(",")
  const [results, setResults] = useState<Record<number, LatencyResult>>(() =>
    snapshotOf(key ? key.split(",").map(Number) : []),
  )

  useEffect(() => {
    const ids = key ? key.split(",").map(Number) : []
    const idSet = new Set(ids)
    const now = Date.now()
    for (const [id, entry] of cache) {
      if (!idSet.has(id) && now - entry.at > STALE_EVICT_MS) cache.delete(id)
    }

    let live = true
    let generation = 0
    const pending = new Set<number>()
    setResults(snapshotOf(ids))

    const enqueue = (id: number, force = false) => {
      if (!live || document.hidden || pending.has(id)) return
      const hit = cache.get(id)
      if (!force && hit && !hit.result.error && Date.now() - hit.at < FRESH_MS) return
      pending.add(id)
      const ticket = generation
      const lane = nextLane++ % lanes.length
      lanes[lane] = lanes[lane].then(async () => {
        try {
          if (!live || document.hidden || ticket !== generation) return
          const data = await api<PingHistory>(`/nodes/${id}/metrics?series=ping&hours=1&points=60`)
          const history = new Map<number, LatencySample[]>()
          for (const point of data.ping ?? []) {
            if (!Number.isFinite(point.task_id) || !Number.isFinite(point.ts)) continue
            if (point.latency !== null && (!Number.isFinite(point.latency) || point.latency < 0)) continue
            const samples = history.get(point.task_id)
            const sample = { ts: point.ts, value: point.latency }
            if (samples) samples.push(sample)
            else history.set(point.task_id, [sample])
          }
          const lines = [...history.entries()].map(([taskId, samples]) => {
            // Oldest first: the row draws left to right, and the newest sample
            // is the one it prints beside the line.
            samples.sort((a, b) => a.ts - b.ts)
            const newest = samples[samples.length - 1]
            return {
              id: taskId,
              name: data.probes?.[String(taskId)] ?? `探测 ${taskId}`,
              value: newest.value,
              series: samples,
            }
          })
          const result: LatencyResult = { lines, error: false }
          if (live && !document.hidden && ticket === generation) {
            cache.set(id, { at: Date.now(), result })
            setResults((old) => ({ ...old, [id]: result }))
          }
        } catch {
          if (live && !document.hidden && ticket === generation) {
            const result: LatencyResult = { lines: [], error: true }
            cache.set(id, { at: Date.now(), result })
            setResults((old) => ({ ...old, [id]: result }))
          }
        } finally {
          pending.delete(id)
          // A request begun before the tab was hidden must not populate it
          // after resuming; replace that discarded request with a fresh one.
          if (live && !document.hidden && ticket !== generation) enqueue(id, true)
        }
      })
    }

    const refresh = (force = false) => ids.forEach((id) => enqueue(id, force))
    const visibility = () => {
      generation++
      if (!document.hidden) {
        cache.clear()
        setResults({})
        refresh(true)
      }
    }
    refresh(false)
    const timer = window.setInterval(() => refresh(true), 60_000)
    document.addEventListener("visibilitychange", visibility)
    return () => {
      live = false
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [key])

  return results
}
