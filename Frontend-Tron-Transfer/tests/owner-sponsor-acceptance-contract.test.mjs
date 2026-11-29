import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('Owner and Sponsor workspace routes remain in the existing application', async () => {
  const app = await read('../src/App.jsx')
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  for (const route of ['home','monitor','profile','portfolio','deposit','deploy','issuance','credits','batch','pause','minting','transfers','withdraw','withdraw-trx','withdraw-usdt','ownership','history','balance']) {
    assert.ok(app.includes("id: '" + route + "'"), 'Owner route missing: ' + route)
  }
  for (const route of ['sponsor','sponsor-assets','sponsor-resources','sponsor-automation','sponsor-activity']) {
    assert.ok(app.includes("id: '" + route + "'"), 'Sponsor route missing: ' + route)
  }
  assert.ok(app.includes('<TRXMainnetPanel wallet={wallet}'))
  assert.ok(panel.includes('prepareOwnerOperation'))
  assert.ok(sponsor.includes('activePage'))
})

test('Owner operations are signed and broadcast by the Render Owner signer after one application-session action', async () => {
  const api = await read('../resource-api/owner-operation-api.mjs')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  assert.ok(api.includes('managedSigningRequested'))
  assert.ok(api.includes('managedSigner.signPreparedTransaction'))
  assert.ok(api.includes('OWNER_RENDER_SIGNER_REQUIRED'))
  assert.ok(api.includes('OWNER_RENDER_SIGNER_DOES_NOT_ACCEPT_CLIENT_SIGNATURE'))
  assert.ok(api.includes('broadcastTransaction'))
  assert.ok(panel.includes("'/api/owner/operations/' + result.operationId + '/confirm'"))
  assert.ok(panel.includes("result.executionEnabled === true && result.signingMode === 'render-server'"))
  assert.doesNotMatch(panel, /signer\.trx\.sign|wallet\.tronWeb\.trx\.sign/)
})

test('Sponsor operations use the same application session and only the Render Sponsor signer', async () => {
  const api = await read('../resource-api/sponsor-api.mjs')
  const auth = await read('../resource-api/sponsor-wallet-auth-api.mjs')
  const ui = await read('../src/SponsorWalletManager.jsx')
  assert.ok(api.includes('authenticateManagedSession'))
  assert.ok(api.includes('managedSigner.signPreparedTransaction'))
  assert.ok(api.includes('sponsor-render-signer-required'))
  assert.ok(api.includes('sponsor-render-signer-does-not-accept-client-signature'))
  assert.ok(auth.includes("const COOKIE = 'tron_owner_session'"))
  assert.ok(auth.includes("s.wallet_role='owner'"))
  assert.ok(ui.includes('body: { operationReference }'))
  assert.doesNotMatch(ui, /signedTransaction\\s*:/)
  assert.doesNotMatch(ui, /requestSponsorConfirmation|window\\.confirm/)
  assert.doesNotMatch(ui, /signSponsorTransaction|wallet\.privateKey|tronWeb\.trx\.sign/)
})

test('TRӾ deployment automatically chains prepare, Render signing and broadcast when execution gates are open', async () => {
  const panel = await read('../src/TRXMainnetPanel.jsx')
  const api = await read('../resource-api/trax-deployment-api.mjs')
  assert.ok(panel.includes("'/api/owner/deployment/prepare'"))
  assert.ok(panel.includes("'/api/owner/deployment/confirm'"))
  assert.ok(panel.includes("'/api/owner/deployment/broadcast'"))
  assert.ok(panel.includes('if (!deploymentExecutionEnabled)'))
  assert.ok(panel.includes('const confirmed = await wallet.authClient.apiRequest'))
  assert.ok(api.includes('managedSigner.signPreparedTransaction'))
  assert.ok(api.includes('TRAX_DEPLOYMENT_RENDER_SIGNER_REQUIRED'))
  assert.ok(api.includes('broadcastDeployment'))
  assert.doesNotMatch(panel, /signer\.trx\.sign/)
})

test('application-session and transaction safety boundaries remain independent', async () => {
  const ownerAuth = await read('../resource-api/owner-wallet-auth-api.mjs')
  const sponsorAuth = await read('../resource-api/sponsor-wallet-auth-api.mjs')
  const server = await read('../resource-api/server.js')
  assert.ok(ownerAuth.includes("COOKIE + '=' + encodeURIComponent(token)"))
  assert.ok(ownerAuth.includes("wallet_role='owner'"))
  assert.ok(sponsorAuth.includes("const COOKIE = 'tron_owner_session'"))
  assert.ok(server.includes('createRenderTronSigner'))
  assert.doesNotMatch(server, /createKmsTronSigner|TRON_KMS_SIGNING_ENABLED/)
})
