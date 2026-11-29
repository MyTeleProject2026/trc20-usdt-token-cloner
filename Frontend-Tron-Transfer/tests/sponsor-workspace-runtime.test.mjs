import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../src/SponsorWalletManager.jsx', import.meta.url), 'utf8')
const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('Sponsor resource-derived values are initialized before effects reference them', () => {
  const derived = source.indexOf('const energyTargetValid =')
  const effect = source.indexOf('if (!wallet || !snapshot || !energyTargetValid || !bandwidthTargetValid)')
  assert.ok(derived >= 0 && effect > derived)
  for (const name of ['bandwidthTargetValid', 'ownerEnergyDeficit', 'ownerBandwidthDeficit']) {
    assert.ok(source.indexOf(`const ${name} =`) < effect, name + ' must be initialized before the resource alert effect')
  }
})

test('Sponsor workspace routes remain isolated and addressable', async () => {
  const app = await read('../src/App.jsx')
  assert.match(source, /function SponsorWalletManager\(\{\s*activePage\s*=\s*'sponsor'/)
  for (const route of ['sponsor', 'sponsor-assets', 'sponsor-resources', 'sponsor-automation', 'sponsor-activity']) {
    assert.ok(app.includes(`id: '${route}'`) || source.includes(`activePage === "${route}"`), route + ' route must remain available')
  }
  assert.ok(source.includes('if (!workspaceActive) return'))
  assert.ok(source.includes('recordActivity, workspaceActive'))
  assert.doesNotMatch(source, /scrollIntoView/)
})

test('Sponsor workspace render failures remain isolated and preserve transaction recovery guidance', async () => {
  const app = await read('../src/App.jsx')
  assert.match(app, /class SponsorWorkspaceErrorBoundary extends React\.Component/)
  assert.match(app, /Check the durable Sponsor ledger and solidified Mainnet receipt before retrying/)
  assert.match(app, /Show Sponsor component trace for support/)
  assert.match(app, /Show Sponsor JavaScript stack for support/)
})

test('Owner and Sponsor workspaces share one application authentication session', async () => {
  const app = await read('../src/App.jsx')
  const access = await read('../src/OwnerWalletAccess.jsx')
  assert.match(app, /restoreApplicationSession/)
  assert.match(app, /ownerAuthClient\.session\(\)/)
  assert.match(app, /Application authenticated/)
  assert.match(access, /One application login/)
  assert.match(access, /Your application session authorizes both workspaces/)
  assert.match(source, /ownerAuth\.session\(\)/)
  assert.match(source, /sponsorAuth\.session\(\)/)
  assert.match(source, /Restore Sponsor workspace access from the shared application session/)
  assert.doesNotMatch(source, /sharedOwnerPassword|ownerAdminPassword|sponsorAuth\.login\(|sponsorAuth\.changePassword\(|sponsorAuth\.recoverPassword\(/)
})

test('Sponsor API mutations use the shared tron_app_csrf token rather than a Sponsor-specific cookie', () => {
  assert.match(source, /tron_app_csrf/)
  assert.doesNotMatch(source, /tron_sponsor_csrf/)
  assert.match(source, /csrfToken: applicationCsrfToken/)
  assert.match(source, /csrf: true/)
})

test('Sponsor workspace uses a read-only Resource API TronWeb client and no browser private key', () => {
  assert.match(source, /new TronWeb\(\{ fullHost: RESOURCE_API \+ '\/api\/tron\/mainnet\/rpc' \}\)/)
  assert.doesNotMatch(source, /wallet\?\.privateKey|wallet\.privateKey|createSponsorTronWeb|signSponsorTransaction|\.trx\.sign\(/)
  assert.match(source, /Render-managed Sponsor signer · backend only/)
})

test('Sponsor signer acceptance verifies the backend key without creating or broadcasting a transaction', () => {
  assert.match(source, /sponsorAuth\.signerIdentity\(\)/)
  assert.match(source, /result\.broadcast !== false/)
  assert.match(source, /result\.transactionCreated !== false/)
  assert.match(source, /No transaction was created or broadcast/)
})

test('Sponsor operations automatically prepare, Render-sign and submit without a second confirmation', () => {
  const start = source.indexOf('async function submitResourceTransaction(')
  const end = source.indexOf('async function runResourceAutomation(', start)
  assert.ok(start >= 0 && end > start)
  const workflow = source.slice(start, end)
  assert.match(workflow, /\/api\/sponsor\/intent/)
  assert.match(workflow, /\/api\/sponsor\/operations\/prepare/)
  assert.match(workflow, /\/api\/sponsor\/operations\/submit/)
  assert.match(workflow, /autoExecute: true/)
  assert.match(workflow, /csrfToken: applicationCsrfToken/)
  assert.doesNotMatch(workflow, /requestSponsorConfirmation|confirmationPhrase|confirmPhrase|window\.confirm|signSponsorTransaction|\.trx\.sign\(/)
  assert.match(source, /automaticExecutionAvailable/)
  assert.match(source, /The Render backend signs the exact prepared transaction/)
})

test('Sponsor automatic provisioning is blocked unless the server reports every execution gate ready', () => {
  assert.match(source, /sponsorApiStatus\?\.automaticExecutionAvailable !== true/)
  assert.match(source, /configured Render Sponsor signer, automatic-execution flag and explicit Mainnet release configuration/)
  assert.match(source, /The planner chooses only the next safe stake or delegation action from a fresh Mainnet snapshot/)
})

test('Owner Admin ledger controls reuse the same application session and retain explicit administrative safeguards', () => {
  const start = source.indexOf('async function ensureOwnerAdmin()')
  const end = source.indexOf('async function enrollSponsorWallet()', start)
  assert.ok(start >= 0 && end > start)
  const admin = source.slice(start, end)
  assert.match(admin, /ownerAuth\.session\(\)/)
  assert.match(admin, /OWNER_ADMIN_SESSION_REQUIRED/)
  assert.match(admin, /ownerAuth\.apiRequest\('\/api\/sponsor\/ledger\/bootstrap'/)
  assert.match(admin, /ownerAuth\.apiRequest\(paused \? '\/api\/sponsor\/ledger\/pause' : '\/api\/sponsor\/ledger\/release'/)
  assert.match(source, /same application session · guarded ledger administration only/)
  assert.match(source, /Both workspaces use the same application session and CSRF proof/)
  assert.doesNotMatch(source, /Owner Admin password|Owner Admin password re-entry|Sponsor account password/)
})

test('Sponsor identity enrollment is a one-time setup token, not a second account login', () => {
  const start = source.indexOf('async function enrollSponsorWallet()')
  const end = source.indexOf('useEffect(() => {', start)
  assert.ok(start >= 0 && end > start)
  const enrollment = source.slice(start, end)
  assert.match(enrollment, /one-time bootstrap token/)
  assert.match(enrollment, /ownerAuth\.session\(\)/)
  assert.match(enrollment, /sponsorAuth\.enroll\('', sponsorEnrollmentToken\.trim\(\), ''\)/)
  assert.match(enrollment, /sponsorAuth\.session\(\)/)
  assert.doesNotMatch(enrollment, /sponsorAuth\.login\(|password:/)
  assert.match(source, /One-time Sponsor enrollment token/)
  assert.match(source, /not a second password or recurring workspace login/)
})

test('Application logout clears Sponsor workspace state without a separate Sponsor logout', () => {
  assert.match(source, /const lockWallet = useCallback\(\(\) => \{ onLogout\(\) \}/)
  assert.match(source, /Sign out of application/)
  assert.match(source, /Application session inactive · Sponsor identity locked/)
  assert.doesNotMatch(source, /sponsorAuth\.logout\(|revokeSponsorSession|revokeOtherSponsorSessions/)
})

test('Sponsor durable activity receipts distinguish prepared, broadcast and solidified states', () => {
  assert.match(source, /source: 'durable ledger'/)
  assert.match(source, /sponsor-receipt-sheet/)
  assert.match(source, /Solidified block/)
  assert.match(source, /verified solidified Mainnet receipt/)
  assert.match(source, /broadcast-pending-verification/)
})

test('Owner and Sponsor workspace themes retain the graphite-and-gold design system', async () => {
  const ownerTheme = await read('../src/owner-admin-redesign.css')
  const sponsorTheme = await read('../src/sponsor-wallet.css')
  assert.match(ownerTheme, /--owner-bg:\s*#090a0c/)
  assert.match(ownerTheme, /--owner-primary:\s*#d7b15e/)
  assert.match(sponsorTheme, /\.sponsor-card[\s\S]*background:linear-gradient\(145deg,rgba\(25,27,30/)
  assert.match(sponsorTheme, /\.sponsor-primary[\s\S]*#e2c16f/)
})
