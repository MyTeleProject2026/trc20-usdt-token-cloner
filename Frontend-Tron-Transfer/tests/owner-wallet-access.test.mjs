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
  assert.match(source, /One application login/i)
  assert.doesNotMatch(source, /privateKey|unlockOwnerWallet|owner-wallet-vault|signMessageV2|trx\.sign/)
})

test('one application session is restored and shared with the Sponsor workspace', async () => {
  const app = await read('App.jsx')
  const sponsor = await read('SponsorWalletManager.jsx')
  assert.match(app, /restoreApplicationSession/)
  assert.match(app, /Application authenticated/)
  assert.match(sponsor, /ownerAuth\.session\(\)/)
  assert.match(sponsor, /sponsorAuth\.session\(\)/)
  assert.match(sponsor, /onLogout/)
  assert.doesNotMatch(sponsor, /sharedOwnerPassword|unlockSponsorWalletVault|signSponsorTransaction|wallet\.privateKey/)
  assert.doesNotMatch(sponsor, /while this workspace is unlocked|Sponsor wallet is unlocked|Sponsor identity locked/)

})

test('Owner operations use the Render backend signer and have no separate confirmation control', async () => {
  const panel = await read('TRXMainnetPanel.jsx')
  assert.match(panel, /automaticExecutionEnabled/)
  assert.match(panel, /autoExecute: true/)
  assert.match(panel, /Send native TRX/)
  assert.match(panel, /Send official USDT/)
  assert.match(panel, /\/api\/owner\/operations\//)
  assert.match(panel, /\/confirm/)
  assert.doesNotMatch(panel, /\.trx\.sign\(|runLocalSignerAcceptance|Confirm exact operation &amp; submit|The Owner wallet signs locally|transaction-specific phrase is required/)

})

test('Sponsor operations are prepared, signed and broadcast by the Render backend without a local wallet', async () => {
  const sponsor = await read('SponsorWalletManager.jsx')
  assert.match(sponsor, /new TronWeb\(\{ fullHost: RESOURCE_API \+ '\/api\/tron\/mainnet\/rpc' \}\)/)
  assert.match(sponsor, /automaticExecutionAvailable/)
  assert.match(sponsor, /autoExecute: true/)
  assert.match(sponsor, /Render-managed Sponsor signer/)
  assert.doesNotMatch(sponsor, /sharedOwnerPassword|unlockSponsorWalletVault|signSponsorTransaction|wallet\.privateKey/)
})
