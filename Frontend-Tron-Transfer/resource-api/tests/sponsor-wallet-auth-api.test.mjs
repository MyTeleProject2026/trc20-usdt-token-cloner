import test from 'node:test'
import assert from 'node:assert/strict'
import { createSponsorWalletAuthApi } from '../sponsor-wallet-auth-api.mjs'
import { createWalletSessionSecrets } from '../managed-wallet-auth-crypto.mjs'

const ownerAddress = 'TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp'
const sponsorAddress = 'TSPz5ULCfd4zbMUCfF337KWyia8F1F5kYR'
const identityReport = {
  network: 'TRON Mainnet',
  owner: { ready: true, address: ownerAddress },
  sponsor: { ready: true, address: sponsorAddress },
  identitiesDistinct: true,
}

function response() {
  return { headers: {}, status: 0, body: '', setHeader(key, value) { this.headers[key.toLowerCase()] = value }, writeHead(status) { this.status = status }, end(value) { this.body = value || '' } }
}
function request(method, headers = {}, payload = {}) {
  return { method, headers, async *[Symbol.asyncIterator]() { if (method === 'POST') yield Buffer.from(JSON.stringify(payload)) } }
}
function fakeDatabase(session) {
  const queries = []
  return {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params })
      if (String(sql).includes('SELECT s.session_id,s.csrf_hash,s.session_group_id')) return { rows: [session] }
      if (String(sql).includes('SELECT wallet_address FROM public.tron_transfer_wallet_accounts')) return { rows: [{ wallet_address: sponsorAddress }] }
      return { rowCount: 1, rows: [] }
    },
  }
}
function createApi(database) {
  return createSponsorWalletAuthApi({
    env: {},
    database,
    send: (_res, status, payload) => { _res.writeHead(status); _res.end(JSON.stringify(payload)) },
    identityReport,
  })
}

test('Sponsor wallet auth ignores paths outside its exact route namespace', async () => {
  const api = createApi(fakeDatabase({}))
  assert.equal(await api.handle(request('GET'), response(), new URL('https://api.test/api/wallet-auth/sponsorish/status'), null), false)
})

test('Sponsor workspace validates the shared Owner application cookie and maps the Sponsor address', async () => {
  const secrets = createWalletSessionSecrets()
  const database = fakeDatabase({
    session_id: 7,
    session_owner_address: ownerAddress,
    csrf_hash: secrets.csrfHash,
    session_group_id: 'shared-application-session',
    owner_address: ownerAddress,
    sponsor_address: sponsorAddress,
  })
  const api = createApi(database)
  const session = await api.authenticateRequest({
    headers: { cookie: 'tron_owner_session=' + secrets.sessionToken },
  })
  assert.equal(session.address, sponsorAddress)
  assert.equal(session.ownerAddress, ownerAddress)
  assert.equal(session.sessionId, 7)
  assert.equal(session.authRole, 'application')
  assert.equal(database.queries.some(query => query.sql.includes("s.wallet_role='owner'")), true)
})

test('Sponsor workspace requires the shared application CSRF token for writes', async () => {
  const secrets = createWalletSessionSecrets()
  const database = fakeDatabase({
    session_id: 8,
    session_owner_address: ownerAddress,
    csrf_hash: secrets.csrfHash,
    session_group_id: 'shared-application-session',
    owner_address: ownerAddress,
    sponsor_address: sponsorAddress,
  })
  const api = createApi(database)
  const accepted = await api.authenticateRequest({
    headers: {
      cookie: 'tron_owner_session=' + secrets.sessionToken,
      'x-csrf-token': secrets.csrfToken,
      origin: 'https://tron-transfer.onrender.com',
    },
  }, { requireCsrf: true })
  assert.equal(accepted.address, sponsorAddress)
  const rejected = await api.authenticateRequest({
    headers: {
      cookie: 'tron_owner_session=' + secrets.sessionToken,
      'x-csrf-token': 'wrong-token',
      origin: 'https://tron-transfer.onrender.com',
    },
  }, { requireCsrf: true })
  assert.equal(rejected, null)
})

test('Sponsor standalone login and password enrollment are disabled', async () => {
  const api = createApi(fakeDatabase({}))
  const login = response()
  await api.handle(request('POST', {}, { password: 'not-used' }), login, new URL('https://api.test/api/wallet-auth/sponsor/login'), 'https://tron-transfer.onrender.com')
  assert.equal(login.status, 410)
  assert.equal(JSON.parse(login.body).error, 'SINGLE_APPLICATION_LOGIN_ONLY')

  const enroll = response()
  await api.handle(request('POST', {}, { password: 'not-used' }), enroll, new URL('https://api.test/api/wallet-auth/sponsor/enroll'), 'https://tron-transfer.onrender.com')
  assert.equal(enroll.status, 410)
  assert.equal(JSON.parse(enroll.body).error, 'SPONSOR_ENROLLMENT_NOT_REQUIRED')
})

test('Sponsor workspace logout does not revoke or clear the shared application session', async () => {
  const secrets = createWalletSessionSecrets()
  const database = fakeDatabase({
    session_id: 9,
    session_owner_address: ownerAddress,
    csrf_hash: secrets.csrfHash,
    session_group_id: 'shared-application-session',
    owner_address: ownerAddress,
    sponsor_address: sponsorAddress,
  })
  const api = createApi(database)
  const logout = response()
  await api.handle(request('POST', {
    cookie: 'tron_owner_session=' + secrets.sessionToken,
    'x-csrf-token': secrets.csrfToken,
    origin: 'https://tron-transfer.onrender.com',
  }), logout, new URL('https://api.test/api/wallet-auth/sponsor/logout'), 'https://tron-transfer.onrender.com')
  assert.equal(logout.status, 200)
  assert.equal(JSON.parse(logout.body).loggedOut, false)
  assert.equal(JSON.parse(logout.body).sharedApplicationSession, true)
  assert.equal(database.queries.some(query => query.sql.includes('revoked_at=now()')), false)
  assert.equal(logout.headers['set-cookie'], undefined)
})
