import { recoverAddress, Signature } from 'ethers'

const TXID = /^[0-9a-f]{64}$/i

function fail(code, status = 503) {
  throw Object.assign(new Error(code), { code, status })
}

export function recoverTronSignature({ digest, r, s, expectedAddress, tronWeb }) {
  if (!TXID.test(String(digest || ''))) fail('TRON_TRANSACTION_DIGEST_INVALID', 400)
  if (!tronWeb?.address?.fromHex || !expectedAddress) fail('TRON_SIGNATURE_RECOVERY_CONTEXT_INVALID', 400)
  const normalizedDigest = '0x' + digest.toLowerCase()
  for (let recovery = 0; recovery <= 3; recovery++) {
    try {
      const signature = Signature.from({ r, s, v: 27 + recovery })
      const evmAddress = recoverAddress(normalizedDigest, signature)
      const tronAddress = tronWeb.address.fromHex('41' + evmAddress.slice(2))
      if (tronAddress === expectedAddress) {
        return (r.slice(2) + s.slice(2) + recovery.toString(16).padStart(2, '0')).toLowerCase()
      }
    } catch { /* try remaining recovery IDs */ }
  }
  fail('TRON_SIGNATURE_RECOVERED_ADDRESS_MISMATCH', 502)
}
