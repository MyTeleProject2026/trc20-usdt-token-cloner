import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('Owner and Sponsor signer acceptance checks use the shared application session and Render backend', async () => {
  const owner = await read('../src/TRXMainnetPanel.jsx')
  const sponsor = await read('../src/SponsorWalletManager.jsx')
  const api = await read('../resource-api/wallet-signer-acceptance-api.mjs')
  assert.match(owner, /verifyManagedOwnerSigner/)
  assert.match(owner, /wallet\.authClient\.signerIdentity\(\)/)
  assert.match(sponsor, /verifyManagedSponsorSigner/)
  assert.match(sponsor, /sponsorAuth\.signerIdentity\(\)/)
  assert.match(api, /managedSigner\.verifyWalletIdentity\(role\)/)
  assert.match(api, /managedSigner\.verifySigningCapability\(role\)/)
  assert.match(api, /signatureRecoveryVerified !== true/)
  assert.match(api, /transactionCreated: false/)
  assert.match(api, /transactionSigned: false/)
  assert.match(api, /broadcast: false/)
  assert.match(api, /privateKeyReceived: false/)
  assert.match(api, /privateKeyStored: false/)
  assert.match(api, /render-server-non-broadcast-sign-test/)
  assert.doesNotMatch(owner + sponsor + api, /runLocalSignerAcceptance|signMessageV2|wallet\.trx\.sign|signSponsorTransaction/)
})

test('Render signer acceptance is role-separated and fails closed when the configured identity does not match', async () => {
  const api = await read('../resource-api/wallet-signer-acceptance-api.mjs')
  const signer = await read('../resource-api/render-tron-signer.mjs')
  assert.match(api, /authenticateOwnerSession/)
  assert.match(api, /authenticateSponsorSession/)
  assert.match(api, /configured\?\.identitiesDistinct !== true/)
  assert.match(api, /RENDER_MANAGED_SIGNER_ADDRESS_MISMATCH/)
  assert.match(api, /RENDER_SIGNER_SIGNATURE_RECOVERY_TEST_FAILED/)
  assert.match(signer, /RENDER_OWNER_SIGNER_ADDRESS_MISMATCH/)
  assert.match(signer, /RENDER_SPONSOR_SIGNER_ADDRESS_MISMATCH/)
  assert.match(signer, /RENDER_SIGNER_ROLE_KEYS_MUST_BE_DISTINCT/)
})
