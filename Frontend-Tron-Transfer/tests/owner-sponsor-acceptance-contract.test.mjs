import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('every declared Owner and Sponsor workspace destination has an explicit route owner', async () => {
  const app = await read('../src/App.jsx')
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  const mobile = await read('../src/MobileNavBar.jsx')
  const ownerRoutes = ['home', 'monitor', 'profile', 'portfolio', 'deposit', 'deploy', 'issuance', 'credits', 'batch', 'pause', 'minting', 'transfers', 'withdraw', 'withdraw-trx', 'withdraw-usdt', 'ownership', 'history', 'balance']
  const sponsorRoutes = ['sponsor', 'sponsor-assets', 'sponsor-resources', 'sponsor-automation', 'sponsor-activity']
  for (const route of ownerRoutes) assert.ok(app.includes("id: '" + route + "'"), 'Owner route missing: ' + route)
  for (const route of sponsorRoutes) assert.ok(app.includes("id: '" + route + "'"), 'Sponsor route missing: ' + route)
  for (const route of sponsorRoutes) {
    assert.ok(sponsor.includes("activePage === '" + route + "'") || sponsor.includes('activePage === "' + route + '"'), 'Sponsor page is not route-gated: ' + route)
  }
  assert.ok(app.includes("<TRXMainnetPanel wallet={wallet}"), 'Owner routes must remain in the existing Mainnet operation panel')
  assert.ok(mobile.includes("const OWNER_PRIMARY = ['home', 'deploy', 'monitor', 'portfolio', 'profile']"))
  assert.ok(mobile.includes("const SPONSOR_PRIMARY = ['sponsor', 'sponsor-resources', 'sponsor-automation', 'sponsor-assets']"))
  assert.ok(mobile.includes('const secondary = items.filter(item => !primaryIds.includes(item.id))'), 'All non-primary routes must remain reachable through More')
  assert.ok(panel.includes("show('withdraw-trx')") && panel.includes("show('withdraw-usdt')"), 'Both native TRX and official USDT withdrawals must remain separate pages')
})

test('Owner write confirmation is bound to durable intent and repeats Mainnet preflight before signing', async () => {
  const api = await read('../resource-api/owner-operation-api.mjs')
  assert.ok(api.includes("path === '/api/owner/operations/prepare'"))
  assert.ok(api.includes("route && action === 'cancel'"))
  assert.ok(api.includes("route && action === 'confirm'"))
  assert.ok(api.includes("input.confirmationPhrase !== CONFIRMATION_PHRASE"))
  assert.ok(api.includes("String(input.intentSha256 || '').toLowerCase() !== intentHash"))
  assert.ok(api.includes('ledger.claimConfirmation(operationId'))
  assert.ok(api.includes('await preflightTransaction(tronWeb, unsigned, ownerAddress'))
  assert.ok(api.includes('verifyUnsignedTransaction(tronWeb, unsigned)'))
  assert.ok(api.includes('await verifySignedTransaction(tronWeb, signed, ownerAddress)'))
  assert.ok(api.includes("transition('signed'"), 'Owner signing must durably persist the signature')
  assert.ok(api.includes("route && action === 'broadcast'"), 'Broadcast must be a separate authenticated action')
  assert.ok(api.includes('ledger.claimBroadcast(operationId'), 'Broadcast approval must be atomically claimed once')
  assert.ok(api.includes("confirmationPhrase !== 'CONFIRM TRON MAINNET OWNER BROADCAST'"), 'Broadcast requires its own explicit phrase')
  assert.ok(api.includes('reconcileTransaction(operation.transaction_id'), 'Broadcast must reconcile the original transaction against solidified Mainnet')
})

test('Sponsor write confirmation is bound to a reserved durable operation and paused-ledger guard', async () => {
  const api = await read('../resource-api/sponsor-api.mjs')
  const engine = await read('../resource-api/sponsor-engine.mjs')
  const ui = await read('../src/SponsorWalletManager.jsx')
  assert.ok(api.includes("path === '/api/sponsor/operations/prepare'"))
  assert.ok(api.includes("path === '/api/sponsor/operations/cancel'"))
  assert.ok(api.includes("path === '/api/sponsor/operations/submit'"))
  assert.ok(api.includes("body.confirmPhrase !== CONFIRMATION"))
  assert.ok(api.includes("status='reserved'"), 'Sponsor must reserve the operation before confirmation')
  assert.ok(api.includes("status='signed-not-broadcast'"), 'Sponsor signed payload and txID must be persisted before broadcast')
  assert.ok(api.includes('writes_paused=false'), 'Sponsor pause state must be checked at durable signing boundary')
  assert.ok(engine.includes('verifySponsorSignedTransaction'))
  assert.ok(engine.includes('await onSigned(preparedTransaction.txID)'), 'Sponsor transaction ID must be persisted before broadcast')
  assert.ok(engine.includes('verifySolidified('), 'Sponsor completion must use solidified Mainnet verification')
  assert.ok(ui.includes('confirmationRequest') && ui.includes('sponsor-operation-review-title'), 'Sponsor must expose an explicit operation review surface')
})

test('the final theme stylesheet is loaded after legacy styles and includes responsive operation surfaces', async () => {
  const main = await read('../src/main.jsx')
  const theme = await read('../src/exchange-theme-final.css')
  const operations = await read('../src/exchange-experience.css')
  const legacy = main.indexOf("import './styles.css'")
  const final = main.indexOf("import './exchange-theme-final.css'")
  assert.ok(legacy >= 0 && final > legacy, 'Final exchange theme must load after legacy styles')
  for (const selector of ['.trax-admin-shell', '.trax-sidebar', '.trax-admin-topbar', '.trax-mobile-nav', '.sponsor-card', '.trax-history-item']) {
    assert.ok(theme.includes(selector), 'Theme coverage missing ' + selector)
  }
  assert.ok(theme.includes('@media'), 'Final theme must include responsive overrides')
  assert.ok(theme.includes('prefers-reduced-motion'), 'Final theme must respect reduced motion')
  assert.ok(operations.includes('.trax-admin-shell .trax-receipt-open'), 'Operation receipt actions must retain exchange-theme styling')
})

test('KMS source remains fail-closed and separates existing Owner and Sponsor identities', async () => {
  const kms = await read('../resource-api/kms-tron-signer.mjs')
  const identity = await read('../resource-api/managed-wallet-identities.mjs')
  assert.ok(kms.includes("if (!enabled) fail('KMS_SIGNING_DISABLED', 423)"))
  assert.ok(kms.includes("fail('KMS_BOTH_WALLET_IDENTITIES_REQUIRED', 503)"))
  assert.ok(kms.includes("fail('KMS_OWNER_SPONSOR_IDENTITIES_NOT_DISTINCT', 503)"))
  assert.ok(kms.includes('KMS_PUBLIC_KEY_ADDRESS_MISMATCH'))
  assert.ok(kms.includes('KMS_SIGNATURE_RECOVERED_ADDRESS_MISMATCH'))
  assert.ok(kms.includes('KMS_UNSIGNED_TRANSACTION_ID_MISMATCH'))
  assert.ok(identity.includes("'encrypted-local-owner-vault'") && identity.includes("'encrypted-local-sponsor-vault'"), 'Do not report KMS custody while local vault signing remains active')
})
