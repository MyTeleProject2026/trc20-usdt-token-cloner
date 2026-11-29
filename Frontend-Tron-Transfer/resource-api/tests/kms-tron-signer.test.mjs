import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { SigningKey, computeAddress } from 'ethers'
import { TronWeb } from 'tronweb'
import {
  assertKmsSignerConfiguration,
  parseKmsEcdsaDerSignature,
  recoverTronKmsSignature,
  createKmsTronSigner,
} from '../kms-tron-signer.mjs'

const OWNER = 'TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp'
const SPONSOR = 'TSPz5ULCfd4zbMUCfF337KWyia8F1F5kYR'

test('KMS signer stays disabled unless the explicit server-side gate is enabled', () => {
  assert.throws(
    () => assertKmsSignerConfiguration({
      role: 'owner',
      env: { TRON_OWNER_ADDRESS: OWNER, OWNER_KMS_KEY_ARN: 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000000' },
    }),
    error => error.code === 'KMS_SIGNING_DISABLED' && error.status === 423,
  )
})

test('KMS signer rejects unknown roles and missing key identity', () => {
  assert.throws(() => assertKmsSignerConfiguration({ role: 'admin', env: {}, enabled: true }), /KMS_SIGNER_ROLE_INVALID/)
  assert.throws(() => assertKmsSignerConfiguration({ role: 'owner', env: {}, enabled: true }), error => error.code === 'KMS_BOTH_ROLE_KEYS_REQUIRED')
})

test('KMS signer validates the Owner and Sponsor key configuration as separate identities', () => {
  const common = {
    TRON_KMS_SIGNING_ENABLED: 'true',
    TRON_OWNER_ADDRESS: OWNER,
    SPONSOR_MAINNET_ADDRESS: SPONSOR,
    OWNER_KMS_KEY_ARN: 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000001',
    SPONSOR_KMS_KEY_ARN: 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000002',
  }
  assert.equal(assertKmsSignerConfiguration({ role: 'owner', env: common }).expectedAddress, OWNER)
  assert.equal(assertKmsSignerConfiguration({ role: 'sponsor', env: common }).expectedAddress, SPONSOR)
  assert.equal(assertKmsSignerConfiguration({ role: 'owner', env: common }).region, 'ap-southeast-1')
})

test('KMS Owner and Sponsor keys must share a region for the server signing client', () => {
  assert.throws(() => assertKmsSignerConfiguration({
    role: 'owner', enabled: true,
    env: {
      TRON_OWNER_ADDRESS: OWNER,
      SPONSOR_MAINNET_ADDRESS: SPONSOR,
      OWNER_KMS_KEY_ARN: 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000001',
      SPONSOR_KMS_KEY_ARN: 'arn:aws:kms:us-east-1:123456789012:key/00000000-0000-0000-0000-000000000002',
    },
  }), error => error.code === 'KMS_ROLE_KEYS_MUST_SHARE_REGION')
})

test('DER ECDSA parser extracts canonical r/s scalars', () => {
  const parsed = parseKmsEcdsaDerSignature(Buffer.from('3006020101020102', 'hex'))
  assert.equal(parsed.r, '0x' + '0'.repeat(63) + '1')
  assert.equal(parsed.s, '0x' + '0'.repeat(63) + '2')
})

test('DER ECDSA parser rejects malformed and non-canonical encodings', () => {
  assert.throws(() => parseKmsEcdsaDerSignature(Buffer.from('3006020180020102', 'hex')), /KMS_SIGNATURE_DER_INTEGER_INVALID/)
  assert.throws(() => parseKmsEcdsaDerSignature(Buffer.from('3006020101020102ff', 'hex')), /KMS_SIGNATURE_DER_INVALID/)
  assert.throws(() => parseKmsEcdsaDerSignature(Buffer.from('3006020100020102', 'hex')), /KMS_SIGNATURE_SCALAR_INVALID/)
})

test('TRON signature recovery rejects a malformed transaction digest', () => {
  assert.throws(() => recoverTronKmsSignature({
    digest: 'not-a-txid', r: '0x' + '1'.padStart(64, '0'), s: '0x' + '2'.padStart(64, '0'),
    expectedAddress: OWNER, tronWeb: { address: { fromHex: value => value } },
  }), /KMS_TRANSACTION_DIGEST_INVALID/)
})

test('KMS signer refuses one KMS key shared by Owner and Sponsor', () => {
  const arn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000001'
  assert.throws(() => assertKmsSignerConfiguration({
    role: 'owner',
    enabled: true,
    env: {
      TRON_OWNER_ADDRESS: OWNER,
      SPONSOR_MAINNET_ADDRESS: SPONSOR,
      OWNER_KMS_KEY_ARN: arn,
      SPONSOR_KMS_KEY_ARN: arn,
    },
  }), error => error.code === 'KMS_ROLE_KEYS_MUST_BE_DISTINCT')
})

test('KMS signer refuses incomplete two-role key configuration', () => {
  const ownerArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000001'
  assert.throws(() => assertKmsSignerConfiguration({
    role: 'owner',
    enabled: true,
    env: { TRON_OWNER_ADDRESS: OWNER, OWNER_KMS_KEY_ARN: ownerArn },
  }), error => error.code === 'KMS_BOTH_ROLE_KEYS_REQUIRED')
})


test('KMS configuration fails closed unless both existing Owner and Sponsor addresses are present and distinct', () => {
  const ownerArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000001'
  const sponsorArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000002'
  assert.throws(() => assertKmsSignerConfiguration({
    role: 'owner', enabled: true,
    env: { TRON_OWNER_ADDRESS: OWNER, OWNER_KMS_KEY_ARN: ownerArn, SPONSOR_KMS_KEY_ARN: sponsorArn },
  }), error => error.code === 'KMS_BOTH_WALLET_IDENTITIES_REQUIRED')
  assert.throws(() => assertKmsSignerConfiguration({
    role: 'sponsor', enabled: true,
    env: { SPONSOR_MAINNET_ADDRESS: SPONSOR, OWNER_KMS_KEY_ARN: ownerArn, SPONSOR_KMS_KEY_ARN: sponsorArn },
  }), error => error.code === 'KMS_BOTH_WALLET_IDENTITIES_REQUIRED')
  assert.throws(() => assertKmsSignerConfiguration({
    role: 'owner', enabled: true,
    env: { TRON_OWNER_ADDRESS: OWNER, SPONSOR_MAINNET_ADDRESS: OWNER, OWNER_KMS_KEY_ARN: ownerArn, SPONSOR_KMS_KEY_ARN: sponsorArn },
  }), error => error.code === 'KMS_OWNER_SPONSOR_IDENTITIES_NOT_DISTINCT')
})


function derInteger(hex) {
  let bytes = Buffer.from(hex.replace(/^0x/i, ''), 'hex')
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1)
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes])
  return Buffer.concat([Buffer.from([0x02, bytes.length]), bytes])
}
function derSignature(signature) {
  const r = derInteger(signature.r)
  const s = derInteger(signature.s)
  const body = Buffer.concat([r, s])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}

test('KMS signer signs the exact TRON txID digest and verifies distinct Owner and Sponsor public-key identities', async () => {
  const ownerKey = new SigningKey('0x' + '11'.repeat(32))
  const sponsorKey = new SigningKey('0x' + '22'.repeat(32))
  const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
  const ownerAddress = tronWeb.address.fromHex('41' + computeAddress(ownerKey.publicKey).slice(2))
  const sponsorAddress = tronWeb.address.fromHex('41' + computeAddress(sponsorKey.publicKey).slice(2))
  const ownerArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000001'
  const sponsorArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000002'
  const env = {
    TRON_KMS_SIGNING_ENABLED: 'true',
    TRON_OWNER_ADDRESS: ownerAddress,
    SPONSOR_MAINNET_ADDRESS: sponsorAddress,
    OWNER_KMS_KEY_ARN: ownerArn,
    SPONSOR_KMS_KEY_ARN: sponsorArn,
    AWS_REGION: 'ap-southeast-1',
  }
  const publicKeyDer = key => Buffer.concat([
    Buffer.from('3056301006072a8648ce3d020106052b8104000a034200', 'hex'),
    Buffer.from(key.publicKey.slice(2), 'hex'),
  ])
  const calls = []
  const kmsClient = {
    async send(command) {
      const input = command.input
      calls.push({ name: command.constructor.name, input })
      if (input.Message) {
        const digest = Buffer.from(input.Message).toString('hex')
        const key = input.KeyId === ownerArn ? ownerKey : sponsorKey
        return { KeyId: input.KeyId, Signature: derSignature(key.sign('0x' + digest)) }
      }
      const key = input.KeyId === ownerArn ? ownerKey : sponsorKey
      return { KeySpec: 'ECC_SECG_P256K1', KeyUsage: 'SIGN_VERIFY', SigningAlgorithms: ['ECDSA_SHA_256'], PublicKey: publicKeyDer(key) }
    },
  }
  const signer = await createKmsTronSigner({ env, tronWeb, kmsClient })
  const rawDataHex = '01'.repeat(32)
  const txID = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex')
  const transaction = { txID, raw_data_hex: rawDataHex, raw_data: { contract: [] } }
  for (const [role, expected] of [['owner', ownerAddress], ['sponsor', sponsorAddress]]) {
    const result = await signer.signPreparedTransaction({ role, transaction })
    assert.equal(result.signerAddress, expected)
    assert.deepEqual(result.signedTransaction.raw_data, transaction.raw_data)
    assert.equal(result.signedTransaction.signature.length, 1)
    assert.match(result.signedTransaction.signature[0], /^[0-9a-f]{130}$/)
    assert.equal(result.digest, txID)
  }
  assert.equal(calls.filter(call => call.input.Message).length, 2)
  assert.ok(calls.filter(call => call.input.Message).every(call => call.input.MessageType === 'DIGEST' && call.input.SigningAlgorithm === 'ECDSA_SHA_256'))
})

test('recoverable TRON KMS signature binds the digest to the exact existing wallet address', () => {
  const privateKey = '0x' + '11'.repeat(32)
  const signingKey = new SigningKey(privateKey)
  const digest = 'a'.repeat(64)
  const signature = signingKey.sign('0x' + digest)
  const evmAddress = computeAddress(signingKey.publicKey)
  const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
  const expectedAddress = tronWeb.address.fromHex('41' + evmAddress.slice(2))
  const recovered = recoverTronKmsSignature({
    digest, r: signature.r, s: signature.s, expectedAddress, tronWeb,
  })
  assert.match(recovered, /^[0-9a-f]{130}$/)
  assert.equal(recovered.slice(0, 64), signature.r.slice(2).toLowerCase())
  assert.equal(recovered.slice(64, 128), signature.s.slice(2).toLowerCase())
  const recovery = Number.parseInt(recovered.slice(128), 16)
  assert.ok(recovery >= 0 && recovery <= 3)
})


test('Owner and Sponsor KMS public-key identities can be verified while transaction signing remains disabled', async () => {
  const ownerKey = new SigningKey('0x' + '31'.repeat(32))
  const sponsorKey = new SigningKey('0x' + '42'.repeat(32))
  const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
  const ownerAddress = tronWeb.address.fromHex('41' + computeAddress(ownerKey.publicKey).slice(2))
  const sponsorAddress = tronWeb.address.fromHex('41' + computeAddress(sponsorKey.publicKey).slice(2))
  const ownerArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000031'
  const sponsorArn = 'arn:aws:kms:ap-southeast-1:123456789012:key/00000000-0000-0000-0000-000000000042'
  const env = {
    TRON_KMS_SIGNING_ENABLED: 'false',
    TRON_OWNER_ADDRESS: ownerAddress,
    SPONSOR_MAINNET_ADDRESS: sponsorAddress,
    OWNER_KMS_KEY_ARN: ownerArn,
    SPONSOR_KMS_KEY_ARN: sponsorArn,
    AWS_REGION: 'ap-southeast-1',
  }
  const publicKeyDer = key => Buffer.concat([
    Buffer.from('3056301006072a8648ce3d020106052b8104000a034200', 'hex'),
    Buffer.from(key.publicKey.slice(2), 'hex'),
  ])
  const calls = []
  const kmsClient = {
    async send(command) {
      const input = command.input
      calls.push({ name: command.constructor.name, input })
      const key = input.KeyId === ownerArn ? ownerKey : sponsorKey
      return {
        KeyId: input.KeyId,
        KeySpec: 'ECC_SECG_P256K1',
        KeyUsage: 'SIGN_VERIFY',
        SigningAlgorithms: ['ECDSA_SHA_256'],
        PublicKey: publicKeyDer(key),
      }
    },
  }
  const signer = await createKmsTronSigner({ env, tronWeb, kmsClient })
  const owner = await signer.verifyWalletIdentity('owner')
  const sponsor = await signer.verifyWalletIdentity('sponsor')
  assert.equal(owner.address, ownerAddress)
  assert.equal(sponsor.address, sponsorAddress)
  assert.notEqual(owner.keyArn, sponsor.keyArn)
  assert.equal(owner.signingEnabled, false)
  assert.equal(sponsor.signingEnabled, false)
  assert.equal(owner.transactionSigned, false)
  assert.equal(sponsor.transactionSigned, false)
  assert.equal(owner.broadcast, false)
  assert.equal(sponsor.broadcast, false)
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.name === 'GetPublicKeyCommand'))
})
