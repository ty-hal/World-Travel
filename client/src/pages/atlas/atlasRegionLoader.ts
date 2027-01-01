/**
 * Viewport-driven admin-1 region loader for the Atlas map.
 *
 * Caches both successful and empty/failed country lookups (a `null` sentinel)
 * so pan/zoom events never re-fetch countries the server confirmed have no
 * regions or that failed. Rapid viewport changes are debounced and superseded
 * in-flight requests are aborted; a request whose country set already covers
 * everything newly requested is reused instead of being aborted and refetched.
 */
import type { GeoJsonFeature, GeoJsonFeatureCollection } from '../../types'

export interface AtlasRegionLoaderOptions {
  fetchRegions: (countries: string[], signal: AbortSignal) => Promise<{ features?: GeoJsonFeature[] } | null | undefined>
  onLoaded?: () => void
  debounceMs?: number
}

export interface AtlasRegionLoader {
  /** Queue a load for the visible country codes. */
  load: (countries: string[]) => void
  /** True when the code has been requested and resolved (including null sentinel). */
  has: (code: string) => boolean
  /** Resolved non-empty collections; empty/failed lookups are omitted. */
  getFeatureCollections: () => GeoJsonFeatureCollection[]
  dispose: () => void
}

interface ActiveRequest {
  id: number
  controller: AbortController
  countries: Set<string>
}

export function createAtlasRegionLoader(options: AtlasRegionLoaderOptions): AtlasRegionLoader {
  const debounceMs = options.debounceMs ?? 150
  const cache = new Map<string, GeoJsonFeatureCollection | null>()
  let pending: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let active: ActiveRequest | null = null
  let nextRequestId = 1
  let disposed = false

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const run = () => {
    timer = null
    if (disposed) return
    const requested = pending
    pending = []
    const uncached = [...new Set(requested.filter(code => !cache.has(code)))]
    if (uncached.length === 0) return

    if (active && uncached.every(code => active!.countries.has(code))) return

    active?.controller.abort()
    const request: ActiveRequest = {
      id: nextRequestId++,
      controller: new AbortController(),
      countries: new Set(uncached),
    }
    active = request
    const signal = request.controller.signal

    let result: { features?: GeoJsonFeature[] } | null | undefined
    Promise.resolve()
      .then(() => options.fetchRegions(uncached, signal))
      .then(geo => {
        result = geo
        if (disposed || request.id !== active?.id || signal.aborted) return
        let added = false
        const features = result?.features ?? []
        for (const code of uncached) {
          const matching = features.filter(f => String(f.properties?.iso_a2 ?? '').toUpperCase() === code)
          if (matching.length > 0) {
            cache.set(code, { type: 'FeatureCollection', features: matching })
            added = true
          } else {
            cache.set(code, null)
          }
        }
        active = null
        if (added) options.onLoaded?.()
      })
      .catch(() => {
        if (disposed || request.id !== active?.id || signal.aborted) return
        for (const code of uncached) cache.set(code, null)
        active = null
      })
  }

  return {
    load(countries: string[]) {
      if (disposed) return
      pending = countries.map(c => c.toUpperCase())
      clearTimer()
      if (debounceMs <= 0) {
        run()
      } else {
        timer = setTimeout(run, debounceMs)
      }
    },
    has(code: string) {
      return cache.has(code.toUpperCase())
    },
    getFeatureCollections() {
      return [...cache.values()].filter((geo): geo is GeoJsonFeatureCollection => geo !== null)
    },
    dispose() {
      disposed = true
      clearTimer()
      active?.controller.abort()
      active = null
    },
  }
}
