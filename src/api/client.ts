import { classifyPlatformResponse } from '../utils/service-limits.ts'

export type RequestErrorFactory<E extends Error> = (status: number, code: string) => E

export async function requestJson<T extends { error?: string }, E extends Error>(
  path: string,
  createError: RequestErrorFactory<E>,
  init?: RequestInit,
  options?: { allowNoContent?: boolean },
): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    })
  } catch {
    throw createError(0, 'network_error')
  }

  if (options?.allowNoContent && response.status === 204) {
    return undefined as unknown as T
  }

  let payload: T
  try {
    payload = await response.json() as T
  } catch {
    const code = classifyPlatformResponse(response.status, response.headers.get('Content-Type')) ?? 'invalid_response'
    throw createError(response.status, code)
  }
  if (!response.ok) throw createError(response.status, payload.error ?? 'request_failed')
  return payload
}
