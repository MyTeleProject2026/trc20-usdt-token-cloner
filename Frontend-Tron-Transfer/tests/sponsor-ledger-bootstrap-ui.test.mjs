import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Sponsor ledger bootstrap uses the shared application session without a Sponsor unlock', async () => {
  const source = await readFile(new URL('../src/SponsorWalletManager.jsx', import.meta.url), 'utf8')
  const api = await readFile(new URL('../resource-api/sponsor-api.mjs', import.meta.url), 'utf8')
  assert.ok(source.includes("const ownerAuth = createManagedWalletAuthClient({ role: 'owner' })"))
  assert.ok(source.includes("const sponsorAuth = createManagedWalletAuthClient({ role: 'sponsor' })"))
  assert.ok(source.includes('async function ensureOwnerAdmin()'))
  assert.ok(source.includes('async function bootstrapSponsorLedger()'))
  assert.ok(source.includes("ownerAuth.apiRequest('/api/sponsor/ledger/bootstrap'"))
  assert.ok(source.includes("body: { confirm: 'INITIALIZE_SPONSOR_LEDGER_SCHEMA' }"))
  assert.ok(source.includes('Sponsor Mainnet write control'))
  assert.ok(source.includes('sponsorWritesPaused'))
  assert.ok(source.includes('transactionExecutionAvailable'))
  assert.doesNotMatch(source, /sponsor-wallet-vault|unlockSponsorWalletVault|privateKey\\s*[:=]|signSponsorTransaction/)
  assert.ok(api.includes("req.method === 'POST' && path === '/api/sponsor/ledger/bootstrap'"))
  assert.ok(api.includes('authenticateOwnerAdminSession'))
  assert.ok(api.includes('writes_paused=false'))
  assert.ok(api.includes('const writesReleaseAvailable = writesReleaseChecks.every(check => check.state === \'passed\')'))
})
