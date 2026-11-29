import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('Owner workspace no longer imports or unlocks a browser-side wallet vault', async () => {
  const ui = await read('../src/OwnerWalletAccess.jsx')
  const app = await read('../src/App.jsx')
  const panel = await read('../src/TRXMainnetPanel.jsx')
  const pending = await read('../src/PendingOwnerAcceptance.jsx')
  const pendingSigner = await read('../src/pending-owner-ephemeral-signer.mjs')
  assert.match(ui, /One application login/)
  assert.match(ui, /Your application session authorizes both workspaces/)
  assert.match(app, /render-server-managed/)
  assert.match(app, /restoreApplicationSession/)
  assert.match(app, /ownerAuthClient\.session\(\)/)
  assert.match(panel, /autoExecute: true/)
  assert.match(panel, /automaticExecutionEnabled/)
  assert.doesNotMatch(ui + app + panel, /owner-wallet-vault|encrypted-local-owner-vault|unlockOwnerWalletVault|saveOwnerWalletVault|wallet\.privateKey|signer\.trx\.sign/)
  assert.match(pending, /pending-owner-ephemeral-signer/)
  assert.match(pendingSigner, /createPendingOwnerTronWeb/)
  assert.doesNotMatch(pendingSigner, /localStorage|sessionStorage|saveOwnerWalletVault|unlockOwnerWalletVault/)
})
