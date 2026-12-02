import { TronWeb } from 'tronweb'

const MAINNET_HOST = 'https://api.trongrid.io'

function normalizePrivateKey(value) {
  const key = String(value || '').trim().replace(/^0x/i, '')
  if (!/^[0-9a-f]{64}$/i.test(key)) {
    throw new Error('The pending-owner private key must contain exactly 64 hexadecimal characters.')
  }
  return key.toLowerCase()
}

// This signer is deliberately limited to the distinct, on-chain Pending Owner
// acceptance flow. It is not used by either application workspace and never
// persists the key to browser storage or sends it to the Resource API.
export function createPendingOwnerTronWeb(privateKey = '') {
  return new TronWeb({ fullHost: MAINNET_HOST, ...(privateKey ? { privateKey: normalizePrivateKey(privateKey) } : {}) })
}

export async function derivePendingOwnerAccount({ mode, value } = {}) {
  if (mode !== 'private-key') throw new Error('Only the proposed Pending Owner private key can be verified in this one-time acceptance flow.')
  const privateKey = normalizePrivateKey(value)
  const tronWeb = createPendingOwnerTronWeb()
  const address = tronWeb.address.fromPrivateKey(privateKey)
  if (!address || !tronWeb.isAddress(address) || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
    throw new Error('The imported credentials did not derive a valid TRON Mainnet address.')
  }
  return { address, privateKey, network: 'mainnet' }
}
