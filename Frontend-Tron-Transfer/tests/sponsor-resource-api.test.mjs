import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const ui = await readFile(new URL('../src/SponsorWalletManager.jsx', import.meta.url), 'utf8')
const server = await readFile(new URL('../resource-api/server.js', import.meta.url), 'utf8')
const service = await readFile(new URL('../resource-api/sponsor-api.mjs', import.meta.url), 'utf8')
const auth = await readFile(new URL('../resource-api/sponsor-wallet-auth-api.mjs', import.meta.url), 'utf8')

test('Sponsor workspace stays on the existing Resource API', () => {
  assert.match(ui, /const RESOURCE_API =/)
  assert.doesNotMatch(ui, /trc20-usdt-token-cloner-api\.onrender\.com/)
  assert.doesNotMatch(ui, /VITE_API_BASE_URL|API_BASE/)
  assert.ok(server.includes('createSponsorResourceApi'))
  assert.ok(server.includes('sponsorApi.handle(req, res, url, origin)'))
})

test('Sponsor workspace shares the Owner application session and does not hold a browser signer', () => {
  assert.ok(ui.includes("const sponsorAuth = createManagedWalletAuthClient({ role: 'sponsor' })"))
  assert.ok(ui.includes('ownerAuth.session()'))
  assert.ok(ui.includes('sponsorAuth.session()'))
  assert.ok(ui.includes("signerType: 'render-server-sponsor'"))
  assert.ok(ui.includes('tron_owner_csrf=([^;]+)'))
  assert.ok(auth.includes("const COOKIE = 'tron_owner_session'"))
  assert.ok(auth.includes("const CSRF_COOKIE = 'tron_owner_csrf'"))
  assert.ok(auth.includes("s.wallet_role='owner'"))
  assert.ok(auth.includes('SINGLE_APPLICATION_LOGIN_ONLY'))
  assert.ok(auth.includes('SPONSOR_ENROLLMENT_NOT_REQUIRED'))
  assert.doesNotMatch(ui, /sponsor-wallet-vault|wallet\.privateKey|createSponsorTronWeb|signSponsorTransaction|signMessageV2/)
})

test('Sponsor execution requires Render signing and rejects browser-supplied signatures', () => {
  assert.ok(ui.includes('renderServerSigning'))
  assert.ok(ui.includes('body: { operationReference }'))
  assert.doesNotMatch(ui, /signedTransaction\\s*:/)
  assert.doesNotMatch(ui, /requestSponsorConfirmation|window\\.confirm/)
  assert.ok(service.includes('authenticateManagedSession'))
  assert.ok(service.includes('managedSigner.signPreparedTransaction'))
  assert.ok(service.includes('sponsor-render-signer-required'))
  assert.ok(service.includes('sponsor-render-signer-does-not-accept-client-signature'))
  assert.ok(service.includes('engine.submitSigned'))
  assert.ok(service.includes('signed_transaction JSONB'))
  assert.ok(service.includes('broadcast-unknown'))
  assert.doesNotMatch(service, /SPONSOR_SESSION_SECRET|verifyMessage\(challenge\.message/)
})

test('Resource API selects Owner and Sponsor signers separately while sharing one authenticated session', () => {
  assert.ok(server.includes('createRenderTronSigner'))
  assert.ok(server.includes('authenticateManagedSession: (req, options) => sponsorWalletAuthApi.authenticateRequest(req, options)'))
  assert.ok(server.includes('authenticateOwnerAdminSession: (req, options) => ownerWalletAuthApi.authenticateRequest(req, options)'))
  assert.ok(server.includes('managedSigner'))
  assert.doesNotMatch(server, /createKmsTronSigner|TRON_KMS_SIGNING_ENABLED/)
})
