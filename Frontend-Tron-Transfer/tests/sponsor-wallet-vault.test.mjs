import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('Sponsor workspace does not import or unlock a browser-side private-key vault', async () => {
  const ui = await read('../src/SponsorWalletManager.jsx')
  const app = await read('../src/App.jsx')
  assert.doesNotMatch(ui, /sponsor-wallet-vault|deriveSponsorAccount|saveSponsorWalletVault|unlockSponsorWalletVault|createSponsorTronWeb/)
  assert.doesNotMatch(ui, /wallet\?\.privateKey|wallet\.privateKey|signSponsorTransaction|\.trx\.sign\(/)
  assert.doesNotMatch(app, /sponsor-wallet-vault|unlockSponsorWalletVault|signSponsorTransaction/)
  assert.match(ui, /Render-managed Sponsor signer/)
  assert.match(ui, /sponsorAuth\.session\(\)/)
  assert.match(ui, /tron_app_csrf/)
})

test('Sponsor identity is configured on the backend and never selected from a browser wallet', async () => {
  const auth = await read('../resource-api/sponsor-wallet-auth-api.mjs')
  const signer = await read('../resource-api/render-tron-signer.mjs')
  const server = await read('../resource-api/server.js')
  assert.match(auth, /authenticateApplicationSession/)
  assert.match(auth, /SPONSOR_LOGIN_RETIRED_USE_APPLICATION_LOGIN/)
  assert.match(server, /createRenderTronSigner/)
  assert.match(signer, /SPONSOR_MAINNET_PRIVATE_KEY/)
  assert.match(signer, /TRON_OWNER_PRIVATE_KEY/)
  assert.match(signer, /RENDER_SIGNER_ROLE_KEYS_MUST_BE_DISTINCT/)
  assert.match(signer, /RENDER_SPONSOR_SIGNER_ADDRESS_MISMATCH/)
  assert.doesNotMatch(auth, /Sponsor password login|Sponsor password recovery/)
})

test('Sponsor write gates require the application session, Render signer acceptance and Mainnet release controls', async () => {
  const ui = await read('../src/SponsorWalletManager.jsx')
  const api = await read('../resource-api/sponsor-api.mjs')
  assert.match(ui, /automaticExecutionAvailable/)
  assert.match(ui, /sponsorReleaseChecksPassed\(sponsorApiStatus\)/)
  assert.match(ui, /autoExecute: true/)
  assert.match(api, /TRON_MANAGED_AUTO_EXECUTION_ENABLED/)
  assert.match(api, /managedSigner\.signPreparedTransaction/)
  assert.match(api, /sponsor-managed-signer-does-not-accept-client-signature/)
  assert.match(api, /signed_transaction=\$3::jsonb/)
  assert.doesNotMatch(ui, /sponsorApiStatus\?\.localSignerReady|confirmationRequest|requestSponsorConfirmation/)
})
