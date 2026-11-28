import {
  getAQIColor,
  hasStationUpdatedWithinLastWeek,
  isStationWithinMongoliaBBox,
} from 'components/HomePage/MapComponent/utils'
import { StationType } from '../types'
import { activeStations } from 'components/HomePage/MapComponent/consts'
import { AirVisualApiError, requestAirVisual } from './airVisualApi'

interface AirVisualStationsResponse {
  data?: unknown
}

export interface AirVisualApiFailure {
  statusCode?: number
  providerStatus?: string
  retryable: boolean
}

export interface AirVisualStationsResult {
  stations: StationType[]
  failures: AirVisualApiFailure[]
  retryableFailure: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function failureFrom(error: unknown): AirVisualApiFailure {
  if (error instanceof AirVisualApiError) {
    return {
      statusCode: error.statusCode,
      providerStatus: error.providerStatus,
      retryable: error.retryable,
    }
  }

  return { retryable: false }
}

export const fetchAirVisualOutdoorStations = async (): Promise<AirVisualStationsResult> => {
  const stationsResponse = await requestAirVisual<AirVisualStationsResponse>(activeStations, {
    city: 'Ulaanbaatar',
    state: 'ulaanbaatar',
    country: 'mongolia',
  })

  if (!Array.isArray(stationsResponse.data)) {
    throw new AirVisualApiError('AirVisual stations response did not include a station list', undefined, undefined, true)
  }

  const stationNames = stationsResponse.data.flatMap(station =>
    isRecord(station) && typeof station.station === 'string' ? [station.station] : [],
  )
  const failures: AirVisualApiFailure[] = Array.from(
    { length: stationsResponse.data.length - stationNames.length },
    () => ({ providerStatus: 'invalid_station_record', retryable: false }),
  )

  const stationResults = await Promise.allSettled(
    stationNames.map(async stationName => {
      const response = await requestAirVisual<AirVisualStationsResponse>('v2/station', {
        station: stationName,
        city: 'Ulaanbaatar',
        state: 'Ulaanbaatar',
        country: 'Mongolia',
      })
      const station = response.data

      if (
        !isRecord(station) ||
        !isRecord(station.current) ||
        !isRecord(station.location) ||
        !Array.isArray(station.location.coordinates)
      ) {
        throw new AirVisualApiError('AirVisual station response was missing required data', undefined, undefined, true)
      }

      const pollution = station.current.pollution
      if (
        !isRecord(pollution) ||
        !isRecord(pollution.p2) ||
        typeof pollution.p2.aqius !== 'number' ||
        typeof pollution.ts !== 'string'
      ) {
        return undefined
      }

      const [longitude, latitude] = station.location.coordinates
      if (
        typeof longitude !== 'number' ||
        typeof latitude !== 'number' ||
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude)
      ) {
        throw new AirVisualApiError('AirVisual station response had invalid coordinates', undefined, undefined, true)
      }

      if (
        !hasStationUpdatedWithinLastWeek(pollution.ts, 'airVisual') ||
        !isStationWithinMongoliaBBox(longitude, latitude)
      ) {
        return undefined
      }

      const aqius = pollution.p2.aqius
      return {
        name: typeof station.name === 'string' ? station.name : stationName,
        pollution: { ...pollution, aqius },
        location: { coordinates: [longitude, latitude] },
        sponsoredBy: 'Air Visual',
        type: 'outdoor',
        color: getAQIColor(aqius),
      } as StationType
    }),
  )

  const stations = stationResults.flatMap(result => {
    if (result.status === 'rejected') {
      failures.push(failureFrom(result.reason))
      return []
    }

    return result.value ? [result.value] : []
  })

  return {
    stations,
    failures,
    retryableFailure: failures.some(failure => failure.retryable),
  }
}
