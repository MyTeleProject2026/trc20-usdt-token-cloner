import { TronWeb } from 'tronweb'

const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/

function configuredAddress(env, names) {
  for (const name of names) {
    const value = typeof env[name] === 'string' ? env[name].trim() : ''
    if (value) return value
  }
  return null
}

/**
 * Validate public Mainnet wallet identities only.
 *
 * Owner and Sponsor transaction keys are separate Render service secrets.
 * The Resource API validates each key against its configured Mainnet address;
 * neither private key is exposed to the browser or stored in Neon. This report
 * contains public identity metadata only.
 */
export function createManagedWalletIdentityReport({ env = process.env } = {}) {
  const ownerAddress = configuredAddress(env, ['TRON_OWNER_ADDRESS', 'TRON_OWNER_WALLET_ADDRESS'])
  const sponsorAddress = configuredAddress(env, ['SPONSOR_MAINNET_ADDRESS'])
  const ownerAddressValid = Boolean(ownerAddress && TRON_ADDRESS.test(ownerAddress) && TronWeb.isAddress(ownerAddress))
  const sponsorAddressValid = Boolean(sponsorAddress && TRON_ADDRESS.test(sponsorAddress) && TronWeb.isAddress(sponsorAddress))
  const identitiesDistinct = Boolean(
    ownerAddressValid && sponsorAddressValid
    && ownerAddress !== sponsorAddress,
  )

  return Object.freeze({
    network: 'TRON Mainnet',
    owner: Object.freeze({
      configured: Boolean(ownerAddress),
      addressConfigured: Boolean(ownerAddress),
      address: ownerAddress,
      addressValid: ownerAddressValid,
      signerCustody: 'render-server-managed',
      ready: ownerAddressValid,
    }),
    sponsor: Object.freeze({
      configured: Boolean(sponsorAddress),
      addressConfigured: Boolean(sponsorAddress),
      address: sponsorAddress,
      addressValid: sponsorAddressValid,
      signerCustody: 'render-server-managed',
      ready: sponsorAddressValid,
    }),
    identitiesDistinct,
    ready: ownerAddressValid && sponsorAddressValid && identitiesDistinct,
    executionEnabled: false,
  })
}
