import type { IDataObject } from 'n8n-workflow';

const markets = {
	solana: {
		from: 'So11111111111111111111111111111111111111112',
		to: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
		input: 'SOL',
		output: 'USDC',
		decimals: 9,
		operation: 'solQuote',
		path: '/swap/sol/usdc/',
	},
	tron: {
		from: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
		to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
		input: 'TRX',
		output: 'USDT',
		decimals: 6,
		operation: 'tronQuote',
		path: '/swap/tron/trx/usdt/',
	},
} as const;

export function makeRequest(network: string, amount: string, slippageBps: number) {
	if (network !== 'solana' && network !== 'tron') {
		throw new Error('Choose a supported market.');
	}
	const market = markets[network];
	if (typeof amount !== 'string' || amount.length > 30 || !/^(0|[1-9]\d*)(\.\d+)?$/.test(amount)) {
		throw new Error('Enter a positive decimal amount without exponents or commas.');
	}
	const [whole, fraction = ''] = amount.split('.');
	if (fraction.length > market.decimals) {
		throw new Error(`Use at most ${market.decimals} decimals for ${market.input}.`);
	}
	const units = BigInt(whole + fraction.padEnd(market.decimals, '0'));
	if (units <= BigInt(0) || units > BigInt('18446744073709551615')) {
		throw new Error('Enter a positive amount within the supported token range.');
	}
	if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 300) {
		throw new Error('Slippage must be an integer from 1 to 300 basis points.');
	}
	return {
		body: { network, from: market.from, to: market.to, amount, slippageBps },
		market,
		inputUnits: units.toString(),
	};
}

function record(value: unknown): IDataObject {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('Bitpont returned incomplete quote details.');
	}
	return value as IDataObject;
}

function readUnits(value: unknown, allowZero = false): string {
	if (
		typeof value !== 'string' ||
		!/^(0|[1-9]\d{0,19})$/.test(value) ||
		(!allowZero && value === '0')
	) {
		throw new Error('The quote contains an invalid token amount.');
	}
	return value;
}

function decimal(units: string, places: number): string {
	const digits = units.padStart(places + 1, '0');
	const fraction = digits.slice(-places).replace(/0+$/, '');
	return digits.slice(0, -places) + (fraction ? '.' + fraction : '');
}

export function readQuote(
	raw: unknown,
	request: ReturnType<typeof makeRequest>,
	started: number,
): IDataObject {
	const { market, body, inputUnits } = request;
	const response = record(raw);
	if (response.resource !== 'agent.swapNetworkQuote' || response.state !== 'available') {
		throw new Error('No current quote available. Check the market and amount on Bitpont.');
	}
	const data = record(response.data);
	const quote = record(data.quote);
	const fee = record(quote.fee);
	const solana = body.network === 'solana';
	if (
		data.network !== body.network ||
		data.workspace !== market.path ||
		data.operation !== market.operation ||
		data.amountBaseUnits !== inputUnits ||
		(solana ? quote.inputMint : quote.from) !== body.from ||
		(solana ? quote.outputMint : quote.to) !== body.to ||
		(solana ? quote.amount : quote.amountIn) !== inputUnits ||
		quote.slippageBps !== body.slippageBps ||
		(solana && (quote.feeReady !== true || quote.submitted !== false))
	) {
		throw new Error('The response does not match the requested market or quote terms.');
	}
	const estimated = readUnits(solana ? quote.outAmount : quote.amountOut);
	const minimum = readUnits(solana ? quote.minOut : quote.minimumOut);
	const floor = (BigInt(estimated) * BigInt(10000 - body.slippageBps)) / BigInt(10000);
	if (BigInt(minimum) > BigInt(estimated) || BigInt(minimum) + BigInt(1) < floor) {
		throw new Error('The quote minimum is outside the requested slippage range.');
	}
	const side = fee.side;
	const feeAddress = solana ? fee.mint : fee.token;
	if (
		(side !== 'input' && side !== 'output') ||
		feeAddress !== (side === 'input' ? body.from : body.to) ||
		typeof fee.bps !== 'number' ||
		!Number.isInteger(fee.bps) ||
		fee.bps < 0 ||
		fee.bps > 10000
	) {
		throw new Error('The fee terms could not be verified.');
	}
	const feeUnits = readUnits(solana ? fee.amount : fee.expectedBaseUnits, true);
	const served = response.servedAt;
	const expiry = quote.expiresAt;
	if (
		typeof served !== 'number' ||
		!Number.isSafeInteger(served) ||
		(expiry != null && (typeof expiry !== 'number' || !Number.isSafeInteger(expiry))) ||
		(!solana && expiry == null)
	) {
		throw new Error('The quote timing could not be verified.');
	}
	// A Solana response can omit expiry. Keep a short local review window in that case.
	const reviewUntil = solana
		? Math.min(started + 20000, served + 20000, typeof expiry === 'number' ? expiry : Infinity)
		: Number(expiry);
	if (reviewUntil <= Date.now() || reviewUntil <= served || reviewUntil > 8640000000000000) {
		throw new Error('This estimate has expired. Request a fresh quote.');
	}
	// Both output tokens have six decimals. Never turn token units into JavaScript floats.
	return {
		network: body.network,
		inputToken: market.input,
		inputAddress: body.from,
		inputAmount: body.amount,
		outputToken: market.output,
		outputAddress: body.to,
		estimatedOutput: decimal(estimated, 6),
		minimumOutput: decimal(minimum, 6),
		slippageBps: body.slippageBps,
		feeBps: fee.bps,
		feeToken: side === 'input' ? market.input : market.output,
		feeAmount: decimal(feeUnits, side === 'input' ? market.decimals : 6),
		servedAt: new Date(served).toISOString(),
		reviewUntil: new Date(reviewUntil).toISOString(),
		marketUrl: 'https://www.bitpont.com' + market.path,
	};
}
