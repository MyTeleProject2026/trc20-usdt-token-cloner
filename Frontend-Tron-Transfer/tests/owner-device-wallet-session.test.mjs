import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Owner device restoration restores one application session and never a browser wallet', async () => {
  const ui = await readFile(new URL('../src/OwnerWalletAccess.jsx', import.meta.url), 'utf8')
  const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8')
  assert.ok(ui.includes('applicationAuth.session()'))
  assert.ok(ui.includes('Sign in once to access both Owner and Sponsor workspaces'))
  assert.ok(ui.includes("signerType: 'render-server-managed'"))
  assert.ok(app.includes('restoreApplicationSession'))
  assert.ok(app.includes('ownerAuthClient.session()'))
  assert.ok(app.includes('ownerAuthClient.logout()'))
  assert.doesNotMatch(ui + app, /hasOwnerDeviceWallet|unlockOwnerDeviceWallet|saveOwnerDeviceWallet|ownerAdminPassword/)
  assert.doesNotMatch(ui + app, /localStorage\.setItem\([^\n]*(?:password|privateKey)/i)
})
