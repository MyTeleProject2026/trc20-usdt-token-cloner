import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createSponsorWalletAuthApi } from '../sponsor-wallet-auth-api.mjs'

const owner = 'TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp'
const sponsor = 'TSPz5ULCfd4zbMUCfF337KWyia8F1F5kYR'
const bootstrap = 'sponsor-enrollment-test-token-with-more-than-32-characters'
const csrf = 'application-csrf-token-with-sufficient-test-entropy'
const csrfHash = createHash('sha256').update(csrf).digest('hex')
const identityReport = {
  owner: { ready: true, address: owner },
  sponsor: { ready: true, address: sponsor },
  identitiesDistinct: true,
}

function fakeDatabase({ enrolled = true, ownerSession = true } = {}) {
  const state = {
    account: enrolled ? { wallet_address: sponsor, enabled: true, password_hash: 'opaque-random-verifier' } : null,
    ownerSession: ownerSession ? {
      session_id: 17, session_group_id: '00000000-0000-4000-8000-000000000017',
      wallet_address: owner, password_hash: 'owner-hash', password_salt: 'owner-salt',
      password_algorithm: 'scrypt', password_params: {}, revoked_at: null,
      expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
    } : null,
    sessions: [], audits: [],
  }
  return {
    state,
    async connect() { return this },
    release() {},
    async query(sql, params = []) {
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rowCount: 0, rows: [] }
      if (sql.includes('INSERT INTO public.tron_transfer_wallet_auth_audit')) {
        state.audits.push(params); return { rowCount: 1, rows: [] }
      }
      if (sql.includes('SELECT s.session_id,s.session_group_id,a.wallet_address')) {
        const row = state.ownerSession
        const tokenMatches = row && row.token_hash === params[0]
        return { rows: tokenMatches ? [{
          session_id: row.session_id, session_group_id: row.session_group_id,
          wallet_address: row.wallet_address, password_hash: row.password_hash,
          password_salt: row.password_salt, password_algorithm: row.password_algorithm,
          password_params: row.password_params,
        }] : [] }
      }
      if (sql.includes('SELECT wallet_address FROM public.tron_transfer_wallet_accounts')) {
        return { rows: state.account ? [{ wallet_address: state.account.wallet_address }] : [] }
      }
      if (sql.includes('SELECT 1 FROM public.tron_transfer_wallet_accounts')) {
        return { rowCount: state.account ? 1 : 0, rows: state.account ? [{}] : [] }
      }
      if (sql.includes('INSERT INTO public.tron_transfer_wallet_accounts')) {
        state.account = {
          wallet_address: params[0], password_hash: params[1], password_salt: params[2],
          password_algorithm: 'scrypt', password_params: JSON.parse(params[3]),
          enabled: true, failed_attempts: 0,
        }
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('INSERT INTO public.tron_transfer_wallet_sessions')) {
        state.sessions.push({ wallet_role: 'sponsor', token_hash: params[1] || '', session_group_id: params[3] || null })
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('SELECT session_id,created_at,last_seen_at,expires_at')) {
        return { rows: state.ownerSession ? [{
          session_id: state.ownerSession.session_id, created_at: new Date().toISOString(),
          last_seen_at: new Date().toISOString(), expires_at: state.ownerSession.expires_at,
          current: true,
        }] : [] }
      }
      if (sql.includes('UPDATE public.tron_transfer_wallet_sessions')) return { rowCount: 0, rows: [] }
      throw new Error('unexpected-test-query: ' + sql.slice(0, 120))
    },
  }
}

function request(method, headers = {}, payload = {}) {
  return {
    method, headers,
    async *[Symbol.asyncIterator]() {
      if (method === 'POST') yield Buffer.from(JSON.stringify(payload))
    },
  }
}
function response() {
  return {
    headers: {}, status: 0, body: '',
    setHeader(key, value) { this.headers[key.toLowerCase()] = value },
    writeHead(status) { this.status = status },
    end(value) { this.body = value || '' },
  }
}
function setup({ database = fakeDatabase(), applicationSession = true } = {}) {
  const calls = []
  const api = createSponsorWalletAuthApi({
    env: { TRON_SPONSOR_ENROLLMENT_TOKEN: bootstrap },
    database, identityReport,
    authenticateApplicationSession: async (_req, options = {}) => {
      calls.push(options)
      if (!applicationSession) return null
      if (options.requireCsrf && (_req.headers?.['x-csrf-token'] !== csrf || _req.headers?.origin !== 'https://tron-transfer.onrender.com')) return null
      return { address: owner, sessionId: 17, csrfHash }
    },
    send: (res, status, payload) => { res.writeHead(status); res.end(JSON.stringify(payload)) },
  })
  return { api, database, calls }
}

test('Sponsor wallet auth ignores paths outside its exact route namespace', async () => {
  const { api } = setup()
  assert.equal(await api.handle(request('GET'), response(), new URL('https://api.test/api/wallet-auth/sponsorish/status'), null), false)
})

test('Sponsor workspace authentication maps the single application session to the configured Sponsor identity', async () => {
  const { api, calls } = setup()
  const session = await api.authenticateRequest(request('GET'))
  assert.deepEqual(session, {
    address: sponsor, applicationAddress: owner, sessionId: 17, csrfHash, applicationSession: true,
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].requireCsrf, false)
})

test('Sponsor workspace rejects an invalid application session or missing enrolled Sponsor identity', async () => {
  const invalid = setup({ applicationSession: false })
  assert.equal(await invalid.api.authenticateRequest(request('GET')), null)

  const unenrolled = setup({ database: fakeDatabase({ enrolled: false }) })
  assert.equal(await unenrolled.api.authenticateRequest(request('GET')), null)
})

test('Sponsor session endpoint returns the shared application CSRF proof and does not issue a Sponsor cookie', async () => {
  const { api } = setup()
  const res = response()
  await api.handle(
    request('GET', { cookie: 'tron_app_csrf=' + csrf }),
    res,
    new URL('https://api.test/api/wallet-auth/sponsor/session'),
    'https://tron-transfer.onrender.com',
  )
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body)
  assert.equal(payload.role, 'sponsor')
  assert.equal(payload.address, sponsor)
  assert.equal(payload.applicationSession, true)
  assert.equal(payload.csrfToken, csrf)
  assert.equal(res.headers['set-cookie'], undefined)
})

test('Sponsor standalone login is retired in favor of the one application login', async () => {
  const { api, database } = setup()
  const res = response()
  await api.handle(
    request('POST', {}, { password: 'legacy Sponsor password' }),
    res,
    new URL('https://api.test/api/wallet-auth/sponsor/login'),
    'https://tron-transfer.onrender.com',
  )
  assert.equal(res.status, 410)
  assert.equal(JSON.parse(res.body).error, 'SPONSOR_LOGIN_RETIRED_USE_APPLICATION_LOGIN')
  assert.equal(database.state.sessions.length, 0)
})

test('Sponsor workspace logout does not revoke or clear the application-wide session', async () => {
  const { api, calls } = setup()
  const res = response()
  await api.handle(
    request('POST', { origin: 'https://tron-transfer.onrender.com', 'x-csrf-token': csrf }),
    res,
    new URL('https://api.test/api/wallet-auth/sponsor/logout'),
    'https://tron-transfer.onrender.com',
  )
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { success: true, loggedOut: false, applicationSessionRetained: true })
  assert.equal(calls.at(-1).requireCsrf, true)
  assert.equal(res.headers['set-cookie'], undefined)
})

test('Sponsor identity enrollment is rejected without the shared application CSRF proof', async () => {
  const database = fakeDatabase({ enrolled: false })
  database.state.ownerSession.token_hash = createHash('sha256').update('application-session-token').digest('hex')
  const { api } = setup({ database })
  const res = response()
  await api.handle(
    request('POST', {
      cookie: 'tron_app_session=application-session-token; tron_app_csrf=' + csrf,
      origin: 'https://tron-transfer.onrender.com',
    }),
    res,
    new URL('https://api.test/api/wallet-auth/sponsor/enroll'),
    'https://tron-transfer.onrender.com',
  )
  assert.equal(res.status, 401)
  assert.equal(JSON.parse(res.body).error, 'APPLICATION_SESSION_REQUIRED')
  assert.equal(database.state.account, null)
})

test('Sponsor enrollment binds the configured address without creating a Sponsor password session', async () => {
  const database = fakeDatabase({ enrolled: false })
  database.state.ownerSession.token_hash = createHash('sha256').update('application-session-token').digest('hex')
  const { api, calls } = setup({ database })
  const res = response()
  await api.handle(
    request('POST', {
      cookie: 'tron_app_session=application-session-token; tron_app_csrf=' + csrf,
      origin: 'https://tron-transfer.onrender.com',
      'x-csrf-token': csrf,
    }),
    res,
    new URL('https://api.test/api/wallet-auth/sponsor/enroll'),
    'https://tron-transfer.onrender.com',
  )
  assert.equal(res.status, 201, res.body)
  assert.equal(calls.at(-1).requireCsrf, true)
  assert.equal(database.state.account.wallet_address, sponsor)
  assert.notEqual(database.state.account.password_hash, 'owner-hash')
  assert.equal(database.state.sessions.length, 0)
  const payload = JSON.parse(res.body)
  assert.equal(payload.session.applicationSession, true)
  assert.equal(payload.address, sponsor)
})
