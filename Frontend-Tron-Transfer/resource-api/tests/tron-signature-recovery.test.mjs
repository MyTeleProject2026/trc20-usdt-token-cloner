import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SigningKey, computeAddress } from 'ethers'
import { TronWeb } from 'tronweb'
import { recoverTronSignature } from '../tron-signature-recovery.mjs'

const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
const privateKey = '0x' + '11'.repeat(32)
const expectedAddress = tronWeb.address.fromHex('41' + computeAddress(new SigningKey(privateKey).publicKey).slice(2))

test('TRON signature recovery maps a synthetic digest signature to its configured Mainnet address', () => {
  const digest = createHash('sha256').update('non-broadcast signer acceptance').digest('hex')
  const signed = new SigningKey(privateKey).sign('0x' + digest)
  const recovered = recoverTronSignature({
    digest, r: signed.r, s: signed.s, expectedAddress, tronWeb,
  })
  assert.match(recovered, /^[0-9a-f]{130}$/)
  assert.equal(recovered.slice(0, 64), signed.r.slice(2).toLowerCase())
  assert.equal(recovered.slice(64, 128), signed.s.slice(2).toLowerCase())
})

test('TRON signature recovery rejects malformed digests and a signature from the wrong wallet', () => {
  assert.throws(() => recoverTronSignature({
    digest: 'not-a-transaction-id', r: '0x' + '1'.padStart(64, '0'),
    s: '0x' + '2'.padStart(64, '0'), expectedAddress, tronWeb,
  }), error => error.code === 'TRON_SIGNATURE_DIGEST_INVALID')

  const digest = createHash('sha256').update('wrong wallet').digest('hex')
  const signed = new SigningKey('0x' + '22'.repeat(32)).sign('0x' + digest)
  assert.throws(() => recoverTronSignature({
    digest, r: signed.r, s: signed.s, expectedAddress, tronWeb,
  }), error => error.code === 'TRON_SIGNATURE_RECOVERED_ADDRESS_MISMATCH')
})
