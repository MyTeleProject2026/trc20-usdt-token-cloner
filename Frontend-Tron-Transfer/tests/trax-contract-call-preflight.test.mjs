import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sendAndVerifyContractCall,
  sendNativeTrxFromOwnerWallet,
  deployContractWithOwnerSigner,
} from '../src/trax-mainnet.mjs'

test('browser-side TRӾ contract signing is disabled and cannot reach a TronWeb signer', async () => {
  let signed = 0
  let broadcast = 0
  const fakeWallet = {
    managedSession: true,
    signerType: 'render-server-owner',
    address: 'TNj5wv4bC5bYTrYWBLPmcxUPRRdx9GRVwp',
    tronWeb: {
      trx: {
        sign() { signed += 1; throw new Error('browser signer must never be called') },
        sendRawTransaction() { broadcast += 1; throw new Error('browser broadcast must never be called') },
      },
    },
  }
  await assert.rejects(
    sendAndVerifyContractCall({ wallet: fakeWallet, method: 'credit', args: [] }),
    /BROWSER_SIDE_CONTRACT_SIGNING_DISABLED/,
  )
  assert.equal(signed, 0)
  assert.equal(broadcast, 0)
})

test('browser-side native TRX transfers are disabled', async () => {
  await assert.rejects(
    sendNativeTrxFromOwnerWallet({}),
    /BROWSER_SIDE_NATIVE_TRX_SIGNING_DISABLED/,
  )
})

test('browser-side TRӾ deployment is disabled in favor of Render Resource API', async () => {
  await assert.rejects(
    deployContractWithOwnerSigner({}),
    /BROWSER_SIDE_DEPLOYMENT_DISABLED/,
  )
})
