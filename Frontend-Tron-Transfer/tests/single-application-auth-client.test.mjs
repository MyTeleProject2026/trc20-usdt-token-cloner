import test from 'node:test'
import assert from 'node:assert/strict'
import { createManagedWalletAuthClient } from '../src/managed-wallet-auth-client.mjs'

const OWNER_CSRF = 'application-csrf-proof'

function response(payload, ok = true) {
  return { ok, status: ok ? 200 : 401, json: async () => payload }
}

test('Sponsor workspace session uses the single Owner application CSRF cookie', async () => {
  const calls = []
  const client = createManagedWalletAuthClient({
    role: 'sponsor',
    apiBaseUrl: 'https://resource.example',
    cookieReader: () => 'tron_owner_csrf=' + OWNER_CSRF + '; tron_sponsor_csrf=obsolete-sponsor-proof',
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return response({ success: true, role: 'sponsor', address: 'T' + '1'.repeat(33), csrfToken: OWNER_CSRF })
    },
  })

  const session = await client.session()
  assert.equal(session.role, 'sponsor')
  assert.equal(calls[0].url, 'https://resource.example/api/wallet-auth/sponsor/session')

  await client.apiRequest('/api/sponsor/operations/prepare', {
    method: 'POST',
    csrf: true,
    body: { intentId: 'test-intent' },
  })

  assert.equal(calls[1].options.credentials, 'include')
  assert.equal(calls[1].options.headers['x-csrf-token'], OWNER_CSRF)
  assert.equal(calls[1].options.body, JSON.stringify({ intentId: 'test-intent' }))
})

test('Owner and Sponsor clients use the same application CSRF proof', async () => {
  const observed = []
  const fetchImpl = async (url, options) => {
    observed.push({ url, csrf: options.headers['x-csrf-token'] })
    return response({ success: true, role: url.includes('/sponsor/') ? 'sponsor' : 'owner', address: 'T' + '2'.repeat(33), csrfToken: OWNER_CSRF })
  }
  const cookieReader = () => 'tron_owner_csrf=' + OWNER_CSRF
  const owner = createManagedWalletAuthClient({ role: 'owner', apiBaseUrl: 'https://resource.example', cookieReader, fetchImpl })
  const sponsor = createManagedWalletAuthClient({ role: 'sponsor', apiBaseUrl: 'https://resource.example', cookieReader, fetchImpl })

  await owner.apiRequest('/api/owner/operations/prepare', { method: 'POST', csrf: true, body: {} })
  await sponsor.apiRequest('/api/sponsor/operations/prepare', { method: 'POST', csrf: true, body: {} })

  assert.deepEqual(observed.map(item => item.csrf), [OWNER_CSRF, OWNER_CSRF])
})
