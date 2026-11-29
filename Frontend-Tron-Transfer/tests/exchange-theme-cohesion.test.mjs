import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('one final graphite-and-gold theme loads after all legacy frontend styles', async () => {
  const entry = await read('../src/main.jsx')
  const theme = await read('../src/exchange-theme-final.css')
  const imports = [
    "import './styles.css'",
    "import './owner-console-refresh.css'",
    "import './exchange-experience.css'",
    "import './exchange-theme-final.css'",
  ]
  let last = -1
  for (const item of imports) {
    const index = entry.indexOf(item)
    assert.ok(index > last, item + ' must load in cascade order')
    last = index
  }
  for (const token of ['--owner-bg:#090a0d','--owner-primary:#c89b48','--x-blue:#c89b48','--x-green:#58bd91']) {
    assert.ok(theme.includes(token), 'missing unified theme token: ' + token)
  }
  for (const selector of ['.trax-sidebar','.trax-admin-topbar','.trax-mobile-nav','.sponsor-card','.panel','.primary-button','.sponsor-primary','.trax-mobile-sheet']) {
    assert.ok(theme.includes(selector), 'missing final theme coverage: ' + selector)
  }
  assert.ok(theme.includes('@media(max-width:720px)'), 'mobile layout overrides must remain present')
  assert.ok(theme.includes('grid-template-columns:repeat(5,minmax(0,1fr))!important'), 'Sponsor mobile navigation must fit four primary tabs plus More')
  assert.ok(theme.includes('@media(prefers-reduced-motion:reduce)'), 'reduced motion must remain supported')
})

test('exchange theme changes presentation only and retains existing Owner and Sponsor operation components', async () => {
  const app = await read('../src/App.jsx')
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  for (const route of ['home','monitor','portfolio','deposit','deploy','issuance','credits','batch','pause','minting','transfers','ownership','history','balance','withdraw-trx','withdraw-usdt']) {
    assert.ok(app.includes("id: '" + route + "'"), 'missing existing Owner route: ' + route)
  }
  for (const route of ['sponsor','sponsor-assets','sponsor-resources','sponsor-automation','sponsor-activity']) {
    assert.ok(app.includes("id: '" + route + "'"), 'missing existing Sponsor route: ' + route)
  }
  assert.ok(sponsor.includes('automaticExecutionAvailable'))
  assert.ok(sponsor.includes('autoExecute: true'))
  assert.doesNotMatch(sponsor, /requestSponsorConfirmation|signSponsorTransaction|confirmationRequest|\.trx\.sign\(/)
  assert.ok(panel.includes('issueOwnerSupply') && panel.includes('batchCredit') && panel.includes('unpauseTransfers'))
})
