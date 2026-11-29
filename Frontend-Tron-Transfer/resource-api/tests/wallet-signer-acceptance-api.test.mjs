import test from 'node:test'
import assert from 'node:assert/strict'
import { createWalletSignerAcceptanceApi } from '../wallet-signer-acceptance-api.mjs'

const owner = 'TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp'
const sponsor = 'TSPz5ULCfd4zbMUCfF337KWyia8F1F5kYR'
const origin = 'https://tron-transfer.onrender.com'
const cookie = 'tron_owner_session=shared-application-session'
const csrf = 'application-csrf-proof'
const digest = 'a'.repeat(64)

function makeRequest(method = 'GET', headers = {}) {
  return { method, headers: { cookie, origin, 'x-csrf-token': csrf, ...headers } }
}
function makeApi({ signerAddress, audit = async () => true, env = { TRON_RENDER_SIGNING_ENABLED: 'true' } } = {}) {
  const replies = []
  const audits = []
  const signer = {
    async verifyWalletIdentity(role) {
      return { role, address: signerAddress?.[role] || (role === 'owner' ? owner : sponsor) }
    },
    async verifySigningCapability(role) {
      return {
        role,
        address: signerAddress?.[role] || (role === 'owner' ? owner : sponsor),
        digest,
        signatureRecoveryVerified: true,
        transactionCreated: false,
        broadcast: false,
      }
    },
  }
  const auth = role => async req => {
    if (!String(req.headers.cookie || '').includes('tron_owner_session=shared-application-session')
      || req.headers.origin !== origin || req.headers['x-csrf-token'] !== csrf) return null
    return { address: role === 'owner' ? owner : sponsor, sessionId: 77 }
  }
  const api = createWalletSignerAcceptanceApi({
    env,
    managedSigner: signer,
    identityReport: {
      network: 'TRON Mainnet',
      owner: { address: owner },
      sponsor: { address: sponsor },
      identitiesDistinct: true,
    },
    authenticateOwnerSession: auth('owner'),
    authenticateSponsorSession: auth('sponsor'),
    recordAcceptance: async details => {
      audits.push(details)
      return audit(details)
    },
    send: (_res, status, payload) => replies.push({ status, payload }),
  })
  return { api, replies, audits }
}
async function invoke(api, role, req = makeRequest()) {
  await api.handle(req, {}, new URL('https://api.test/api/wallet-auth/' + role + '/signer-identity'), origin)
}

test('Render Owner signer identity is verified and durably audited through the application session', async () => {
  const { api, replies, audits } = makeApi()
  await invoke(api, 'owner')
  const result = replies.pop()
  assert.equal(result.status, 200)
  assert.equal(result.payload.verified, true)
  assert.equal(result.payload.role, 'owner')
  assert.equal(result.payload.address, owner)
  assert.equal(result.payload.sessionId, 77)
  assert.equal(result.payload.transactionSigned, false)
  assert.equal(result.payload.broadcast, false)
  assert.equal(result.payload.privateKeyReceived, false)
  assert.equal(result.payload.privateKeyStored, false)
  assert.equal(audits[0].role, 'owner')
  assert.equal(audits[0].source, 'render-server-signer')
  assert.equal(audits[0].sessionId, 77)
})

test('Render Sponsor signer identity uses the same application session and independent Sponsor key', async () => {
  const { api, replies, audits } = makeApi()
  await invoke(api, 'sponsor')
  const result = replies.pop()
  assert.equal(result.status, 200)
  assert.equal(result.payload.role, 'sponsor')
  assert.equal(result.payload.address, sponsor)
  assert.equal(result.payload.sessionId, 77)
  assert.equal(result.payload.transactionCreated, false)
  assert.equal(result.payload.broadcast, false)
  assert.equal(audits[0].role, 'sponsor')
  assert.equal(audits[0].address, sponsor)
  assert.equal(audits[0].sessionId, 77)
})

test('Render signer identity mismatch fails closed', async () => {
  const { api, replies } = makeApi({ signerAddress: { owner: sponsor, sponsor } })
  await invoke(api, 'owner')
  assert.equal(replies.pop().status, 403)
})

test('Render signer identity verification fails closed when Neon audit cannot be recorded', async () => {
  const { api, replies } = makeApi({ audit: async () => false })
  await invoke(api, 'sponsor')
  const result = replies.pop()
  assert.equal(result.status, 503)
  assert.equal(result.payload.auditRecorded, false)
  assert.equal(result.payload.broadcast, false)
})

test('Render signer identity route remains unavailable when server signing is disabled', async () => {
  const { api, replies } = makeApi({ env: { TRON_RENDER_SIGNING_ENABLED: 'false' } })
  await invoke(api, 'owner')
  assert.equal(replies.pop().status, 423)
})

test('Render signer identity requires the shared application CSRF proof', async () => {
  const { api, replies } = makeApi()
  await invoke(api, 'owner', makeRequest('GET', { 'x-csrf-token': 'wrong' }))
  assert.equal(replies.pop().status, 401)
})

test('Render signer identity route is read-only and rejects non-GET methods', async () => {
  const { api, replies } = makeApi()
  await invoke(api, 'sponsor', makeRequest('POST'))
  assert.equal(replies.pop().status, 405)
})
