import { RankType } from '../types'
import { globalRanking } from 'components/HomePage/MapComponent/consts'
import { requestAirVisual } from './airVisualApi'

export const fetchAirVisualGlobalStations = async () => {
  const response = await requestAirVisual<{ data?: RankType[] }>(globalRanking, {})
  return Array.isArray(response.data) ? response.data : []
}
