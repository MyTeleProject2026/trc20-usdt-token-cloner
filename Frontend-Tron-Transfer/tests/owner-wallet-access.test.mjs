import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8')
const access = await readFile(new URL('../src/OwnerWalletAccess.jsx', import.meta.url), 'utf8')
const panel = await readFile(new URL('../src/TRXMainnetPanel.jsx', import.meta.url), 'utf8')
const sidebar = await readFile(new URL('../src/TRAXSidebar.jsx', import.meta.url), 'utf8')
const sponsor = await readFile(new URL('../src/SponsorWalletManager.jsx', import.meta.url), 'utf8')
const authClient = await readFile(new URL('../src/managed-wallet-auth-client.mjs', import.meta.url), 'utf8')

test('Owner Admin login establishes the single application session for both workspaces', () => {
  assert.ok(app.includes("createManagedWalletAuthClient({ role: 'owner' })"))
  assert.ok(app.includes('ownerAuthClient.session()'))
  assert.ok(app.includes('ownerAuthClient.logout()'))
  assert.doesNotMatch(app, /ownerAdminPassword/)
  assert.ok(access.includes("createManagedWalletAuthClient({ role: 'owner' })"))
  assert.ok(access.includes("session.role === 'owner'"))
  assert.ok(access.includes("signerType: 'render-server-owner'"))
  assert.ok(access.includes('managedSession: true'))
  assert.ok(access.includes('status.ownerAddress'))
  assert.ok(access.includes('No private key, mnemonic, keystore or wallet-unlock password is requested in this browser.'))
  assert.doesNotMatch(access, /deriveOwnerAccount|saveOwnerWalletVault|unlockOwnerWalletVault|privateKey\\s*[:=]|mnemonic\\s*[:=]/)
  assert.ok(sponsor.includes("createManagedWalletAuthClient({ role: 'sponsor' })"))
  assert.ok(sponsor.includes('ownerAuth.session()'))
  assert.ok(sponsor.includes('sponsorAuth.session()'))
  assert.doesNotMatch(sponsor, /wallet\?\.privateKey|createSponsorTronWeb|signSponsorTransaction/)
})

test('Owner operations use Render-managed signing and reject browser-local signing', () => {
  assert.ok(panel.includes("wallet?.signerType === 'render-server-owner'"))
  assert.ok(panel.includes('verifyManagedSignerIdentity'))
  assert.ok(panel.includes("'/api/owner/operations/prepare'"))
  assert.ok(panel.includes("'/api/owner/deployment/prepare'"))
  assert.doesNotMatch(panel, /wallet\.tronWeb\.trx\.sign|signer\.trx\.sign|sendRawTransaction/)
  assert.ok(panel.includes("'/api/owner/deployment/broadcast'"))
  assert.ok(panel.includes('executionEnabled === true'))
})

test('Owner and Sponsor clients share one application CSRF cookie and session lifecycle', () => {
  assert.ok(authClient.includes("readCsrfCookie(cookieReader(), 'owner')"))
  assert.ok(authClient.includes("headers['x-csrf-token'] = token"))
  assert.ok(authClient.includes("const root = base + '/api/wallet-auth/' + walletRole"))
  assert.ok(authClient.includes("if (walletRole === 'sponsor') return Object.freeze(sharedClient)"))
  assert.ok(sponsor.includes('tron_owner_csrf=([^;]+)'))
  assert.ok(sponsor.includes("setAuthCsrfToken(sponsorSession.csrfToken || '')"))
  assert.ok(sponsor.includes("window.addEventListener('tron-transfer:owner-session-ended'"))
})

test('Owner navigation exposes application sign-in rather than a separate wallet unlock', () => {
  assert.ok(sidebar.includes('Sign in to application'))
  assert.ok(sidebar.includes('APPLICATION SESSION'))
  assert.doesNotMatch(sidebar, /Unlock Owner Wallet|Connect Owner Wallet/)
})
