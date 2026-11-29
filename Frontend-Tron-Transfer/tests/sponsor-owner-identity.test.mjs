import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const manager = await readFile(new URL('../src/SponsorWalletManager.jsx', import.meta.url), 'utf8')
const api = await readFile(new URL('../resource-api/sponsor-api.mjs', import.meta.url), 'utf8')
const server = await readFile(new URL('../resource-api/server.js', import.meta.url), 'utf8')
const auth = await readFile(new URL('../resource-api/sponsor-wallet-auth-api.mjs', import.meta.url), 'utf8')

test('Sponsor workspace derives Owner routing from public Mainnet status and uses the shared application session', () => {
  assert.match(manager, /sponsorApiRequest\('\/api\/sponsor\/status'\)/)
  assert.match(manager, /typeof status\?\.ownerAddress === 'string'/)
  assert.match(manager, /setOwnerAddress\(configuredOwnerAddress\)/)
  assert.match(manager, /ownerAuth\.session\(\)/)
  assert.match(manager, /sponsorAuth\.session\(\)/)
  assert.match(manager, /Restore Sponsor workspace access from the shared application session/)
  assert.match(manager, /guarded Sponsor ledger administration/)
  assert.doesNotMatch(manager, /independent Sponsor session|sign in to Sponsor|Sponsor account password/)
  assert.doesNotMatch(manager, /const OWNER_ADDRESS\s*=/)
  assert.doesNotMatch(manager, /TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp/)
})

test('Sponsor API requires explicit Owner Mainnet address configuration with no static fallback', () => {
  assert.match(api, /allowedAddress = env\.TRON_OWNER_ADDRESS \|\| env\.TRON_OWNER_WALLET_ADDRESS \|\| ''/)
  assert.match(server, /allowedAddress = env\.TRON_OWNER_ADDRESS \|\| env\.TRON_OWNER_WALLET_ADDRESS \|\| ''/)
  assert.doesNotMatch(api + server, /TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp/)
  assert.match(auth, /authenticateApplicationSession/)
  assert.match(auth, /report\.owner\.address !== applicationSession\.address/)
  assert.match(auth, /applicationSession: true/)
})

test('Sponsor workspace has no third-party resource acquisition action', () => {
  assert.doesNotMatch(manager, /Acquire Energy \/ Bandwidth|Provider unavailable/)
})
