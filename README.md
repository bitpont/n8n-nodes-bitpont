# n8n-nodes-bitpont

Read [GMX on Arbitrum](https://www.bitpont.com/perps/arbitrum/), [Hyperliquid perpetuals](https://www.bitpont.com/perps/hyperliquid/) and the [Phoenix directory](https://www.bitpont.com/perps/markets/phoenix/). Find products that use native USDC in the [Bitpont Earn explorer](https://www.bitpont.com/earn/explore/), or request a read-only Solana or TRON swap estimate. Bitpont is a LiMiT product.

## Run with built-in n8n nodes

[Download the market and USDC workflow](https://raw.githubusercontent.com/bitpont/n8n-nodes-bitpont/main/examples/bitpont-directories.json) · [Inspect the workflow](examples/bitpont-directories.json) · [Market data guide](https://www.bitpont.com/developers/markets/)

1. Save the JSON file. In n8n, import it from file and review the seven requests. The workflow is inactive and uses Manual Trigger, HTTP Request, Merge and JavaScript Code nodes.
2. Select **Execute workflow**. The first three requests read public markets. The other four search the Earn directory by token address. All requests go to `www.bitpont.com`. No community node, wallet, API key or schedule is needed.
3. Open **Review Bitpont results**. The first three items contain GMX BTC, Hyperliquid SOL and Phoenix SOL. The remaining items show the first ten USDC products per network on Ethereum, Base, Arbitrum and Solana. Inspect `rows` on each item or use n8n’s Split Out node on that field.

The numbered Merge inputs identify each response. Keep their order. The workflow stops if an input is missing, mismatched or unavailable. A rate limit means you should wait for the service’s retry interval before another manual run.

## Use the Bitpont node

| Operation | Example | Result |
| --- | --- | --- |
| List Markets | [Three venues](examples/markets.json) | A venue, directory size, matched row count and market rows |
| List USDC Products | [Four networks](examples/usdc-products.json) | One page of products with native USDC address, revision, total and next page |
| Get Swap Quote | [SOL to USDC](examples/swap-quote.json) | One estimate with minimum output, fee details and review deadline |

The three operation examples require the Bitpont node installed locally. Each output stays paired with its input. List Markets uses a read-only GET. The two other operations use POST for search or estimation. The node cannot sign or submit a transaction.

### List Markets

Leave **Filters** empty to read the directory, or set **Market ID** to match a single venue-specific ID locally. Symbols alone do not identify the same instrument across venues.

| Venue | Example ID | Fields to inspect |
| --- | --- | --- |
| GMX | `btc` | Arbitrum market address, label and availability |
| Hyperliquid | `perp:5` | Coin, delisting flag, mark and funding strings. Unavailable, delisted or stale metrics return null. |
| Phoenix | `sol-perp` | Contract label and [Bitpont contract page](https://www.bitpont.com/perps/markets/sol-perp/). The Markdown directory supplies no observation timestamp or executable quote. |

Market timestamps are Unix milliseconds when supplied. Check the returned instrument and time before displaying data. Do not treat a directory row as a live order or compare venue funding periods without checking their definitions.

### List USDC Products

Choose **Network**, **Page** (starting at 1) and **Page Size** (1–25). Keep the network and page size fixed when following `nextPage`. Stop at null. If `revision` changes between pages, start again to avoid mixing two versions. The node never requests more than one page per input.

A match means the product includes the exact configured USDC address, possibly alongside other assets. Check its category and the linked Bitpont workspace for live availability, fees, terms and risks. Results can include lending, borrowing and liquidity positions. Their order does not indicate yield.

### Get Swap Quote

[Download the Bitpont quote workflow](https://raw.githubusercontent.com/bitpont/integrations/main/examples/Bitpont-n8n-Swap-Quote.json) and import the saved JSON into n8n. It requests a hosted SOL to USDC estimate from Bitpont. Open **Review SOL to USDC** for the estimated output, minimum, quoted fee and deadline. Discard unavailable or expired results. Use the custom node below for TRON support or processing multiple input items.

## Check a request with an AI client

[Connect to hosted Bitpont MCP](https://www.bitpont.com/help/ai-agents/connect-bitpont-mcp/) over Streamable HTTP at `https://www.bitpont.com/api/v1/mcp`. Keep tool approvals enabled. Ask the client to use only `bitpont_getToolSchema` with `name` set to `bitpont_earnOfferingSearch` or `bitpont_swapNetworkQuote`. Inspect the required inputs, method and permissions, then stop. These lookups require no wallet or API key.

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

## Swap quote inputs

| Market | Sell Amount | Output |
| --- | --- | --- |
| [Solana](https://www.bitpont.com/swap/sol/usdc/) | Positive decimal string in SOL, up to 9 fractional digits | USDC |
| [Solana – USDC to SOL](https://www.bitpont.com/swap/usdc/sol/) | Positive decimal string in native USDC, up to 6 fractional digits | SOL |
| [TRON](https://www.bitpont.com/swap/tron/trx/usdt/) | Positive decimal string in TRX, up to 6 fractional digits | USDT |

**Slippage (Basis Points)** accepts whole numbers from 1 to 300. The default of 50 represents 0.5%. Use ordinary decimal notation without commas or exponents.

Each swap quote input generates one HTTPS POST to `https://www.bitpont.com/api/v1/agent/swap/network-quote`. Only the network, two token identifiers, sell amount and slippage are included in the request body. The node does not forward other workflow fields. Avoid rapid polling and respect [Bitpont access limits](https://www.bitpont.com/developers/free-access/).

## Processing a batch of quotes

The node requests estimates one at a time and checks all deadlines again before returning the batch. An early quote can expire while the node waits for a later item. By default this stops the batch. With **Continue On Fail**, an expired item keeps its input pairing and returns only an `error` field. Other valid estimates remain available. The node never retries automatically.

For a delayed alert, check `reviewUntil` again immediately before sending. If it has passed, discard the estimate and request a new one. Use smaller batches when processing time approaches the review window.

## Reading quote results

- `inputAmount`, `estimatedOutput`, `minimumOutput` and `feeAmount` are decimal strings in token units. Use decimal-safe comparisons for thresholds. For Solana, the minimum must meet the requested slippage limit after rounding down to a whole output base unit (six decimals for USDC, nine for SOL). A fresh quote can have a different minimum.
- `network`, `inputToken`, `inputAddress`, `outputToken` and `outputAddress` identify the market. `feeToken`, `feeBps` and `slippageBps` describe the terms.
- `servedAt` and `reviewUntil` are UTC timestamps. The Solana review window is capped locally at 20 seconds. TRON requires an API expiry. Any earlier deadline on the response or its data takes precedence. Request a fresh quote after that time.
- `marketUrl` opens the corresponding market on Bitpont. The link carries no wallet, amount or other workflow data. Review current terms and network costs separately; Bitpont may earn fees on eligible completed swaps.

The node checks the [published 0.40% terms](https://www.bitpont.com/fees/) for the supported markets, including the fee token, recipient and amount. On Solana the collection account must match the Bitpont treasury account for the quoted fee mint, either wrapped SOL or USDC, in either direction. The node accepts only HTTP 200. A quote cannot prove collection. An invalid, stale, partial or expired quote fails the item. When continuing on error, check for an `error` field before using the result. A rate limit response stops that request without retrying.

[Swap API documentation](https://www.bitpont.com/developers/swap-networks/) · [Fees](https://www.bitpont.com/fees/) · [Business integrations](https://www.bitpont.com/business/)

## Verification

The built-in workflow and the three custom node examples were imported and executed in isolated n8n 2.50.22 instances on 31 December 2026 UTC. The built-in run used community packages disabled. The custom node run used the locally packed distribution. Both retrieved the same market IDs and ten product rows per network. The original SOL to USDC example returned an estimate. No wallet or transaction was used.

Run `npm test` for offline fixtures. To update the built-in workflow after editing the requests or parser, run `npm run build`, then `node scripts/build-workflow.cjs` and `npm test`. The tests compare the exported workflow to the source and verify item pairing, asset identity and incomplete inputs.

On 19 December 2026, n8n 2.50.16 imported the supplied workflow and ran the built node against the public Bitpont API. The SOL to USDC example and a second run for 1 TRX to USDT both returned estimated output, minimum output and a link to the matching market. These were manual CLI tests. No transaction was signed or sent. No live quote is stored in this package.

## Source and license

This repository contains the node source and manual examples. The node has not been published to npm or verified by n8n. To check the distribution files locally, run `npm pack --dry-run` after testing.

The icon is the [Bitpont brand mark](https://www.bitpont.com/assets/bitpont-mark.svg). Code is provided under the [MIT license](LICENSE).
