import 'server-only'

import { signJWT } from '@vercel/kms'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const issuers = {
  coach_app: { id: 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', subject: 'e5b33835-4f37-46e6-96f2-397fe15c92b9' },
  coach_admin: { id: '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', subject: '5dbdf99b-90f8-457e-bbc6-a02bee8700de' },
} as const

export type ScopedDatabaseRole = keyof typeof issuers

export class ScopedIdentityUnavailableError extends Error {
  constructor() {
    super('Scoped database identity unavailable')
    this.name = 'ScopedIdentityUnavailableError'
  }
}

const tokenLifetimeSeconds = 300
const refreshBeforeSeconds = 60
const signingTimeoutMs = 4_000
const jwksTimeoutMs = 2_000
const audience = 'authenticated'

type VerifiedToken = { token: string; expiresAt: number }
const cachedTokens = new Map<ScopedDatabaseRole, VerifiedToken>()
const pendingTokens = new Map<ScopedDatabaseRole, Promise<VerifiedToken>>()

function nowSeconds() {
  return Math.floor(Date.now() / 1_000)
}

async function mint(role: ScopedDatabaseRole): Promise<VerifiedToken> {
  const issuer = issuers[role]
  const issuerUrl = `https://kms.vercel.com/${issuer.id}`
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const { token, keyId, algorithm } = await Promise.race([
      signJWT({ issuerId: issuer.id, claims: {}, ttl: tokenLifetimeSeconds }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ScopedIdentityUnavailableError()), signingTimeoutMs)
      }),
    ]).finally(() => clearTimeout(timer))

    if (typeof token !== 'string' || !token || token.length > 8_192
      || algorithm !== 'ES256' || typeof keyId !== 'string' || !keyId) {
      throw new ScopedIdentityUnavailableError()
    }

    const jwks = createRemoteJWKSet(new URL(`${issuerUrl}/jwks.json`), { timeoutDuration: jwksTimeoutMs })
    const { payload } = await jwtVerify(token, (header, jws) => {
      if (header.kid !== keyId) throw new ScopedIdentityUnavailableError()
      return jwks(header, jws)
    }, {
      algorithms: ['ES256'],
      audience,
      issuer: issuerUrl,
      subject: issuer.subject,
      requiredClaims: ['exp'],
    })

    const startsAt = payload.iat ?? payload.nbf
    const expiresAt = payload.exp
    const now = nowSeconds()
    if (payload.role !== role || payload.aud !== audience || typeof startsAt !== 'number'
      || !Number.isSafeInteger(startsAt) || startsAt > now || typeof expiresAt !== 'number'
      || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt - startsAt > tokenLifetimeSeconds) {
      throw new ScopedIdentityUnavailableError()
    }

    return { token, expiresAt }
  } catch {
    // SDK errors may include request or claim details. Expose only the fixed error.
    throw new ScopedIdentityUnavailableError()
  }
}

export async function getScopedRoleToken(role: ScopedDatabaseRole): Promise<string> {
  if (process.env.VERCEL_ENV !== 'production' || !Object.hasOwn(issuers, role)) {
    throw new ScopedIdentityUnavailableError()
  }

  const cached = cachedTokens.get(role)
  if (cached && cached.expiresAt - nowSeconds() > refreshBeforeSeconds) return cached.token
  cachedTokens.delete(role)

  let pending = pendingTokens.get(role)
  if (!pending) {
    pending = mint(role).then((verified) => {
      cachedTokens.set(role, verified)
      return verified
    }).finally(() => pendingTokens.delete(role))
    pendingTokens.set(role, pending)
  }
  return (await pending).token
}
