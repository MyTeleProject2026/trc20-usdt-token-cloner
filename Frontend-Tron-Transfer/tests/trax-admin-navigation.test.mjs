import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('desktop sidebar and mobile bottom navigation expose all TRӾ admin pages', async () => {
  const app = await read('../src/App.jsx')
  const sidebar = await read('../src/TRAXSidebar.jsx')
  const mobile = await read('../src/MobileNavBar.jsx')
  const ids = ['home','monitor','profile','portfolio','deposit','deploy','issuance','credits','batch','pause','minting','transfers','ownership','history','balance','withdraw-trx','withdraw-usdt']
  for (const id of ids) assert.ok(app.includes("id: '" + id + "'"), 'missing page route: ' + id)
  assert.ok(sidebar.includes('trax-desktop-workspace-nav'))
  assert.ok(sidebar.includes('Owner workspace navigation') && sidebar.includes('Sponsor workspace navigation'))
  assert.ok(sidebar.includes('trax-sidebar-group-toggle') && sidebar.includes('expandedGroups'))
  assert.ok(sidebar.includes('collapsed'))
  assert.ok(sidebar.includes('Expand sidebar'))
  assert.ok(sidebar.includes('Collapse sidebar'))
  assert.ok(mobile.includes("const OWNER_PRIMARY = ['home', 'deploy', 'monitor', 'portfolio', 'profile']"))
  assert.ok(mobile.includes("const SPONSOR_PRIMARY = ['sponsor', 'sponsor-resources', 'sponsor-automation', 'sponsor-assets']"))
  assert.ok(mobile.includes('More workspace'))
  assert.ok(mobile.includes('role="dialog"'))
})

test('account security and pending-owner acceptance stay inside existing workflows without new navigation tabs', async () => {
  const app = await read('../src/App.jsx')
  const ownership = await read('../src/TRAXOwnershipControls.jsx')
  assert.ok(!app.includes("id: 'accept-ownership'"), 'pending-owner acceptance must not add a navigation page')
  assert.ok(!app.includes("id: 'account-security'"), 'account security must not add a navigation page')
  assert.ok(app.includes('ownerSecurityOpen') && app.includes('trax-topbar-security'), 'account security must open from existing Owner session controls')
  assert.ok(!app.includes('PendingOwnerAcceptance'), 'pending-owner acceptance must not be routed as a standalone page')
  assert.ok(ownership.includes("import PendingOwnerAcceptance from './PendingOwnerAcceptance.jsx'"))
  assert.ok(ownership.includes('<PendingOwnerAcceptance/>'), 'pending-owner acceptance must be embedded in Ownership transfer')
})

test('each TRӾ admin page is wired to the existing on-chain operation', async () => {
  const panel = await read('../src/TRXMainnetPanel.jsx')
  const app = await read('../src/App.jsx')
  const mesh = await read('../src/AetheriaMcpMesh.jsx')
  assert.ok(app.includes("activePage === 'home' ? <AetheriaMcpMesh"), 'Home must render AETHERIA Global MCP Mesh')
  assert.ok(mesh.includes("/health") && mesh.includes("/v1/resources/"), 'mesh must poll real API routes')
  assert.doesNotMatch(mesh, /tenergy|promo/i, 'Home monitoring must not expose external resource-claim integrations')
  assert.ok(mesh.includes('/api/mainnet/provider-health'), 'Home must independently verify Mainnet RPC providers')
  assert.ok(mesh.includes('/api/mainnet/explorer-health'), 'Home must independently verify TronScan explorer availability')
  assert.match(mesh, /Tatum Mainnet · primary RPC/)
  assert.match(mesh, /TronGrid Mainnet · fallback RPC/)
  assert.match(mesh, /TronScan Mainnet · explorer\/indexer/)
  assert.ok(mesh.includes('MCP EXECUTION ROUTER') && mesh.includes('FUNCTION RETURN BUS'), 'mesh must expose function and callback flows')
  assert.doesNotMatch(panel, /claimTenergyPromo|TEnergy|free energy promotion/i, 'Owner deployment must not expose external resource claims')
  for (const page of ['portfolio','deposit','deploy','issuance','credits','batch','pause','minting','transfers','ownership','history','balance']) {
    assert.ok(panel.includes("show('" + page + "')"), 'missing page rendering: ' + page)
  }
  for (const action of ['issueOwnerSupply','issueCredit','batchCredit','pause','unpauseTransfers','enableMinting','disableMinting','transfer']) {
    assert.ok(panel.includes('onClick={' + action + '}') || panel.includes('onClick={() => ' + action + '}') || panel.includes('onClick={'+action+'}'), 'missing action binding: ' + action)
  }
  assert.ok(panel.includes('<TRAXOwnershipControls'))
  assert.ok(panel.includes('<TRAXCreditHistory'))
  assert.ok(panel.includes('busy={busy}'))
})

test('TRӾ admin theme includes the bank-style responsive shell and reduced-motion support', async () => {
  const css = await read('../src/styles.css')
  assert.ok(css.includes('.trax-admin-shell'))
  assert.ok(css.includes('.trax-sidebar'))
  assert.ok(css.includes('.trax-mobile-nav'))
  assert.ok(css.includes('.trax-mobile-sheet'))
  assert.ok(css.includes('@media(prefers-reduced-motion:reduce)'))
})

test('TRӾ metadata checks and price labels match the requested token identity', async () => {
  const panel = await read('../src/TRXMainnetPanel.jsx')
  const helper = await read('../src/trax-mainnet.mjs')
  const contract = await read('../../contracts/Restricted1TRAX.sol')
  const pricing = await read('../src/trax-pricing.mjs')
  assert.ok(contract.includes('string public constant symbol = unicode"TRӾ";'))
  assert.ok(helper.includes("String(symbol) !== 'TRӾ'"))
  assert.ok(panel.includes("symbol === 'TRӾ'"))
  assert.match(panel, /Market price .+formatUsd/)
  assert.match(panel, /No verified TRӾ market quote/)
  assert.ok(pricing.includes('traxReferenceUsd: null'))
  assert.ok(pricing.includes('no verified TRӾ market quote'))
})


test('Owner and Sponsor wallet workspaces have separate navigation contexts', async () => {
  const app = await read('../src/App.jsx')
  const mobile = await read('../src/MobileNavBar.jsx')
  assert.ok(app.includes("const sponsorWorkspace = activePage.startsWith('sponsor')"))
  assert.ok(app.includes("NAV_ITEMS.filter(item => item.id.startsWith('sponsor'))"))
  assert.ok(app.includes('Owner workspace') && app.includes('Sponsor workspace'))
  assert.ok(app.includes('workspace={sponsorWorkspace ? "sponsor" : "owner"}'))
  assert.ok(mobile.includes('trax-mobile-nav-sponsor'))
  assert.ok(mobile.includes("choose('home')"))
})

test('workspace layout has responsive desktop, tablet and mobile breakpoints', async () => {
  const css = await read('../src/styles.css')
  assert.ok(css.includes('.trax-workspace-switch'))
  assert.ok(css.includes('@media(max-width:1100px)'))
  assert.ok(css.includes('@media(max-width:900px) and (min-width:721px)'))
  assert.ok(css.includes('@media(max-width:720px)'))
  assert.ok(css.includes('trax-mobile-nav-sponsor'))
})


test('Sponsor workspace exposes independent Overview, Resources, Automation and Activity sections', async () => {
  const app = await read('../src/App.jsx')
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const mobile = await read('../src/MobileNavBar.jsx')
  const css = await read('../src/sponsor-wallet.css')
  const exchangeCss = await read('../src/exchange-experience.css')
  for (const id of ['sponsor','sponsor-assets','sponsor-resources','sponsor-automation','sponsor-activity']) {
    assert.ok(app.includes("id: '" + id + "'"), 'missing Sponsor workspace route: ' + id)
  }
  assert.ok(app.includes("activePage.startsWith('sponsor')"))
  assert.ok(app.includes('<SponsorWalletManager activePage={activePage}'))
  for (const id of ['sponsor-assets','sponsor-resources','sponsor-automation','sponsor-activity']) assert.ok(sponsor.includes('id="' + id + '"'))
  assert.ok(sponsor.includes('sponsor-workspace-context'))
  assert.ok(mobile.includes('Sponsor workspace navigation') && mobile.includes('primary.map') && mobile.includes('secondaryGroups.map'))
  assert.ok(exchangeCss.includes('.sponsor-workspace-context') && css.includes('@media(max-width:720px)'))
})

test('Sponsor pages mount only the active section and expose actionable render diagnostics', async () => {
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const app = await read('../src/App.jsx')
  for (const [id, route] of [['sponsor-assets','sponsor-assets'],['sponsor-resources','sponsor-resources'],['sponsor-automation','sponsor-automation'],['sponsor-activity','sponsor-activity']]) {
    assert.ok(sponsor.includes(`activePage === "${route}" && <section id="${id}"`), id + ' must mount only when active')
    assert.ok(!new RegExp(`<section id="${id}"[^>]*hidden=`).test(sponsor), id + ' must not stay mounted while hidden')
  }
  assert.ok(app.includes('this.state.message') && app.includes('Diagnostic:'), 'error boundary must expose a useful render diagnostic')
  assert.ok(app.includes("this.props.onNavigate('sponsor')"), 'error boundary must offer recovery navigation')
})
test('premium workspace layer preserves reduced motion and mobile Sponsor tabs', async () => {
  const css = await read('../src/styles.css')
  const exchangeCss = await read('../src/exchange-experience.css')
  assert.ok(css.includes('TRON TRANSFER Signature Edition'))
  assert.ok(css.includes('@media(max-width:720px)'))
  assert.ok(css.includes('@media(prefers-reduced-motion:reduce)'))
  assert.ok(exchangeCss.includes('.sponsor-workspace-context'))
})


test('workspace routes are deep-linkable and browser history restores the selected page', async () => {
  const app = await read('../src/App.jsx')
  assert.ok(app.includes('function pageFromLocation()'))
  assert.ok(app.includes('const candidate = window.location.hash.replace('))
  assert.ok(app.includes("window.addEventListener('popstate', syncFromLocation)"))
  assert.ok(app.includes("window.addEventListener('hashchange', syncFromLocation)"))
  assert.ok(app.includes("window.history.pushState({ tronTransferPage: activePage }, '', nextHash)"))
  assert.ok(app.includes('id="trax-workspace-main"'))
})

test('desktop sidebar clearly identifies the active workspace context', async () => {
  const sidebar = await read('../src/TRAXSidebar.jsx')
  assert.ok(sidebar.includes('SPONSOR TREASURY · MAINNET'))
  assert.ok(sidebar.includes('OWNER CONTROL · MAINNET'))
  assert.ok(sidebar.includes('Sponsor workspace navigation'))
  assert.ok(sidebar.includes('Owner workspace navigation'))
})


test('Sponsor Activity reads authenticated durable ledger records separately from local browser history', async () => {
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const api = await read('../resource-api/sponsor-api.mjs')
  assert.ok(sponsor.includes("'/api/sponsor/operations?limit=50'"))
  assert.ok(sponsor.includes("createManagedWalletAuthClient({ role: 'sponsor'"))
  assert.ok(sponsor.includes('Both workspaces consume the same Owner application session.'))
  assert.ok(sponsor.includes('address resolution remains independent and the backend selects its own key.'))
  assert.ok(sponsor.includes('credentials: \'include\''))
  assert.ok(sponsor.includes('confirmPhrase: intent.confirmationPhrase'))
  assert.ok(sponsor.includes('body: { operationReference }'))
  assert.doesNotMatch(sponsor, /signedTransaction\\s*:/)
  assert.ok(sponsor.includes("signerType: 'render-server-sponsor'"), 'Sponsor session must resolve the backend-managed Sponsor identity')
  assert.doesNotMatch(sponsor, /wallet\?\.privateKey|createSponsorTronWeb|signSponsorTransaction/)
  const operationStart = sponsor.indexOf('async function submitResourceTransaction')
  const operationEnd = sponsor.indexOf('async function runResourceAutomation', operationStart)
  const operationSource = sponsor.slice(operationStart, operationEnd)
  assert.ok(!operationSource.includes('wallet.privateKey'), 'the local private key must not be included in Sponsor API request bodies')
  assert.ok(!operationSource.includes('privateKey:'), 'the Sponsor API request body must not contain a privateKey field')
  assert.ok(sponsor.includes('durableOperations'))
  assert.ok(sponsor.includes('Refresh durable ledger'))
  assert.ok(sponsor.includes('Local browser history is shown separately'))
  assert.ok(sponsor.includes("setDurableOperations([])") && sponsor.includes("setDurableLedgerState('idle')"), 'clear previous wallet ledger records on lock or account change')
  assert.ok(api.includes("req.method === 'GET' && path === '/api/sponsor/operations'"))
  assert.ok(api.includes('WHERE sponsor_address=$1 ORDER BY created_at DESC LIMIT $2'))
})


test('Owner and Sponsor workspaces mount exclusively so inactive page effects cannot execute', async () => {
  const app = await read('../src/App.jsx')
  assert.match(app, /\{sponsorWorkspace\s*\? <SponsorWorkspaceErrorBoundary/)
  assert.match(app, /: <OwnerWorkspaceErrorBoundary/)
  assert.doesNotMatch(app, /<div hidden=\{!sponsorWorkspace\}/)
  assert.doesNotMatch(app, /<div hidden=\{sponsorWorkspace\}/)
  assert.match(app, /workspaceActive/)
  assert.doesNotMatch(app, /ownerAdminPassword/)
})

test('Owner withdrawals are split into dedicated Native TRX and official USDT pages', async () => {
  const app = await read('../src/App.jsx')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  const css = await read('../src/exchange-experience.css')
  assert.ok(app.includes("id: 'withdraw-trx'"))
  assert.ok(app.includes("id: 'withdraw-usdt'"))
  assert.ok(panel.includes("show('withdraw-trx') && <div className=\"trax-actions\" aria-label=\"Native TRX withdrawal\""))
  assert.ok(panel.includes("show('withdraw-usdt') && <div className=\"trax-actions\" aria-label=\"Official USDT withdrawal\""))
  assert.ok(panel.includes("onNavigate?.('withdraw-trx')") && panel.includes("onNavigate?.('withdraw-usdt')"))
  assert.ok(css.includes('.trax-withdrawal-chooser') && css.includes('@media(max-width:720px)'))
})

test('Owner Home is a compact live overview and the Monitor exposes nine focused live sections', async () => {
  const app = await read('../src/App.jsx')
  const mesh = await read('../src/AetheriaMcpMesh.jsx')
  const css = await read('../src/aetheria-mcp-mesh.css')
  for (const id of ['home','deploy','monitor','portfolio','profile']) assert.ok(app.includes("id: '" + id + "'"))
  assert.ok(app.includes('compact/>'), 'Home must render the compact observability overview')
  for (const label of ['SERVICE TOPOLOGY','MCP EXECUTION ROUTER','LIVE INFRASTRUCTURE','MAINNET CONNECTION','TRON MAINNET RESOURCE HUB','RENDER TELEMETRY','EXTERNAL UPTIME','CONFIRMED CHAIN ACTIVITY','FUNCTION RETURN BUS']) {
    assert.ok(mesh.includes(label), 'missing monitor section ' + label)
  }
  assert.ok(mesh.includes('am-monitor-tabs') && mesh.includes('setMonitorView'))
  assert.ok(mesh.includes("onNavigate?.('monitor')"))
  assert.ok(css.includes('.aetheria-mesh.compact') && css.includes('.aetheria-mesh.focused[data-view='))
})

test('Assets overview shortcuts open separate existing Deposit, Withdraw, History, Ownership and Balance pages', async () => {
  const app = await read('../src/App.jsx')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  assert.ok(app.includes("id: 'deposit'"))
  assert.ok(panel.includes("show('deposit') && <WalletDepositPanel"))
  for (const [label,route] of [['Deposit','deposit'],['Withdraw','withdraw'],['Credit history','history'],['Ownership transfer','ownership'],['External balance','balance']]) {
    assert.ok(panel.includes("['" + label + "','" + route + "'"), 'missing Assets shortcut to ' + route)
  }
  assert.ok(panel.includes('trax-asset-shortcuts'))
})

test('Sponsor refresh preserves 429/503 retry metadata and applies a bounded cooldown', async () => {
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  assert.ok(sponsor.includes('limited.status = error.status'))
  assert.ok(sponsor.includes('limited.retryAfterSeconds = error.retryAfterSeconds || 15'))
  assert.ok(sponsor.includes('refreshCooldownUntil.current - Date.now()'))
  assert.ok(sponsor.includes('Math.max(15, Math.min(300, Number(error.retryAfterSeconds || 30)))'))
})


test('mobile navigation grid fits the five Owner destinations plus More and the Sponsor destinations plus More', async () => {
  const mobile = await read('../src/MobileNavBar.jsx')
  const css = await read('../src/exchange-experience.css')
  assert.ok(mobile.includes("const OWNER_PRIMARY = ['home', 'deploy', 'monitor', 'portfolio', 'profile']"))
  assert.ok(mobile.includes("const SPONSOR_PRIMARY = ['sponsor', 'sponsor-resources', 'sponsor-automation', 'sponsor-assets']"))
  assert.match(css, /\.trax-mobile-nav:not\(\.trax-mobile-nav-sponsor\)\s*\{\s*grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/)
  assert.match(css, /\.trax-mobile-nav\.trax-mobile-nav-sponsor\s*\{\s*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/)
  assert.ok(mobile.includes('aria-expanded={moreOpen}') && mobile.includes('secondaryGroups.map'))
})


test('exchange workspace uses one graphite-and-gold accent system across navigation and operation surfaces', async () => {
  const css = await read('../src/exchange-experience.css')
  assert.ok(css.includes('--x-gold:#d7b15e'))
  assert.ok(css.includes('--x-gold-bright:#e8c978'))
  assert.ok(css.includes('.trax-admin-shell .trax-page-heading'))
  assert.ok(css.includes('.owner-vault-primary'))
  assert.ok(css.includes('.trax-mobile-nav button.active'))
  assert.ok(css.includes('.trax-receipt-open'))
})
