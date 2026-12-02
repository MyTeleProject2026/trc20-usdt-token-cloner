import { createHash, randomBytes } from 'node:crypto'
import { SigningKey, computeAddress } from 'ethers'
import { recoverTronKmsSignature } from './kms-tron-signer.mjs'

const ROLE_CONFIG = Object.freeze({
  owner: Object.freeze({ keyEnv: 'TRON_OWNER_PRIVATE_KEY', addressEnv: 'TRON_OWNER_ADDRESS' }),
  sponsor: Object.freeze({ keyEnv: 'SPONSOR_MAINNET_PRIVATE_KEY', addressEnv: 'SPONSOR_MAINNET_ADDRESS' }),
})
const TXID = /^[0-9a-f]{64}$/i
const PRIVATE_KEY = /^(?:0x)?[0-9a-f]{64}$/i

function fail(code, status = 503) {
  throw Object.assign(new Error(code), { code, status })
}

function normalizePrivateKey(value, role) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!PRIVATE_KEY.test(raw)) fail('RENDER_SIGNER_KEY_NOT_CONFIGURED:' + role, 503)
  return '0x' + raw.replace(/^0x/i, '').toLowerCase()
}

function addressFromPrivateKey(privateKey, tronWeb) {
  const evmAddress = computeAddress(new SigningKey(privateKey).publicKey)
  return tronWeb.address.fromHex('41' + evmAddress.slice(2))
}

function resolveRenderSignerConfiguration({ role, env = process.env, enabled = env.TRON_RENDER_SIGNING_ENABLED === 'true', acceptanceOnly = false, tronWeb } = {}) {
  if (!ROLE_CONFIG[role]) fail('RENDER_SIGNER_ROLE_INVALID', 400)
  if (!enabled && !(acceptanceOnly && env.TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED === 'true')) fail('RENDER_SIGNING_DISABLED', 423)
  if (!tronWeb?.address?.fromHex) fail('RENDER_SIGNER_TRON_ADAPTER_REQUIRED', 503)

  const ownerAddress = String(env.TRON_OWNER_ADDRESS || env.TRON_OWNER_WALLET_ADDRESS || '').trim()
  const sponsorAddress = String(env.SPONSOR_MAINNET_ADDRESS || '').trim()
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(ownerAddress)
    || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(sponsorAddress)
    || ownerAddress === sponsorAddress) fail('RENDER_SIGNER_WALLET_IDENTITIES_INVALID', 503)

  const ownerPrivateKey = normalizePrivateKey(env.TRON_OWNER_PRIVATE_KEY, 'owner')
  const sponsorPrivateKey = normalizePrivateKey(env.SPONSOR_MAINNET_PRIVATE_KEY, 'sponsor')
  if (ownerPrivateKey === sponsorPrivateKey) fail('RENDER_SIGNER_ROLE_KEYS_MUST_BE_DISTINCT', 503)

  const derivedOwner = addressFromPrivateKey(ownerPrivateKey, tronWeb)
  const derivedSponsor = addressFromPrivateKey(sponsorPrivateKey, tronWeb)
  if (derivedOwner !== ownerAddress) fail('RENDER_OWNER_SIGNER_ADDRESS_MISMATCH', 503)
  if (derivedSponsor !== sponsorAddress) fail('RENDER_SPONSOR_SIGNER_ADDRESS_MISMATCH', 503)

  return Object.freeze({
    role,
    expectedAddress: role === 'owner' ? ownerAddress : sponsorAddress,
    privateKey: role === 'owner' ? ownerPrivateKey : sponsorPrivateKey,
  })
}

export function assertRenderSignerConfiguration(options = {}) {
  const config = resolveRenderSignerConfiguration(options)
  return Object.freeze({ role: config.role, expectedAddress: config.expectedAddress })
}

export async function createRenderTronSigner({ env = process.env, tronWeb, acceptanceOnly = false } = {}) {
  if (!tronWeb?.address?.fromHex) throw new TypeError('A Mainnet TronWeb address adapter is required')

  function verifyWalletIdentity(role) {
    const config = resolveRenderSignerConfiguration({ role, env, tronWeb, ...(acceptanceOnly ? { enabled: false, acceptanceOnly: true } : {}) })
    return Object.freeze({
      role,
      address: config.expectedAddress,
      signingEnabled: env.TRON_RENDER_SIGNING_ENABLED === 'true',
      transactionSigned: false,
      broadcast: false,
      custody: 'render-server-environment-secret',
    })
  }

  function verifySigningCapability(role) {
    const config = resolveRenderSignerConfiguration({ role, env, tronWeb, ...(acceptanceOnly ? { enabled: false, acceptanceOnly: true } : {}) })
    const challenge = randomBytes(32)
    const digest = createHash('sha256')
      .update('TRON_TRANSFER_RENDER_SIGNER_ACCEPTANCE:')
      .update(role)
      .update(':')
      .update(config.expectedAddress)
      .update(':')
      .update(challenge)
      .digest('hex')
    const signature = new SigningKey(config.privateKey).sign('0x' + digest)
    const recoveredSignature = recoverTronKmsSignature({
      digest, r: signature.r, s: signature.s,
      expectedAddress: config.expectedAddress, tronWeb,
    })
    if (!/^[0-9a-f]{130}$/i.test(recoveredSignature)) fail('RENDER_SIGNER_SELF_TEST_SIGNATURE_INVALID', 502)
    return Object.freeze({
      role,
      address: config.expectedAddress,
      digest,
      signatureRecoveryVerified: true,
      transactionCreated: false,
      broadcast: false,
    })
  }

  async function signPreparedTransaction({ role, transaction } = {}) {
    const config = resolveRenderSignerConfiguration({ role, env, tronWeb })
    if (!transaction || typeof transaction !== 'object' || Array.isArray(transaction)
      || !TXID.test(String(transaction.txID || ''))
      || !/^(?:[0-9a-f]{2})+$/i.test(String(transaction.raw_data_hex || ''))
      || (Array.isArray(transaction.signature) && transaction.signature.length)) {
      fail('RENDER_UNSIGNED_TRANSACTION_INVALID', 409)
    }
    const digest = createHash('sha256').update(Buffer.from(transaction.raw_data_hex, 'hex')).digest('hex')
    if (digest !== String(transaction.txID).toLowerCase()) fail('RENDER_UNSIGNED_TRANSACTION_ID_MISMATCH', 409)

    const signingKey = new SigningKey(config.privateKey)
    const signature = signingKey.sign('0x' + digest)
    const recovered = recoverTronKmsSignature({
      digest,
      r: signature.r,
      s: signature.s,
      expectedAddress: config.expectedAddress,
      tronWeb,
    })
    const signedTransaction = { ...structuredClone(transaction), signature: [recovered] }
    if (signedTransaction.txID !== transaction.txID
      || signedTransaction.raw_data_hex !== transaction.raw_data_hex) {
      fail('RENDER_SIGNED_TRANSACTION_MUTATED', 502)
    }
    return Object.freeze({
      signedTransaction,
      signerAddress: config.expectedAddress,
      digest,
      custody: 'render-server-environment-secret',
    })
  }

  return Object.freeze({ signPreparedTransaction, verifyWalletIdentity, verifySigningCapability })
}
