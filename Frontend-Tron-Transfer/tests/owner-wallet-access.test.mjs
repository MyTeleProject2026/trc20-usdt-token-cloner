import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src')
const read = path => readFile(resolve(root, path), 'utf8')

test('Owner application authentication does not import or unlock a browser wallet private key', async () => {
  const source = await read('OwnerWalletAccess.jsx')
  assert.match(source, /createManagedWalletAuthClient\(\{ role: 'owner' \}\)/)
  assert.match(source, /Sign in to application/)
  assert.match(source, /single application password/i)
  assert.doesNotMatch(source, /privateKey|unlockOwnerWallet|owner-wallet-vault|signMessageV2|trx\.sign/)
})

test('one application session is restored and shared with the Sponsor workspace', async () => {
  const app = await read('App.jsx')
  const sponsor = await read('SponsorWalletManager.jsx')
  assert.match(app, /restoreApplicationSession/)
  assert.match(app, /APPLICATION SESSION ACTIVE/)
  assert.match(sponsor, /ownerAuth\.session\(\)/)
  assert.match(sponsor, /sponsorAuth\.session\(\)/)
  assert.match(sponsor, /onLogout/)
  assert.doesNotMatch(sponsor, /sharedOwnerPassword|Sponsor private key|unlockSponsorWalletVault|signSponsorTransaction/)
})

test('Owner operations use the Render backend signer and have no separate confirmation control', async () => {
  const panel = await read('TRXMainnetPanel.jsx')
  assert.match(panel, /signingMode !== 'render-server'/)
  assert.match(panel, /automaticExecutionEnabled/)
  assert.match(panel, /autoExecute: true/)
  assert.doesNotMatch(panel, /\.trx\.sign\(|runLocalSignerAcceptance|Confirm exact operation &amp; submit/)
})

test('Sponsor operations are prepared, signed and broadcast by the Render backend without a local wallet', async () => {
  const sponsor = await read('SponsorWalletManager.jsx')
  assert.match(sponsor, /new TronWeb\(\{ fullHost: RESOURCE_API \+ '\/api\/tron\/mainnet\/rpc' \}\)/)
  assert.match(sponsor, /automaticExecutionAvailable/)
  assert.match(sponsor, /autoExecute: true/)
  assert.match(sponsor, /Render-managed Sponsor signer/)
  assert.doesNotMatch(sponsor, /signSponsorTransaction|privateKey|requestSponsorConfirmation|window\.confirm|sponsor-wallet-vault/)
})
