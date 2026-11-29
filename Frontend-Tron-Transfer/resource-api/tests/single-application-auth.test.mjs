import test from 'node:test'
import assert from 'node:assert/strict'
import { createSponsorWalletAuthApi } from '../sponsor-wallet-auth-api.mjs'
import { createWalletSessionSecrets } from '../managed-wallet-auth-crypto.mjs'

const ownerAddress = 'T' + '1'.repeat(33)
const sponsorAddress = 'T' + '2'.repeat(33)

function createDatabase(sessionRow) {
  const queries = []
  return {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params })
      if (String(sql).includes('SELECT s.session_id,s.csrf_hash,s.session_group_id')) {
        return { rows: [sessionRow] }
      }
      return { rows: [], rowCount: 0 }
    },
  }
}

test('Sponsor workspace accepts the one Owner application session and resolves the Sponsor signer identity', async () => {
  const secret = createWalletSessionSecrets()
  const database = createDatabase({
    session_id: 71,
    session_owner_address: ownerAddress,
    csrf_hash: secret.csrfHash,
    session_group_id: 'shared-application-session',
    owner_address: ownerAddress,
    sponsor_address: sponsorAddress,
  })
  const api = createSponsorWalletAuthApi({
    env: {},
    database,
    send() {},
    identityReport: {
      identitiesDistinct: true,
      owner: { ready: true, address: ownerAddress },
      sponsor: { ready: true, address: sponsorAddress },
    },
  })
  const req = {
    headers: { cookie: 'tron_owner_session=' + secret.sessionToken },
    socket: {},
  }

  const session = await api.authenticateRequest(req)
  assert.equal(session.address, sponsorAddress)
  assert.equal(session.ownerAddress, ownerAddress)
  assert.equal(session.sessionId, 71)
  assert.equal(session.authRole, 'application')
  assert.equal(database.queries.some(item => item.sql.includes("s.wallet_role='owner'")), true)
})

test('Sponsor workspace requires the shared application CSRF proof for writes', async () => {
  const secret = createWalletSessionSecrets()
  const database = createDatabase({
    session_id: 72,
    session_owner_address: ownerAddress,
    csrf_hash: secret.csrfHash,
    session_group_id: 'shared-application-session',
    owner_address: ownerAddress,
    sponsor_address: sponsorAddress,
  })
  const api = createSponsorWalletAuthApi({
    env: {},
    database,
    send() {},
    identityReport: {
      identitiesDistinct: true,
      owner: { ready: true, address: ownerAddress },
      sponsor: { ready: true, address: sponsorAddress },
    },
  })
  const req = {
    headers: {
      cookie: 'tron_owner_session=' + secret.sessionToken,
      'x-csrf-token': secret.csrfToken,
      origin: 'https://tron-transfer.onrender.com',
    },
    socket: {},
  }

  const session = await api.authenticateRequest(req, { requireCsrf: true })
  assert.equal(session.address, sponsorAddress)
})
