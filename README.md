# n8n-nodes-bitpont

Use **Get Swap Quote** to put a live [Bitpont](https://www.bitpont.com/) estimate into an n8n workflow. For example, check how much USDC a given amount of SOL could return before sending a price alert for human review.

The node requires no API key or wallet. It can request a quote and cannot sign, submit, or execute a transaction. For a known SOL shortfall, the reverse USDC to SOL market also provides an optional estimate and link to review on Bitpont. A same-chain swap still needs SOL for network fees; this is not a gasless funding mechanism.

## Try the API without installing the node

[Download the Bitpont quote workflow](https://raw.githubusercontent.com/bitpont/integrations/main/examples/Bitpont-n8n-Swap-Quote.json) and import the saved JSON into n8n. It requests a hosted SOL to USDC estimate from Bitpont. Open **Review SOL to USDC** for the estimated output, minimum, quoted fee and deadline. Discard unavailable or expired results. Use the custom node below for TRON support or processing multiple input items.

## Check the quote request in an AI client

[Connect to hosted Bitpont MCP](https://www.bitpont.com/help/ai-agents/connect-bitpont-mcp/) over Streamable HTTP at `https://www.bitpont.com/api/v1/mcp?catalog=full`. Keep individual tool approvals enabled. Public discovery requires no API key or wallet.

Use `tools/list` and pass each `nextCursor` as the next request’s `params.cursor` until the cursor is absent. The full catalogue has 1,253 tools across 32 pages. Inspect the `inputSchema` for `bitpont_swapNetworkQuote` and compare it with the [swap API guide](https://www.bitpont.com/developers/swap-networks/). The sell amount is a decimal string in token units. Stop at schema inspection to avoid requesting another quote.

## Try it locally

Use Node.js 24 and npm. From the project root, run

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm run dev
```

Open the development instance of n8n and import [the example workflow](examples/swap-quote.json) from a file. Select **Execute workflow** to request a quote for 0.1 SOL. Open **Bitpont** to inspect the result. To test TRON, change **Market** to TRX to USDT and enter **1** as the sell amount.

The example needs this node installed. The development server loads it locally. For production installation options, see [n8n community nodes](https://docs.n8n.io/integrations/community-nodes/installation-and-management).

## Inputs

| Market | Sell Amount | Output |
| --- | --- | --- |
| [Solana](https://www.bitpont.com/swap/sol/usdc/) | Positive decimal string in SOL, up to 9 fractional digits | USDC |
| [Solana – USDC to SOL](https://www.bitpont.com/swap/usdc/sol/) | Positive decimal string in native USDC, up to 6 fractional digits | SOL |
| [TRON](https://www.bitpont.com/swap/tron/trx/usdt/) | Positive decimal string in TRX, up to 6 fractional digits | USDT |

**Slippage (Basis Points)** accepts whole numbers from 1 to 300. The default of 50 represents 0.5%. Use ordinary decimal notation without commas or exponents.

Each input item generates one HTTPS POST to `https://www.bitpont.com/api/v1/agent/swap/network-quote`. Only the network, two token identifiers, sell amount and slippage are included in the request body. The node does not forward other workflow fields. Avoid rapid polling and respect [Bitpont access limits](https://www.bitpont.com/developers/free-access/).

## Processing a batch

The node requests estimates one at a time and checks all deadlines again before returning the batch. An early quote can expire while the node waits for a later item. By default this stops the batch. With **Continue On Fail**, an expired item keeps its input pairing and returns only an `error` field. Other valid estimates remain available. The node never retries automatically.

For a delayed alert, check `reviewUntil` again immediately before sending. If it has passed, discard the estimate and request a new one. Use smaller batches when processing time approaches the review window.

## Reading results

- `inputAmount`, `estimatedOutput`, `minimumOutput` and `feeAmount` are decimal strings in token units. Use decimal-safe comparisons for thresholds. For Solana, the minimum must meet the requested slippage limit after rounding down to a whole output base unit (six decimals for USDC, nine for SOL). A fresh quote can have a different minimum.
- `network`, `inputToken`, `inputAddress`, `outputToken` and `outputAddress` identify the market. `feeToken`, `feeBps` and `slippageBps` describe the terms.
- `servedAt` and `reviewUntil` are UTC timestamps. The Solana review window is capped locally at 20 seconds. TRON requires an API expiry. Any earlier deadline on the response or its data takes precedence. Request a fresh quote after that time.
- `marketUrl` opens the corresponding market on Bitpont. The link carries no wallet, amount or other workflow data. Review current terms and network costs separately; Bitpont may earn fees on eligible completed swaps.

The node checks the [published 0.40% terms](https://www.bitpont.com/fees/) for the supported markets, including the fee token, recipient and amount. On Solana the collection account must match the Bitpont treasury account for the quoted fee mint, either wrapped SOL or USDC, in either direction. The node accepts only HTTP 200. A quote cannot prove collection. An invalid, stale, partial or expired quote fails the item. When continuing on error, check for an `error` field before using the result. A rate limit response stops that request without retrying.

[Swap API documentation](https://www.bitpont.com/developers/swap-networks/) · [Fees](https://www.bitpont.com/fees/) · [Business integrations](https://www.bitpont.com/business/)

## Verification

On 19 December 2026, n8n 2.50.16 imported the supplied workflow and ran the built node against the public Bitpont API. The SOL to USDC example and a second run for 1 TRX to USDT both returned estimated output, minimum output and a link to the matching market. These were manual CLI tests. No transaction was signed or sent. No live quote is stored in this package.

## Source and license

This repository contains the node source and a manual example. The node has not been published to npm or verified by n8n. To check the distribution files locally, run `npm pack --dry-run` after testing.

The icon is the [Bitpont brand mark](https://www.bitpont.com/assets/bitpont-mark.svg). Code is provided under the [MIT license](LICENSE).
