import { recoverAddress, Signature } from 'ethers'

const TXID = /^[0-9a-f]{64}$/i

function fail(code, status = 502) {
  throw Object.assign(new Error(code), { code, status })
}

export function recoverTronSignature({ digest, r, s, expectedAddress, tronWeb }) {
  if (!TXID.test(String(digest || ''))) fail('TRON_SIGNATURE_DIGEST_INVALID', 400)
  if (!tronWeb?.address?.fromHex || typeof expectedAddress !== 'string') fail('TRON_SIGNATURE_ADDRESS_ADAPTER_REQUIRED', 503)
  const normalizedDigest = '0x' + digest.toLowerCase()
  for (let recovery = 0; recovery <= 3; recovery++) {
    try {
      const signature = Signature.from({ r, s, v: 27 + recovery })
      const evmAddress = recoverAddress(normalizedDigest, signature)
      const tronAddress = tronWeb.address.fromHex('41' + evmAddress.slice(2))
      if (tronAddress === expectedAddress) {
        return (r.slice(2) + s.slice(2) + recovery.toString(16).padStart(2, '0')).toLowerCase()
      }
    } catch { /* try the remaining recovery IDs */ }
  }
  fail('TRON_SIGNATURE_RECOVERED_ADDRESS_MISMATCH', 502)
}
