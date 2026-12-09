import { SupportedChain } from '../../common/interfaces/chain-support.interface';

/**
 * Resolve the caller's ledger from the `X-Ledger-Id` header. The native-token
 * naming only diverges for Hedera (HBAR); everything else — including a missing
 * or unrecognised header — falls back to XRPL (XRP), the default house ledger.
 */
export function parseLedger(header?: string): SupportedChain {
  return header?.trim().toLowerCase() === SupportedChain.HEDERA
    ? SupportedChain.HEDERA
    : SupportedChain.XRPL;
}
