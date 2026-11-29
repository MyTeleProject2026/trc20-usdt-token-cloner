import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../src/SponsorWalletManager.jsx', import.meta.url), 'utf8')
const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8')
const api = await readFile(new URL('../resource-api/sponsor-api.mjs', import.meta.url), 'utf8')
const authApi = await readFile(new URL('../resource-api/sponsor-wallet-auth-api.mjs', import.meta.url), 'utf8')

test('Sponsor resource-derived values are initialized before effects reference them', () => {
  const derived = source.indexOf('const energyTargetValid =')
  const effect = source.indexOf('if (!wallet || !snapshot || !energyTargetValid || !bandwidthTargetValid)')
  assert.ok(derived >= 0 && effect > derived)
  for (const name of ['bandwidthTargetValid', 'ownerEnergyDeficit', 'ownerBandwidthDeficit']) {
    assert.ok(source.indexOf('const ' + name + ' =') < effect)
  }
})

test('Sponsor workspace uses the single Owner application session without a separate account password', () => {
  assert.ok(source.includes("const ownerAuth = createManagedWalletAuthClient({ role: 'owner' })"))
  assert.ok(source.includes("const sponsorAuth = createManagedWalletAuthClient({ role: 'sponsor' })"))
  assert.ok(source.includes('ownerAuth.session()'))
  assert.ok(source.includes('sponsorAuth.session()'))
  assert.ok(source.includes("signerType: 'render-server-sponsor'"))
  assert.ok(source.includes('Both workspaces consume the same Owner application session.'))
  assert.doesNotMatch(source, /ownerAdminPassword|currentSponsorPassword|newSponsorPassword|sponsorAuth\.enroll|changeSponsorPassword|loginSponsorWallet/)
  assert.doesNotMatch(source, /sponsor-wallet-vault|privateKey|signSponsorTransaction|createSponsorTronWeb/)
  assert.ok(authApi.includes("const COOKIE = 'tron_owner_session'"))
  assert.ok(authApi.includes("const CSRF_COOKIE = 'tron_owner_csrf'"))
  assert.ok(authApi.includes("s.wallet_role='owner'"))
  assert.ok(authApi.includes('SPONSOR_ENROLLMENT_NOT_REQUIRED'))
  assert.ok(authApi.includes('SINGLE_APPLICATION_LOGIN_ONLY'))
})

test('Sponsor write operations use the Render signer and do not prompt for another approval', () => {
  const start = source.indexOf('async function submitResourceTransaction')
  const end = source.indexOf('async function runResourceAutomation', start)
  assert.ok(start >= 0 && end > start)
  const workflow = source.slice(start, end)
  assert.ok(source.includes('const requestSponsorConfirmation = useCallback(async () => true, [])'))
  assert.ok(workflow.includes('renderServerSigning'))
  assert.ok(workflow.includes('const signedTransaction = null'))
  assert.doesNotMatch(workflow, /wallet\.privateKey|signSponsorTransaction|window\.confirm/)
  assert.ok(api.includes('managedSigner.signPreparedTransaction'))
  assert.ok(api.includes('sponsor-render-signer-required'))
  assert.ok(api.includes('sponsor-render-signer-does-not-accept-client-signature'))
  assert.ok(api.includes('submitSigned'))
})

test('Sponsor operations and Owner Admin controls share the application session but retain role-specific signers', () => {
  assert.ok(source.includes("sponsorApiRequest('/api/sponsor/status')"))
  assert.ok(source.includes('csrfToken: authCsrfToken'))
  assert.ok(source.includes('ownerAdminReady'))
  assert.ok(source.includes('Owner Admin authorization'))
  assert.ok(source.includes('The same application session authorizes both workspaces.'))
  assert.ok(api.includes('authenticateManagedSession'))
  assert.ok(api.includes('authenticateOwnerAdminSession'))
  assert.ok(api.includes("role: 'sponsor'"))
})

test('Sponsor CSRF uses the shared Owner application cookie and explicit logout ends the application session', () => {
  assert.ok(source.includes('tron_owner_csrf=([^;]+)'))
  assert.ok(source.includes("window.addEventListener('tron-transfer:owner-session-ended'"))
  assert.ok(source.includes("ownerAuth.logout()"))
  assert.ok(source.includes("window.dispatchEvent(new Event('tron-transfer:owner-session-ended'))"))
  assert.ok(source.includes('Application signed out'))
  assert.doesNotMatch(source, /5 \* 60 \* 1000|60 \* 1000\).*lockWallet/)
})

test('Sponsor Render signer verification does not require a browser wallet or create a transaction', () => {
  assert.ok(source.includes('verifySponsorManagedSigner'))
  assert.ok(source.includes('sponsorAuth.verifyManagedSignerIdentity()'))
  assert.ok(source.includes('Render Sponsor signer verified'))
  assert.ok(source.includes('No transaction was created or broadcast.'))
  assert.doesNotMatch(source, /runLocalSignerAcceptance|tronWeb\.trx\.sign/)
})

test('Sponsor workspace receives its route from App and remains inside its error boundary', () => {
  assert.match(source, /function SponsorWalletManager\(\{ activePage = 'sponsor'/)
  assert.ok(app.includes('<SponsorWorkspaceErrorBoundary activePage={activePage} onNavigate={setActivePage}>'))
  assert.ok(app.includes('SponsorWorkspaceErrorBoundary'))
  assert.ok(app.includes('A render error does not confirm transaction status'))
})

test('Owner and Sponsor workspaces share the existing exchange design tokens', async () => {
  const ownerTheme = await readFile(new URL('../src/owner-admin-redesign.css', import.meta.url), 'utf8')
  const sponsorTheme = await readFile(new URL('../src/sponsor-wallet.css', import.meta.url), 'utf8')
  assert.match(ownerTheme, /--owner-bg:\s*#090a0c/)
  assert.match(ownerTheme, /--owner-primary:\s*#d7b15e/)
  assert.match(sponsorTheme, /\.sponsor-card[\s\S]*background:linear-gradient\(145deg,rgba\(25,27,30/)
  assert.match(sponsorTheme, /\.sponsor-primary[\s\S]*#e2c16f/)
})
