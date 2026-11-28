import axios from 'axios'

const AIRVISUAL_API_BASE_URL = 'https://api.airvisual.com'
const AIRVISUAL_REQUEST_INTERVAL_MS = 125
let nextRequestAt = 0

export class AirVisualApiError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly providerStatus?: string,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'AirVisualApiError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getProviderStatus(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.status !== 'string' || !/^[a-z0-9_]+$/.test(value.status)) {
    return undefined
  }

  return value.status
}

async function waitForRequestSlot() {
  const requestAt = Math.max(Date.now(), nextRequestAt)
  nextRequestAt = requestAt + AIRVISUAL_REQUEST_INTERVAL_MS

  const delay = requestAt - Date.now()
  if (delay > 0) {
    await new Promise(resolve => setTimeout(resolve, delay))
  }
}

export async function requestAirVisual<T>(
  path: string,
  params: Record<string, string>,
): Promise<T> {
  const apiKey = process.env.AIRVISUAL_API_KEY
  if (!apiKey) {
    throw new AirVisualApiError('AIRVISUAL_API_KEY is not configured')
  }

  const url = new URL(path, `${AIRVISUAL_API_BASE_URL}/`)
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value))
  url.searchParams.set('key', apiKey)

  // AirVisual documents a 10-requests-per-second limit; leave headroom.
  await waitForRequestSlot()

  try {
    const response = await axios.get<T>(url.toString())
    const providerStatus = getProviderStatus(response.data)
    if (providerStatus && providerStatus !== 'success') {
      throw new AirVisualApiError(
        `AirVisual API returned ${providerStatus}`,
        undefined,
        providerStatus,
        providerStatus === 'too_many_requests',
      )
    }

    return response.data
  } catch (error) {
    if (error instanceof AirVisualApiError) {
      throw error
    }

    const isAxiosError = axios.isAxiosError(error)
    const statusCode = isAxiosError ? error.response?.status : undefined
    const providerStatus = isAxiosError ? getProviderStatus(error.response?.data) : undefined
    const retryable =
      statusCode === undefined ||
      statusCode === 408 ||
      statusCode === 429 ||
      statusCode >= 500 ||
      providerStatus === 'too_many_requests'
    const details = [statusCode ? `HTTP ${statusCode}` : undefined, providerStatus].filter(Boolean).join(' ')

    throw new AirVisualApiError(
      `AirVisual request failed${details ? ` (${details})` : ''}`,
      statusCode,
      providerStatus,
      retryable,
    )
  }
}
