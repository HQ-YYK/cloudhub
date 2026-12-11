import { AuthRequestError, type AuthUser } from './auth.ts'
import { requestJson } from './client.ts'

export type Passkey = {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  prf: boolean
}

export type PasskeyRegisterOptions = {
  challenge: string
  rp: { id: string; name: string }
  user: { id: string; name: string; displayName: string }
  pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>
  excludeCredentials: Array<{ type: 'public-key'; id: string; transports?: AuthenticatorTransport[] }>
  authenticatorSelection: { residentKey: 'required'; userVerification: 'required' }
  attestation: 'none'
  timeout: number
}

export type PasskeyLoginOptions = {
  challenge: string
  rpId: string
  userVerification: 'required'
  timeout: number
}

export type PasskeyRegistrationBody = {
  challenge: string
  credentialId: string
  clientDataJSON: string
  authenticatorData: string
  publicKey: string
  publicKeyAlgorithm: number
  transports?: string[]
  name?: string
}

export type PasskeyLoginBody = {
  challenge: string
  credentialId: string
  clientDataJSON: string
  authenticatorData: string
  signature: string
  userHandle: string
}

const requestPasskey = <T = unknown>(path: string, init?: RequestInit): Promise<T | undefined> =>
  requestJson<T & { error?: string }, AuthRequestError>(
    path,
    (s, c) => new AuthRequestError(s, c),
    init,
    { allowNoContent: true },
  )

function credentialPath(id: string): string {
  return `/api/auth/passkey/${encodeURIComponent(id)}`
}

export async function getPasskeyRegisterOptions(): Promise<PasskeyRegisterOptions> {
  const payload = await requestPasskey<PasskeyRegisterOptions>('/api/auth/passkey/register/options', { method: 'POST' })
  if (!payload || typeof payload.challenge !== 'string') throw new AuthRequestError(500, 'invalid_response')
  return payload
}

export async function verifyPasskeyRegistration(body: PasskeyRegistrationBody): Promise<{ passkey: Passkey }> {
  const payload = await requestPasskey<{ passkey?: Passkey }>('/api/auth/passkey/register/verify', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (!payload || !payload.passkey) throw new AuthRequestError(500, 'invalid_response')
  return { passkey: payload.passkey }
}

export async function setPasskeyPrf(id: string, prfWrappedMasterKey: string): Promise<void> {
  await requestPasskey(`${credentialPath(id)}/prf`, {
    method: 'POST',
    body: JSON.stringify({ prfWrappedMasterKey }),
  })
}

export async function getPasskeyLoginOptions(): Promise<PasskeyLoginOptions> {
  const payload = await requestPasskey<PasskeyLoginOptions>('/api/auth/passkey/login/options', { method: 'POST' })
  if (!payload || typeof payload.challenge !== 'string') throw new AuthRequestError(500, 'invalid_response')
  return payload
}

export async function verifyPasskeyLogin(body: PasskeyLoginBody): Promise<{ user: AuthUser; prfWrappedMasterKey: string | null }> {
  const payload = await requestPasskey<{ user?: AuthUser; prfWrappedMasterKey?: string | null }>('/api/auth/passkey/login/verify', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (!payload || !payload.user) throw new AuthRequestError(500, 'invalid_response')
  return { user: payload.user, prfWrappedMasterKey: payload.prfWrappedMasterKey ?? null }
}

export async function listPasskeys(): Promise<Passkey[]> {
  const payload = await requestPasskey<{ passkeys?: Passkey[] }>('/api/auth/passkey')
  if (!payload || !Array.isArray(payload.passkeys)) throw new AuthRequestError(500, 'invalid_response')
  return payload.passkeys
}

export async function renamePasskey(id: string, name: string): Promise<void> {
  await requestPasskey(credentialPath(id), {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export async function deletePasskey(id: string): Promise<void> {
  await requestPasskey(credentialPath(id), { method: 'DELETE' })
}
