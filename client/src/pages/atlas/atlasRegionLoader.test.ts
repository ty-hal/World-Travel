import { describe, it, expect, vi, afterEach } from 'vitest'
import { createAtlasRegionLoader } from './atlasRegionLoader'
import type { GeoJsonFeature } from '../../types'

function feature(iso: string, id = iso): GeoJsonFeature {
  return { type: 'Feature', properties: { iso_a2: iso, name: id }, geometry: { type: 'Point', coordinates: [0, 0] }, id }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createAtlasRegionLoader', () => {
  it('debounces rapid viewport loads and requests the latest country set', async () => {
    vi.useFakeTimers()
    const fetchRegions = vi.fn().mockResolvedValue({ features: [] })
    const loader = createAtlasRegionLoader({ fetchRegions, debounceMs: 100 })

    loader.load(['FR'])
    vi.advanceTimersByTime(50)
    loader.load(['FR', 'DE'])
    vi.advanceTimersByTime(99)
    expect(fetchRegions).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await flush()

    expect(fetchRegions).toHaveBeenCalledTimes(1)
    expect(fetchRegions.mock.calls[0][0]).toEqual(['FR', 'DE'])
    loader.dispose()
  })

  it('caches empty and failed lookups with a sentinel so they are never refetched', async () => {
    const fetchRegions = vi.fn()
      .mockResolvedValueOnce({ features: [] })
      .mockRejectedValueOnce(new Error('network down'))
    const onLoaded = vi.fn()
    const loader = createAtlasRegionLoader({ fetchRegions, onLoaded, debounceMs: 0 })

    loader.load(['FR'])
    await flush()
    expect(loader.has('FR')).toBe(true)

    loader.load(['DE'])
    await flush()
    expect(loader.has('DE')).toBe(true)
    expect(fetchRegions).toHaveBeenCalledTimes(2)
    expect(onLoaded).not.toHaveBeenCalled()

    loader.load(['FR', 'DE'])
    await flush()
    expect(fetchRegions).toHaveBeenCalledTimes(2)
    expect(loader.getFeatureCollections()).toEqual([])
    loader.dispose()
  })

  it('dedupes an in-flight request that already covers the requested countries', async () => {
    const pending = deferred<{ features: GeoJsonFeature[] }>()
    const fetchRegions = vi.fn().mockReturnValue(pending.promise)
    const onLoaded = vi.fn()
    const loader = createAtlasRegionLoader({ fetchRegions, onLoaded, debounceMs: 0 })

    loader.load(['FR'])
    await flush()
    const signal = fetchRegions.mock.calls[0][1] as AbortSignal
    expect(fetchRegions).toHaveBeenCalledTimes(1)

    loader.load(['FR'])
    await flush()
    expect(signal.aborted).toBe(false)
    expect(fetchRegions).toHaveBeenCalledTimes(1)

    pending.resolve({ features: [feature('fr', 'Ile-de-France')] })
    await flush()

    expect(loader.has('FR')).toBe(true)
    expect(loader.getFeatureCollections()).toHaveLength(1)
    expect(loader.getFeatureCollections()[0].features[0].properties.name).toBe('Ile-de-France')
    expect(onLoaded).toHaveBeenCalledTimes(1)
    loader.dispose()
  })

  it('aborts a superseded request and does not cache its aborted result', async () => {
    const first = deferred<{ features: GeoJsonFeature[] }>()
    const second = deferred<{ features: GeoJsonFeature[] }>()
    const fetchRegions = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const loader = createAtlasRegionLoader({ fetchRegions, debounceMs: 0 })

    loader.load(['FR'])
    await flush()
    const firstSignal = fetchRegions.mock.calls[0][1] as AbortSignal

    loader.load(['DE'])
    await flush()
    const secondSignal = fetchRegions.mock.calls[1][1] as AbortSignal
    expect(firstSignal.aborted).toBe(true)
    expect(secondSignal.aborted).toBe(false)
    expect(fetchRegions.mock.calls[1][0]).toEqual(['DE'])

    // Late resolution of the aborted request must not populate the cache.
    first.resolve({ features: [feature('FR', 'Bretagne')] })
    await flush()
    expect(loader.has('FR')).toBe(false)

    second.resolve({ features: [feature('de', 'Bayern')] })
    await flush()
    expect(loader.has('DE')).toBe(true)
    expect(loader.getFeatureCollections()).toHaveLength(1)
    loader.dispose()
  })

  it('aborts on dispose and ignores any late completion', async () => {
    const pending = deferred<{ features: GeoJsonFeature[] }>()
    const fetchRegions = vi.fn().mockReturnValue(pending.promise)
    const loader = createAtlasRegionLoader({ fetchRegions, debounceMs: 0 })

    loader.load(['FR'])
    await flush()
    const signal = fetchRegions.mock.calls[0][1] as AbortSignal
    loader.dispose()
    expect(signal.aborted).toBe(true)

    pending.resolve({ features: [feature('FR', 'Bretagne')] })
    await flush()
    expect(loader.has('FR')).toBe(false)
    expect(loader.getFeatureCollections()).toEqual([])
  })
})
