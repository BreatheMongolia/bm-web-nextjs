import axios from 'axios'
import {
  getAQIColor,
  hasStationUpdatedWithinLastWeek,
  isStationWithinMongoliaBBox,
} from '@bm-web-nextjs/components/HomePage/MapComponent/utils'
import { AirVisualApiError } from '@bm-web-nextjs/lib/air-pollution-map/api-hooks/airVisualApi'
import { fetchAirVisualOutdoorStations } from '@bm-web-nextjs/lib/air-pollution-map/api-hooks/fetchAirVisualOutdoorStations'
import { vi } from 'vitest'

vi.mock('@bm-web-nextjs/components/HomePage/MapComponent/utils', () => ({
  getAQIColor: vi.fn(),
  hasStationUpdatedWithinLastWeek: vi.fn(),
  isStationWithinMongoliaBBox: vi.fn(),
}))

function axiosResponse(data: unknown): Awaited<ReturnType<typeof axios.get>> {
  return { data } as Awaited<ReturnType<typeof axios.get>>
}

function stationDetails(name: string) {
  return {
    status: 'success',
    data: {
      name,
      location: { coordinates: [106.92, 47.92] },
      current: {
        pollution: {
          ts: new Date().toISOString(),
          p2: { aqius: 67 },
        },
      },
    },
  }
}

describe('fetchAirVisualOutdoorStations', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('AIRVISUAL_API_KEY', 'unit-test-airvisual-key')
    vi.mocked(getAQIColor).mockReturnValue('yellow')
    vi.mocked(hasStationUpdatedWithinLastWeek).mockReturnValue(true)
    vi.mocked(isStationWithinMongoliaBBox).mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('uses the server-side key and converts active stations', async () => {
    const getMock = vi.spyOn(axios, 'get')
    getMock
      .mockResolvedValueOnce(axiosResponse({ status: 'success', data: [{ station: 'Station A' }] }))
      .mockResolvedValueOnce(axiosResponse(stationDetails('Station A')))

    const result = await fetchAirVisualOutdoorStations()

    expect(result.stations).toMatchObject([
      {
        name: 'Station A',
        pollution: { aqius: 67 },
        location: { coordinates: [106.92, 47.92] },
        type: 'outdoor',
        sponsoredBy: 'Air Visual',
        color: 'yellow',
      },
    ])
    expect(result.failures).toEqual([])

    const listUrl = new URL(String(getMock.mock.calls[0][0]))
    expect(listUrl.pathname).toBe('/v2/stations')
    expect(listUrl.searchParams.get('city')).toBe('Ulaanbaatar')
    expect(listUrl.searchParams.get('key')).toBe('unit-test-airvisual-key')

    const stationUrl = new URL(String(getMock.mock.calls[1][0]))
    expect(stationUrl.pathname).toBe('/v2/station')
    expect(stationUrl.searchParams.get('station')).toBe('Station A')
    expect(stationUrl.searchParams.get('key')).toBe('unit-test-airvisual-key')
  })

  it('fails clearly without a key and does not make a request', async () => {
    const getMock = vi.spyOn(axios, 'get')
    vi.stubEnv('AIRVISUAL_API_KEY', '')

    await expect(fetchAirVisualOutdoorStations()).rejects.toThrow(
      'AIRVISUAL_API_KEY is not configured',
    )
    expect(getMock).not.toHaveBeenCalled()
  })

  it('reports provider errors without including request credentials', async () => {
    const getMock = vi.spyOn(axios, 'get')
    const providerError = Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      response: { status: 402, data: { status: 'feature_not_available' } },
    })
    getMock.mockRejectedValueOnce(providerError)

    let caughtError: unknown
    try {
      await fetchAirVisualOutdoorStations()
    } catch (error) {
      caughtError = error
    }

    expect(caughtError).toBeInstanceOf(AirVisualApiError)
    expect(caughtError).toMatchObject({
      statusCode: 402,
      providerStatus: 'feature_not_available',
      retryable: false,
    })
    expect((caughtError as Error).message).not.toContain('unit-test-airvisual-key')
  })

  it('keeps successful stations when another station request fails', async () => {
    const getMock = vi.spyOn(axios, 'get')
    const providerError = Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      response: { status: 402, data: { status: 'feature_not_available' } },
    })
    getMock
      .mockResolvedValueOnce(
        axiosResponse({
          status: 'success',
          data: [{ station: 'Station A' }, { station: 'Station B' }],
        }),
      )
      .mockResolvedValueOnce(axiosResponse(stationDetails('Station A')))
      .mockRejectedValueOnce(providerError)

    const result = await fetchAirVisualOutdoorStations()

    expect(result.stations.map(station => station.name)).toEqual(['Station A'])
    expect(result.failures).toEqual([
      { statusCode: 402, providerStatus: 'feature_not_available', retryable: false },
    ])
    expect(result.retryableFailure).toBe(false)
  })

  it('spaces requests below AirVisual’s documented rate limit', async () => {
    vi.useFakeTimers()
    const getMock = vi.spyOn(axios, 'get')
    const requestTimes: number[] = []
    getMock.mockImplementation(async url => {
      requestTimes.push(Date.now())
      const parsedUrl = new URL(String(url))
      if (parsedUrl.pathname === '/v2/stations') {
        return axiosResponse({
          status: 'success',
          data: Array.from({ length: 10 }, (_, index) => ({ station: `Station ${index}` })),
        })
      }
      return axiosResponse(stationDetails(parsedUrl.searchParams.get('station') ?? 'Station'))
    })

    const request = fetchAirVisualOutdoorStations()
    await vi.runAllTimersAsync()
    const result = await request

    const stationRequestTimes = requestTimes.slice(1)
    expect(result.stations).toHaveLength(10)
    expect(stationRequestTimes).toHaveLength(10)
    stationRequestTimes.slice(1).forEach((time, index) => {
      expect(time - stationRequestTimes[index]).toBeGreaterThanOrEqual(125)
    })
  })
})
