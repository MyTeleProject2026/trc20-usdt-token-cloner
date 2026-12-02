import test from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { TronWeb } from 'tronweb'
import { createWalletSignerAcceptanceApi } from '../wallet-signer-acceptance-api.mjs'

const owner = 'TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp'
const sponsor = 'TSPz5ULCfd4zbMUCfF337KWyia8F1F5kYR'
const origin = 'https://tron-transfer.onrender.com'
const signature = 'ab'.repeat(65)

function makeRequest(method, headers = {}, body = null) {
  return {
    method,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== null) yield Buffer.from(JSON.stringify(body))
    },
  }
}

function makeApi({ recoveredAddress = owner, now = () => 1_800_000_000_000, recordAcceptance = async () => true, managedSigner = null, env = { TRON_RENDER_SIGNING_ENABLED: 'false', TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED: 'true', TRON_KMS_SIGNING_ENABLED: 'false' } } = {}) {
  const replies = []
  const api = createWalletSignerAcceptanceApi({
    env,
    managedSigner,
    send: (_res, status, payload) => { replies.push({ status, payload }); return true },
    recordAcceptance,
    identityReport: {
      network: 'TRON Mainnet',
      owner: { address: owner },
      sponsor: { address: sponsor },
      identitiesDistinct: true,
    },
    authenticateOwnerSession: async (req, { requireCsrf }) => {
      if (requireCsrf && (req.headers.origin !== origin || req.headers['x-owner-csrf-token'] !== 'owner-csrf')) return null
      return { address: owner, sessionId: 11 }
    },
    authenticateSponsorSession: async (req, { requireCsrf }) => {
      if (requireCsrf && (req.headers.origin !== origin || req.headers['x-csrf-token'] !== 'sponsor-csrf')) return null
      return { address: sponsor, sessionId: 22 }
    },
    tronWebFactory: () => ({
      isAddress: value => value === owner || value === sponsor,
      address: { toHex: value => value === owner ? '41' + '11'.repeat(20) : '41' + '22'.repeat(20) },
      trx: { verifyMessageV2: async (message, signed) => {
        assert.match(message, /Purpose: prove local key control only/)
        assert.equal(signed, signature)
        return recoveredAddress
      } },
    }),
    now,
  })
  const url = role => new URL('https://api.test/api/wallet-auth/' + role + '/signing-challenge')
  return { api, replies, url }
}

test('Owner sign-only challenge is session-bound and verifies locally without a transaction', async () => {
  const { api, replies, url } = makeApi()
  await api.handle(makeRequest('GET'), {}, url('owner'), origin)
  const challenge = replies.pop()
  assert.equal(challenge.status, 200)
  assert.equal(challenge.payload.role, 'owner')
  assert.match(challenge.payload.message, /Network: TRON Mainnet/)
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, {
    challengeId: challenge.payload.challengeId, signature,
  }), {}, new URL(url('owner').href + '/verify'), origin)
  const verified = replies.pop()
  assert.equal(verified.status, 200)
  assert.equal(verified.payload.verified, true)
  assert.equal(verified.payload.address, owner)
  assert.equal(verified.payload.transactionCreated, false)
  assert.equal(verified.payload.broadcast, false)
  assert.equal(verified.payload.signatureStored, false)
  assert.equal(verified.payload.privateKeyReceived, false)
  assert.equal(verified.payload.auditRecorded, true)
  assert.equal('signature' in verified.payload, false)
  assert.equal(api.pendingChallengeCount(), 0)
})

test('Sponsor sign-only challenge uses the independent Sponsor session and identity', async () => {
  const { api, replies, url } = makeApi({ recoveredAddress: sponsor })
  await api.handle(makeRequest('GET'), {}, url('sponsor'), origin)
  const challenge = replies.pop()
  assert.equal(challenge.status, 200)
  assert.equal(challenge.payload.role, 'sponsor')
  await api.handle(makeRequest('POST', { origin, 'x-csrf-token': 'sponsor-csrf' }, {
    challengeId: challenge.payload.challengeId, signature,
  }), {}, new URL(url('sponsor').href + '/verify'), origin)
  const verified = replies.pop()
  assert.equal(verified.status, 200)
  assert.equal(verified.payload.verified, true)
  assert.equal(verified.payload.address, sponsor)
  assert.equal(verified.payload.auditRecorded, true)
})

test('sign-only verification rejects missing CSRF, then permits one valid verification and blocks replay', async () => {
  const { api, replies, url } = makeApi()
  await api.handle(makeRequest('GET'), {}, url('owner'), origin)
  const challenge = replies.pop().payload
  await api.handle(makeRequest('POST', { origin }, { challengeId: challenge.challengeId, signature }), {}, new URL(url('owner').href + '/verify'), origin)
  assert.equal(replies.pop().status, 401)
  assert.equal(api.pendingChallengeCount(), 1)
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, { challengeId: challenge.challengeId, signature }), {}, new URL(url('owner').href + '/verify'), origin)
  assert.equal(replies.pop().status, 200)
  assert.equal(api.pendingChallengeCount(), 0)
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, { challengeId: challenge.challengeId, signature }), {}, new URL(url('owner').href + '/verify'), origin)
  assert.equal(replies.pop().status, 409)
})

test('sign-only challenge rejects a signature recovered to the other wallet', async () => {
  const { api, replies, url } = makeApi({ recoveredAddress: sponsor })
  await api.handle(makeRequest('GET'), {}, url('owner'), origin)
  const challenge = replies.pop().payload
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, { challengeId: challenge.challengeId, signature }), {}, new URL(url('owner').href + '/verify'), origin)
  assert.equal(replies.pop().status, 401)
})

test('sign-only challenge expires and cannot be replayed', async () => {
  let time = 1_800_000_000_000
  const { api, replies, url } = makeApi({ now: () => time })
  await api.handle(makeRequest('GET'), {}, url('owner'), origin)
  const challenge = replies.pop().payload
  time += 120_001
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, { challengeId: challenge.challengeId, signature }), {}, new URL(url('owner').href + '/verify'), origin)
  assert.equal(replies.pop().status, 410)
})


test('TRON Web v6 signs and recovers an actual local message signature without RPC broadcast', async () => {
  const ownerTronWeb = new TronWeb({
    fullHost: 'https://api.trongrid.io',
    privateKey: '0000000000000000000000000000000000000000000000000000000000000001',
  })
  const sponsorTronWeb = new TronWeb({
    fullHost: 'https://api.trongrid.io',
    privateKey: '0000000000000000000000000000000000000000000000000000000000000002',
  })
  const ownerAddress = ownerTronWeb.defaultAddress.base58
  const sponsorAddress = sponsorTronWeb.defaultAddress.base58
  const replies = []
  const api = createWalletSignerAcceptanceApi({
    send: (_res, status, payload) => { replies.push({ status, payload }); return true },
    identityReport: {
      network: 'TRON Mainnet',
      owner: { address: ownerAddress },
      sponsor: { address: sponsorAddress },
      identitiesDistinct: true,
    },
    authenticateOwnerSession: async () => ({ address: ownerAddress, sessionId: 31 }),
    authenticateSponsorSession: async () => ({ address: sponsorAddress, sessionId: 32 }),
    tronWebFactory: () => new TronWeb({ fullHost: 'https://api.trongrid.io' }),
  })
  const challengeUrl = new URL('https://api.test/api/wallet-auth/owner/signing-challenge')
  await api.handle(makeRequest('GET'), {}, challengeUrl, origin)
  const challenge = replies.pop().payload
  const signature = await ownerTronWeb.trx.signMessageV2(challenge.message)
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, {
    challengeId: challenge.challengeId, signature,
  }), {}, new URL(challengeUrl.href + '/verify'), origin)
  const verified = replies.pop()
  assert.equal(verified.status, 200)
  assert.equal(verified.payload.verified, true)
  assert.equal(verified.payload.address, ownerAddress)
  assert.equal(verified.payload.broadcast, false)
})

test('successful sign-only verification records only role, public address, session and timestamp', async () => {
  const events = []
  const { api, replies, url } = makeApi({
    recordAcceptance: async event => { events.push(event); return true },
  })
  await api.handle(makeRequest('GET'), {}, url('owner'), origin)
  const challenge = replies.pop().payload
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, {
    challengeId: challenge.challengeId, signature,
  }), {}, new URL(url('owner').href + '/verify'), origin)
  const verified = replies.pop()
  assert.equal(verified.status, 200)
  assert.equal(verified.payload.auditRecorded, true)
  assert.deepEqual(events, [{
    role: 'owner',
    address: owner,
    sessionId: 11,
    verifiedAt: new Date(1_800_000_000_000).toISOString(),
  }])
  assert.equal(JSON.stringify(events).includes(signature), false)
  assert.equal(JSON.stringify(events).includes(challenge.message), false)
})

test('sign-only verification remains successful but reports missing audit if durable logging fails', async () => {
  const { api, replies, url } = makeApi({
    recordAcceptance: async () => { throw new Error('database unavailable') },
  })
  await api.handle(makeRequest('GET'), {}, url('owner'), origin)
  const challenge = replies.pop().payload
  await api.handle(makeRequest('POST', { origin, 'x-owner-csrf-token': 'owner-csrf' }, {
    challengeId: challenge.challengeId, signature,
  }), {}, new URL(url('owner').href + '/verify'), origin)
  const verified = replies.pop()
  assert.equal(verified.status, 200)
  assert.equal(verified.payload.verified, true)
  assert.equal(verified.payload.auditRecorded, false)
})

test('Owner Admin migration permits durable signer acceptance audit records', async () => {
  const sql = await readFile(new URL('../migrations/20261126_wallet_signer_acceptance_audit.sql', import.meta.url), 'utf8')
  assert.match(sql, /'signer_acceptance_verified'/)
  assert.match(sql, /tron_transfer_wallet_auth_audit_signer_acceptance/)
  assert.match(sql, /wallet_role, created_at DESC/)
})


test('Render Owner and Sponsor signer identity checks are role-session bound and durably audited without signing or broadcast', async () => {
  const audits = []
  const { api, replies } = makeApi({
    managedSigner: {
      verifyWalletIdentity: async role => ({ role, address: role === 'owner' ? owner : sponsor, transactionSigned: false, broadcast: false }),
      verifySigningCapability: async role => ({ role, address: role === 'owner' ? owner : sponsor, digest: 'a'.repeat(64), signatureRecoveryVerified: true, transactionCreated: false, broadcast: false }),
    },
    recordAcceptance: async details => { audits.push(details); return true },
  })
  for (const [role, address, sessionId] of [['owner', owner, 11], ['sponsor', sponsor, 22]]) {
    const url = new URL('https://api.test/api/wallet-auth/' + role + '/signer-identity')
    await api.handle(makeRequest('GET', role === 'owner' ? { origin, 'x-owner-csrf-token': 'owner-csrf' } : { origin, 'x-csrf-token': 'sponsor-csrf' }), {}, url, origin)
    const result = replies.pop()
    assert.equal(result.status, 200)
    assert.equal(result.payload.verified, true)
    assert.equal(result.payload.auditRecorded, true)
    assert.equal(result.payload.role, role)
    assert.equal(result.payload.address, address)
    assert.equal(result.payload.transactionSigned, false)
    assert.equal(result.payload.broadcast, false)
    assert.equal(result.payload.privateKeyReceived, false)
    assert.equal(result.payload.privateKeyStored, false)
    assert.equal('privateKey' in result.payload, false)
    assert.equal(audits.at(-1).role, role)
    assert.equal(audits.at(-1).address, address)
    assert.equal(audits.at(-1).sessionId, sessionId)
    assert.equal(audits.at(-1).source, 'render-server-signer')
    assert.equal(audits.at(-1).signatureRecoveryVerified, true)
    assert.equal(audits.at(-1).signingTestDigest, 'a'.repeat(64))
  }
})

test('Render signer identity mismatch or missing Neon audit fails closed', async () => {
  const mismatch = makeApi({
    managedSigner: { verifyWalletIdentity: async role => ({ address: role === 'owner' ? sponsor : sponsor }), verifySigningCapability: async role => ({ role, address: sponsor, digest: 'a'.repeat(64), signatureRecoveryVerified: true, transactionCreated: false, broadcast: false }) },
  })
  await mismatch.api.handle(makeRequest('GET', { origin, 'x-owner-csrf-token': 'owner-csrf' }), {}, new URL('https://api.test/api/wallet-auth/owner/signer-identity'), origin)
  assert.equal(mismatch.replies.pop().status, 403)

  const noAudit = makeApi({
    managedSigner: { verifyWalletIdentity: async role => ({ address: role === 'owner' ? owner : sponsor }), verifySigningCapability: async role => ({ role, address: role === 'owner' ? owner : sponsor, digest: 'a'.repeat(64), signatureRecoveryVerified: true, transactionCreated: false, broadcast: false }) },
    recordAcceptance: async () => false,
  })
  await noAudit.api.handle(makeRequest('GET', { origin, 'x-csrf-token': 'sponsor-csrf' }), {}, new URL('https://api.test/api/wallet-auth/sponsor/signer-identity'), origin)
  const result = noAudit.replies.pop()
  assert.equal(result.status, 503)
  assert.equal(result.payload.auditRecorded, false)
  assert.equal(result.payload.broadcast, false)
})


test('acceptance-only flag enables cryptographic identity audit without enabling transaction signing', async () => {
  const audits = []
  const { api, replies } = makeApi({
    env: { TRON_RENDER_SIGNING_ENABLED: 'false', TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED: 'true', TRON_KMS_SIGNING_ENABLED: 'false' },
    managedSigner: {
      verifyWalletIdentity: async role => ({ role, address: role === 'owner' ? owner : sponsor }),
      verifySigningCapability: async role => ({ role, address: role === 'owner' ? owner : sponsor, digest: 'c'.repeat(64), signatureRecoveryVerified: true, transactionCreated: false, broadcast: false }),
    },
    recordAcceptance: async event => { audits.push(event); return true },
  })
  for (const [role,address] of [['owner',owner],['sponsor',sponsor]]) {
    const url = new URL('https://api.test/api/wallet-auth/' + role + '/signer-identity')
    const headers = role === 'owner' ? { origin, 'x-owner-csrf-token': 'owner-csrf' } : { origin, 'x-csrf-token': 'sponsor-csrf' }
    await api.handle(makeRequest('GET', headers), {}, url, origin)
    const result = replies.pop()
    assert.equal(result.status, 200)
    assert.equal(result.payload.address, address)
    assert.equal(result.payload.signatureRecoveryVerified, true)
    assert.equal(result.payload.transactionCreated, false)
    assert.equal(result.payload.transactionSigned, false)
    assert.equal(result.payload.broadcast, false)
    assert.equal(audits.at(-1).source, 'render-server-signer')
    assert.equal(audits.at(-1).signatureRecoveryVerified, true)
  }
})

test('Render signer identity route stays unavailable when the explicit server-signing flag is off', async () => {
  const { api, replies } = makeApi({
    env: { TRON_RENDER_SIGNING_ENABLED: 'false' },
    managedSigner: { verifyWalletIdentity: async () => ({ address: owner }) },
  })
  await api.handle(makeRequest('GET', { origin, 'x-owner-csrf-token': 'owner-csrf' }), {}, new URL('https://api.test/api/wallet-auth/owner/signer-identity'), origin)
  assert.equal(replies.pop().status, 423)
})


test('Render signer acceptance refuses when transaction signing is enabled', async () => {
  const { api, replies } = makeApi({
    env: { TRON_RENDER_SIGNING_ENABLED: 'true', TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED: 'true', TRON_KMS_SIGNING_ENABLED: 'false' },
    managedSigner: {
      verifyWalletIdentity: async role => ({ address: role === 'owner' ? owner : sponsor }),
      verifySigningCapability: async role => ({ role, address: role === 'owner' ? owner : sponsor, digest: 'a'.repeat(64), signatureRecoveryVerified: true, transactionCreated: false, broadcast: false }),
    },
  })
  await api.handle(makeRequest('GET', { origin, 'x-owner-csrf-token': 'owner-csrf' }), {}, new URL('https://api.test/api/wallet-auth/owner/signer-identity'), origin)
  assert.equal(replies.pop().status, 423)
})

test('Render signer identity audit requires role-specific CSRF proof', async () => {
  const { api, replies } = makeApi({
    managedSigner: { verifyWalletIdentity: async () => ({ address: owner }) },
  })
  await api.handle(makeRequest('GET', { origin }), {}, new URL('https://api.test/api/wallet-auth/owner/signer-identity'), origin)
  assert.equal(replies.pop().status, 401)
})
