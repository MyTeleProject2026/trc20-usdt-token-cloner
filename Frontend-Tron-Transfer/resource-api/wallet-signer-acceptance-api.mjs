import { createManagedWalletIdentityReport } from './managed-wallet-identities.mjs'

const MAINNET_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/

export function createWalletSignerAcceptanceApi({
  env = process.env,
  send,
  authenticateOwnerSession,
  authenticateSponsorSession,
  recordAcceptance = async () => false,
  managedSigner = null,
  identityReport,
  now = () => Date.now(),
} = {}) {
  if (typeof send !== 'function'
    || typeof authenticateOwnerSession !== 'function'
    || typeof authenticateSponsorSession !== 'function') {
    throw new TypeError('Render signer identity verification requires application-session adapters.')
  }

  const identity = () => identityReport || createManagedWalletIdentityReport({ env })

  async function handle(req, res, url, origin) {
    const match = url.pathname.match(/^\/api\/wallet-auth\/(owner|sponsor)\/signer-identity$/)
    if (!match) return false
    if (req.method !== 'GET') {
      send(res, 405, { success: false, error: 'METHOD_NOT_ALLOWED' }, origin)
      return true
    }

    const role = match[1]
    const authenticate = role === 'owner' ? authenticateOwnerSession : authenticateSponsorSession
    const session = await authenticate(req, { requireCsrf: true }).catch(() => null)
    if (!session?.address || session.sessionId == null) {
      send(res, 401, { success: false, error: 'APPLICATION_SESSION_REQUIRED' }, origin)
      return true
    }

    const configured = identity()
    const expectedAddress = configured?.[role]?.address
    if (!MAINNET_ADDRESS.test(String(expectedAddress || ''))
      || session.address !== expectedAddress
      || configured?.network !== 'TRON Mainnet'
      || configured?.identitiesDistinct !== true) {
      send(res, 403, { success: false, error: 'WALLET_IDENTITY_MISMATCH' }, origin)
      return true
    }
    if (env.TRON_RENDER_SIGNING_ENABLED !== 'true') {
      send(res, 423, { success: false, error: 'RENDER_SIGNING_NOT_ENABLED' }, origin)
      return true
    }
    if (typeof managedSigner?.verifyWalletIdentity !== 'function'
      || typeof managedSigner?.verifySigningCapability !== 'function') {
      send(res, 503, { success: false, error: 'RENDER_SIGNER_UNAVAILABLE' }, origin)
      return true
    }

    try {
      const walletIdentity = await managedSigner.verifyWalletIdentity(role)
      if (walletIdentity?.address !== expectedAddress) {
        send(res, 403, { success: false, error: 'RENDER_SIGNER_ADDRESS_MISMATCH' }, origin)
        return true
      }
      const capability = await managedSigner.verifySigningCapability(role)
      if (capability?.role !== role
        || capability?.address !== expectedAddress
        || capability?.signatureRecoveryVerified !== true
        || capability?.transactionCreated !== false
        || capability?.broadcast !== false
        || !/^[0-9a-f]{64}$/i.test(String(capability?.digest || ''))) {
        send(res, 503, { success: false, error: 'RENDER_SIGNER_CAPABILITY_CHECK_FAILED', transactionSigned: false, broadcast: false }, origin)
        return true
      }
      const auditRecorded = await recordAcceptance({
        role,
        address: expectedAddress,
        sessionId: session.sessionId,
        source: 'render-server-signer',
        signatureRecoveryVerified: true,
        signingTestDigest: capability.digest,
      })
      if (!auditRecorded) {
        send(res, 503, {
          success: false,
          error: 'SIGNER_ACCEPTANCE_AUDIT_UNAVAILABLE',
          verified: true,
          role,
          address: expectedAddress,
          auditRecorded: false,
          transactionSigned: false,
          broadcast: false,
          privateKeyReceived: false,
          privateKeyStored: false,
        }, origin)
        return true
      }
      send(res, 200, {
        success: true,
        verified: true,
        role,
        address: expectedAddress,
        sessionId: session.sessionId,
        source: 'render-server-signer',
        signatureRecoveryVerified: true,
        signingTestDigest: capability.digest,
        transactionCreated: false,
        transactionSigned: false,
        broadcast: false,
        privateKeyReceived: false,
        privateKeyStored: false,
        auditRecorded: true,
        verifiedAt: new Date(now()).toISOString(),
      }, origin)
    } catch (error) {
      send(res, Number.isInteger(error?.status) ? error.status : 503, {
        success: false,
        error: String(error?.code || error?.message || 'RENDER_SIGNER_IDENTITY_CHECK_FAILED').slice(0, 120),
        transactionSigned: false,
        broadcast: false,
      }, origin)
    }
    return true
  }

  return Object.freeze({ handle })
}
