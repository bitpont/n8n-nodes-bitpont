import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { directoryRequest, earnQuery, marketQuery, readDirectory } from './Markets';
import { makeRequest, readQuote } from './Quote';

export class Bitpont implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Bitpont',
		name: 'bitpont',
		icon: { light: 'file:bitpont.svg', dark: 'file:bitpont.svg' },
		group: ['input'],
		version: 1,
		subtitle:
			'={{$parameter["operation"] === "listMarkets" ? "Markets · " + $parameter["venue"] : $parameter["operation"] === "listUsdcProducts" ? "USDC · " + $parameter["earnNetwork"] : $parameter["network"] === "solana" ? "SOL to USDC" : $parameter["network"] === "solana-usdc-sol" ? "USDC to SOL" : "TRX to USDT"}}',
		description: 'Get market directories, USDC Earn products and swap quotes from Bitpont',
		defaults: { name: 'Bitpont' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Get Swap Quote', value: 'getSwapQuote', action: 'Get a swap quote' },
					{ name: 'List Markets', value: 'listMarkets', action: 'List markets' },
					{ name: 'List USDC Products', value: 'listUsdcProducts', action: 'List USDC products' },
				],
				default: 'getSwapQuote',
			},
			{
				displayName: 'Venue',
				name: 'venue',
				required: true,
				type: 'options',
				displayOptions: { show: { operation: ['listMarkets'] } },
				options: [
					{ name: 'GMX on Arbitrum', value: 'gmx' },
					{ name: 'Hyperliquid Perpetuals', value: 'hyperliquid' },
					{ name: 'Phoenix on Solana', value: 'phoenix' },
				],
				default: 'hyperliquid',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { operation: ['listMarkets'] } },
				options: [
					{
						displayName: 'Market ID',
						name: 'marketId',
						type: 'string',
						default: '',
						description:
							'Exact ID such as btc for GMX, perp:5 for Hyperliquid or sol-perp for Phoenix. Leave empty for the full directory. Filtering happens locally.',
					},
				],
			},
			{
				displayName: 'Network',
				name: 'earnNetwork',
				required: true,
				type: 'options',
				displayOptions: { show: { operation: ['listUsdcProducts'] } },
				options: [
					{ name: 'Arbitrum', value: 'arbitrum' },
					{ name: 'Base', value: 'base' },
					{ name: 'Ethereum', value: 'ethereum' },
					{ name: 'Solana', value: 'solana' },
				],
				default: 'ethereum',
				description: 'Match products by native USDC address on this network',
			},
			{
				displayName: 'Page',
				name: 'page',
				required: true,
				type: 'number',
				displayOptions: { show: { operation: ['listUsdcProducts'] } },
				default: 1,
				typeOptions: { minValue: 1, maxValue: 10000, numberPrecision: 0 },
				description: 'The page to retrieve. Start with 1 and follow nextPage while it is present.',
			},
			{
				displayName: 'Page Size',
				name: 'pageSize',
				required: true,
				type: 'number',
				displayOptions: { show: { operation: ['listUsdcProducts'] } },
				default: 10,
				typeOptions: { minValue: 1, maxValue: 25, numberPrecision: 0 },
				description: 'Number of products to request per page',
			},
			{
				displayName: 'Market',
				name: 'network',
				displayOptions: { show: { operation: ['getSwapQuote'] } },
				required: true,
				type: 'options',
				options: [
					{ name: 'Solana - SOL to USDC', value: 'solana' },
					{ name: 'Solana - USDC to SOL', value: 'solana-usdc-sol' },
					{ name: 'TRON - TRX to USDT', value: 'tron' },
				],
				default: 'solana',
				description: 'The exact network and token pair for the estimate',
			},
			{
				displayName: 'Sell Amount',
				name: 'amount',
				displayOptions: { show: { operation: ['getSwapQuote'] } },
				type: 'string',
				default: '1',
				required: true,
				description:
					'Decimal amount in the selected input token. Use up to nine decimals for SOL and six for USDC or TRX.',
			},
			{
				displayName: 'Slippage (Basis Points)',
				name: 'slippageBps',
				displayOptions: { show: { operation: ['getSwapQuote'] } },
				required: true,
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 300, numberPrecision: 0 },
				default: 50,
				description: 'Tolerance used to calculate the minimum output. 50 basis points equals 0.5%.',
			},
			{
				displayName:
					'Estimates expire. Review current terms and network costs on Bitpont before making a decision. This node cannot sign or submit a transaction.',
				name: 'quoteNotice',
				displayOptions: { show: { operation: ['getSwapQuote'] } },
				type: 'notice',
				default: '',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const result: INodeExecutionData[] = [];
		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			let requesting = false;
			let directory = false;
			try {
				const operation = this.getNodeParameter('operation', itemIndex);
				if (operation === 'listMarkets' || operation === 'listUsdcProducts') {
					directory = true;
					const query =
						operation === 'listMarkets'
							? marketQuery(
									this.getNodeParameter('venue', itemIndex),
									(this.getNodeParameter('filters', itemIndex, {}) as { marketId?: string })
										.marketId ?? '',
								)
							: earnQuery(
									this.getNodeParameter('earnNetwork', itemIndex),
									this.getNodeParameter('page', itemIndex),
									this.getNodeParameter('pageSize', itemIndex),
								);
					requesting = true;
					const response: { statusCode: number; body: unknown } = await this.helpers.httpRequest(
						directoryRequest(query),
					);
					requesting = false;
					if (response?.statusCode !== 200) {
						throw new NodeOperationError(
							this.getNode(),
							'Bitpont did not return a complete directory.',
							{ itemIndex },
						);
					}
					result.push({
						json: readDirectory(query, response.body),
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				if (operation !== 'getSwapQuote') {
					throw new NodeOperationError(this.getNode(), 'Choose a supported Bitpont operation.', {
						itemIndex,
					});
				}
				const request = makeRequest(
					this.getNodeParameter('network', itemIndex) as string,
					this.getNodeParameter('amount', itemIndex) as string,
					this.getNodeParameter('slippageBps', itemIndex) as number,
				);
				const started = Date.now();
				requesting = true;
				const response: { statusCode: number; body: unknown } = await this.helpers.httpRequest({
					method: 'POST',
					url: 'https://www.bitpont.com/api/v1/agent/swap/network-quote',
					body: request.body,
					json: true,
					timeout: 20000,
					disableFollowRedirect: true,
					returnFullResponse: true,
				});
				requesting = false;
				if (response?.statusCode !== 200) {
					throw new NodeOperationError(this.getNode(), 'Bitpont did not return a complete quote.', {
						itemIndex,
					});
				}
				result.push({
					json: readQuote(response.body, request, started),
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				const status = error?.response?.status ?? error?.statusCode ?? error?.httpCode;
				const message =
					Number(status) === 429
						? 'Bitpont rate limit reached. Wait for the Retry-After interval before trying again.'
						: (!requesting && error?.message) ||
							(directory
								? 'Unable to retrieve a Bitpont directory.'
								: 'Unable to retrieve a Bitpont quote.');
				if (this.continueOnFail()) {
					result.push({ json: { error: message }, pairedItem: { item: itemIndex } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), message, { itemIndex });
			}
		}

		// Earlier estimates can expire while later items wait for a response.
		const finished = Date.now();
		for (const [itemIndex, row] of result.entries()) {
			if (row.json.error !== undefined || Array.isArray(row.json.rows)) continue;
			const deadline = row.json.reviewUntil;
			if (typeof deadline === 'string' && Date.parse(deadline) > finished) continue;

			const message = 'Quote expired while processing the batch. Request a fresh quote.';
			if (!this.continueOnFail()) {
				throw new NodeOperationError(this.getNode(), message, { itemIndex });
			}
			row.json = { error: message };
		}
		return [result];
	}
}
