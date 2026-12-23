// Which Agent Wallet skill a request needs, decided by words rather than embedding similarity (like image requests):
// a dApp request that loaded the wrong skill sent Gemma to WalletConnect's QR code instead of "Nebula Agent Wallet".
//   'browser-wallet'  using the wallet on a website: connect, log in, sign, buy, mint on a site
//   'agent-wallet'    the wallet on its own: balances, addresses, sends, swaps, paying the owner
//   null              neither
// The caller passes the recent user messages too, so "try again" after a wallet request keeps its skill.

const wallet = /\b(wallets?|agent[- ]wallet|web3|dapps?)\b/i;
const siteAction = /\b(log ?in|logging in|sign ?in|signing in|connect(?:ing|ed)?|mint(?:ing)?|bid(?:ding)?|checkout|sign (?:the |a )?message)\b/i;
const dappSite = /\b(opensea|uniswap|jupiter|jup\.ag|magic ?eden|jpg\.store|blur\.io|aave|pancakeswap|raydium|zora\.co|rarible|tensor|sushiswap|curve\.fi|1inch|lido)\b/i;
const site = /\b(site|website|web ?page|dapp|marketplace|exchange|dex|in the browser|on the page|https?:\/\/|www\.|\w+\.(?:io|com|xyz|app|fi|org|store|co)\b)/i;
const walletTask = /\b(balances?|addresses?|send|sending|sent|transfer|swap|swapping|pay(?:out)?|paying|receive|deposit|withdraw|fund(?:s|ed)?)\b/i;
const crypto = /\b(crypto|tokens?|coins?|eth|ether|sol|ada|btc|bitcoin|usdc|usdt|doge|trx|mon|nfts?|on-?chain|mainnet|ethereum|solana|cardano|base|arbitrum|polygon|monad)\b/i;

/** @param {string} text the current request plus recent user messages */
export function walletSkillFor(text) {
  const value = String(text ?? '').slice(0, 4000);
  const named = dappSite.test(value);
  if ((wallet.test(value) || named) && siteAction.test(value) && (named || site.test(value) || /\bconnect (?:my |your |the )?wallet\b/i.test(value))) return 'browser-wallet';
  if (named && wallet.test(value)) return 'browser-wallet';
  // Logging in, signing in or connecting with a wallet only happens on a website.
  if (wallet.test(value) && /\b(log ?in|logging in|sign ?in|signing in|connect(?:ing)?)\b/i.test(value)) return 'browser-wallet';
  if (/\bagent[- ]wallet\b|\byour (?:own )?wallet\b/i.test(value) || (walletTask.test(value) && crypto.test(value)) || (wallet.test(value) && crypto.test(value))) return 'agent-wallet';
  return null;
}
