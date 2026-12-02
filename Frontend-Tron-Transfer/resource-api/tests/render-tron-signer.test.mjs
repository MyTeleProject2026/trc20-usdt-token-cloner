import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SigningKey, computeAddress } from 'ethers'
import { TronWeb } from 'tronweb'
import { createRenderTronSigner, assertRenderSignerConfiguration } from '../render-tron-signer.mjs'

const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
const ownerKey = '0x' + '11'.repeat(32)
const sponsorKey = '0x' + '22'.repeat(32)
const addressFor = key => tronWeb.address.fromHex('41' + computeAddress(new SigningKey(key).publicKey).slice(2))
const OWNER = addressFor(ownerKey)
const SPONSOR = addressFor(sponsorKey)
const OTHER = addressFor('0x' + '33'.repeat(32))
const env = {
  TRON_RENDER_SIGNING_ENABLED: 'true',
  TRON_OWNER_ADDRESS: OWNER,
  SPONSOR_MAINNET_ADDRESS: SPONSOR,
  TRON_OWNER_PRIVATE_KEY: ownerKey,
  SPONSOR_MAINNET_PRIVATE_KEY: sponsorKey,
}

test('Render signer validates two distinct role keys against the existing Owner and Sponsor addresses', () => {
  const ownerConfig = assertRenderSignerConfiguration({ role: 'owner', env, tronWeb })
  const sponsorConfig = assertRenderSignerConfiguration({ role: 'sponsor', env, tronWeb })
  assert.equal(ownerConfig.expectedAddress, OWNER)
  assert.equal(sponsorConfig.expectedAddress, SPONSOR)
  assert.equal('privateKey' in ownerConfig, false)
  assert.equal('privateKey' in sponsorConfig, false)
  assert.throws(() => assertRenderSignerConfiguration({ role: 'admin', env, tronWeb }), error => error.code === 'RENDER_SIGNER_ROLE_INVALID')
})

test('Render signer fails closed when either role key is absent, shared, or mismatched', () => {
  assert.throws(() => assertRenderSignerConfiguration({ role: 'owner', env: { ...env, SPONSOR_MAINNET_PRIVATE_KEY: '' }, tronWeb }), /RENDER_SIGNER_KEY_NOT_CONFIGURED:sponsor/)
  assert.throws(() => assertRenderSignerConfiguration({ role: 'owner', env: { ...env, SPONSOR_MAINNET_PRIVATE_KEY: ownerKey }, tronWeb }), /RENDER_SIGNER_ROLE_KEYS_MUST_BE_DISTINCT/)
  assert.throws(() => assertRenderSignerConfiguration({ role: 'owner', env: { ...env, TRON_OWNER_ADDRESS: OTHER }, tronWeb }), /RENDER_OWNER_SIGNER_ADDRESS_MISMATCH/)
})

test('Render signer remains disabled unless the explicit Render signing flag is enabled', () => {
  assert.throws(() => assertRenderSignerConfiguration({ role: 'owner', env: { ...env, TRON_RENDER_SIGNING_ENABLED: 'false' }, tronWeb }), error => error.code === 'RENDER_SIGNING_DISABLED')
})

test('Owner and Sponsor signatures recover to their own addresses and preserve exact unsigned transaction bytes', async () => {
  const signer = await createRenderTronSigner({ env, tronWeb })
  const rawDataHex = '01'.repeat(32)
  const txID = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex')
  const transaction = { txID, raw_data_hex: rawDataHex, raw_data: { contract: [] } }
  const ownerIdentity = signer.verifyWalletIdentity('owner')
  const sponsorIdentity = signer.verifyWalletIdentity('sponsor')
  assert.equal(ownerIdentity.address, OWNER)
  assert.equal(sponsorIdentity.address, SPONSOR)
  assert.equal(ownerIdentity.broadcast, false)
  assert.equal(sponsorIdentity.broadcast, false)

  for (const [role, expectedAddress] of [['owner', OWNER], ['sponsor', SPONSOR]]) {
    const result = await signer.signPreparedTransaction({ role, transaction })
    assert.equal(result.signerAddress, expectedAddress)
    assert.equal(result.signedTransaction.txID, txID)
    assert.equal(result.signedTransaction.raw_data_hex, rawDataHex)
    assert.deepEqual(result.signedTransaction.raw_data, transaction.raw_data)
    assert.equal(result.signedTransaction.signature.length, 1)
    assert.match(result.signedTransaction.signature[0], /^[0-9a-f]{130}$/)
  }
  assert.equal(Object.hasOwn(transaction, 'signature'), false)
})

test('Render signer refuses a mutated or malformed prepared transaction', async () => {
  const signer = await createRenderTronSigner({ env, tronWeb })
  await assert.rejects(signer.signPreparedTransaction({ role: 'owner', transaction: { txID: 'bad', raw_data_hex: '01' } }), /RENDER_UNSIGNED_TRANSACTION_INVALID/)
  await assert.rejects(signer.signPreparedTransaction({ role: 'sponsor', transaction: { txID: 'a'.repeat(64), raw_data_hex: '01'.repeat(32) } }), /RENDER_UNSIGNED_TRANSACTION_ID_MISMATCH/)
})


test('Render Owner and Sponsor real-key acceptance signs a synthetic digest, recovers each address, and creates no transaction', async () => {
  const signer = await createRenderTronSigner({ env, tronWeb })
  for (const [role, expectedAddress] of [['owner', OWNER], ['sponsor', SPONSOR]]) {
    const result = signer.verifySigningCapability(role)
    assert.equal(result.role, role)
    assert.equal(result.address, expectedAddress)
    assert.equal(result.signatureRecoveryVerified, true)
    assert.equal(result.transactionCreated, false)
    assert.equal(result.broadcast, false)
    assert.match(result.digest, /^[0-9a-f]{64}$/)
    assert.equal('signature' in result, false)
    assert.equal('privateKey' in result, false)
  }
})


test('Render acceptance-only mode verifies both role keys while transaction signing remains disabled', async () => {
  const acceptanceEnv = {
    ...env,
    TRON_RENDER_SIGNING_ENABLED: 'false',
    TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED: 'true',
    TRON_KMS_SIGNING_ENABLED: 'false',
  }
  assert.throws(
    () => assertRenderSignerConfiguration({ role: 'owner', env: acceptanceEnv, tronWeb }),
    error => error.code === 'RENDER_SIGNING_DISABLED',
  )
  const signer = await createRenderTronSigner({ env: acceptanceEnv, tronWeb, acceptanceOnly: true })
  for (const [role, expectedAddress] of [['owner', OWNER], ['sponsor', SPONSOR]]) {
    const identity = signer.verifyWalletIdentity(role)
    assert.equal(identity.address, expectedAddress)
    assert.equal(identity.signingEnabled, false)
    assert.equal(identity.transactionSigned, false)
    assert.equal(identity.broadcast, false)
    const result = signer.verifySigningCapability(role)
    assert.equal(result.address, expectedAddress)
    assert.equal(result.signatureRecoveryVerified, true)
    assert.equal(result.transactionCreated, false)
    assert.equal(result.broadcast, false)
  }
  const rawDataHex = '01'.repeat(32)
  const txID = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex')
  await assert.rejects(
    signer.signPreparedTransaction({ role: 'owner', transaction: { txID, raw_data_hex: rawDataHex } }),
    error => error.code === 'RENDER_SIGNING_DISABLED',
  )
})

test('Render acceptance-only mode refuses when its explicit flag is absent', async () => {
  const acceptanceEnv = { ...env, TRON_RENDER_SIGNING_ENABLED: 'false', TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED: 'false' }
  const signer = await createRenderTronSigner({ env: acceptanceEnv, tronWeb, acceptanceOnly: true })
  assert.throws(() => signer.verifyWalletIdentity('owner'), error => error.code === 'RENDER_SIGNING_DISABLED')
  assert.throws(() => signer.verifySigningCapability('sponsor'), error => error.code === 'RENDER_SIGNING_DISABLED')
})
