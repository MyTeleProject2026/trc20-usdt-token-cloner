import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../src/', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')

test('Owner access is the single application login for Owner and Sponsor workspaces', async () => {
  const ui = await read('OwnerWalletAccess.jsx')
  assert.ok(ui.includes("createManagedWalletAuthClient({ role: 'owner' })"))
  assert.ok(ui.includes('Sign in once to access both Owner and Sponsor workspaces'))
  assert.ok(ui.includes('One application login'))
  assert.ok(ui.includes('Your application session authorizes both workspaces'))
  assert.ok(ui.includes('Application password'))
  assert.ok(ui.includes('One-time application recovery token'))
  assert.ok(ui.includes('One-time Sponsor enrollment token') === false)
  assert.ok(ui.includes("signerType: 'render-server-managed'"))
  assert.doesNotMatch(ui, /encrypted-local-owner-vault|owner-wallet-vault|deriveOwnerAccount|saveOwnerWalletVault|unlockOwnerWalletVault|signMessageV2|trx\.sign/)
  assert.doesNotMatch(ui, /tronlink-provider|tron_requestAccounts|windowObject\?\.tron/i)
})

test('Owner application session is restored and revoked globally by application logout', async () => {
  const app = await read('App.jsx')
  assert.ok(app.includes('restoreApplicationSession'))
  assert.ok(app.includes('ownerAuthClient.session()'))
  assert.ok(app.includes('ownerAuthClient.logout()'))
  assert.ok(app.includes('APPLICATION SESSION ACTIVE'))
  assert.ok(app.includes('managedSession: true'))
  assert.ok(app.includes("signerType: 'render-server-managed'"))
  assert.doesNotMatch(app, /tronlink-provider\.mjs|encrypted local Owner Wallet is unlocked/)
})

test('TRӾ panel automatically executes through the guarded Render Owner signer without a second confirmation', async () => {
  const panel = await read('TRXMainnetPanel.jsx')
  assert.ok(panel.includes("wallet?.signerType === 'render-server-managed'"))
  assert.ok(panel.includes("apiRequest('/api/owner/operations/prepare'"))
  assert.ok(panel.includes('autoExecute: true'))
  assert.ok(panel.includes('automaticExecutionEnabled'))
  assert.ok(panel.includes('Render Owner signer'))
  assert.doesNotMatch(panel, /confirmOwnerOperation|confirmationPhrase|signer\.trx\.sign|walletTronWeb\.trx\.sign/)
  assert.ok(panel.includes('solidified Mainnet block'))
})

test('Owner account security manages the single application password and session revocation', async () => {
  const ui = await read('OwnerAccountSecurity.jsx')
  assert.ok(ui.includes('auth.recoverPassword(recoveryToken.trim(), recoveryPassword)'))
  assert.ok(ui.includes('One-time Owner recovery token') || ui.includes('One-time application recovery token'))
  assert.ok(ui.includes('all previous Owner sessions were revoked') || ui.includes('all application sessions were revoked'))
  assert.doesNotMatch(ui, /Sponsor password|Sponsor session password|privateKey|mnemonic/i)
})

test('Official USDT withdrawal uses the same authenticated Owner operation API and managed signer', async () => {
  const panel = await read('TRXMainnetPanel.jsx')
  const app = await read('App.jsx')
  assert.ok(app.includes("id: 'withdraw', label: 'Withdrawals'"))
  assert.ok(app.includes("id: 'withdraw-usdt', label: 'Official USDT withdrawal'"))
  assert.ok(panel.includes("show('withdraw-usdt') && <div className=\"trax-actions\" aria-label=\"Official USDT withdrawal\""))
  assert.ok(panel.includes("const OFFICIAL_USDT_MAINNET_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'"))
  assert.ok(panel.includes("operationType: 'usdt-transfer'"))
  assert.ok(panel.includes("wallet.authClient.apiRequest('/api/owner/operations/prepare'"))
  assert.ok(panel.includes('autoExecute: true'))
  assert.ok(panel.includes('getMainnetUSDTBalance(readOnlyTronWeb, connectedAddress)'))
  assert.ok(panel.includes('reservedUsdtBaseUnits'))
  assert.ok(panel.includes('Recent official USDT withdrawals'))
  assert.doesNotMatch(panel, /signer\.trx\.sign|tronlink-provider|tron_requestAccounts/)
})
