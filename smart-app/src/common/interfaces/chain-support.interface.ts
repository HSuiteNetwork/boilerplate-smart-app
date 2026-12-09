/**
 * Supported chains for this app's demo gallery.
 *
 * This enum is this app's own surface list. The authoritative chain-adapter
 * contract lives server-side in the cluster; this app's backend does not
 * implement an adapter itself.
 */
export enum SupportedChain {
  HEDERA = 'hedera',
  XRPL = 'xrpl',
  ETHEREUM = 'ethereum',
  POLYGON = 'polygon',
  BSC = 'bsc',
  AVALANCHE = 'avalanche',
}
