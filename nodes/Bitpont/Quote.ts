import type { IDataObject } from 'n8n-workflow';

const maxU64 = BigInt('18446744073709551615');

const markets = {
	solana: {
		network: 'solana',
		from: 'So11111111111111111111111111111111111111112',
		to: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
		input: 'SOL',
		output: 'USDC',
		decimals: 9,
		outputDecimals: 6,
		operation: 'solQuote',
		path: '/swap/sol/usdc/',
	},
	'solana-usdc-sol': {
		network: 'solana',
		from: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
		to: 'So11111111111111111111111111111111111111112',
		input: 'USDC',
		output: 'SOL',
		decimals: 6,
		outputDecimals: 9,
		operation: 'solQuote',
		path: '/swap/usdc/sol/',
	},
	tron: {
		network: 'tron',
		from: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
		to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
		input: 'TRX',
		output: 'USDT',
		decimals: 6,
		outputDecimals: 6,
		operation: 'tronQuote',
		path: '/swap/tron/trx/usdt/',
	},
} as const;

export function makeRequest(marketId: string, amount: string, slippageBps: number) {
	if (marketId !== 'solana' && marketId !== 'tron' && marketId !== 'solana-usdc-sol') {
		throw new Error('Choose a supported market.');
	}
	const market = markets[marketId];
	if (typeof amount !== 'string' || amount.length > 30 || !/^(0|[1-9]\d*)(\.\d+)?$/.test(amount)) {
		throw new Error('Enter a positive decimal amount without exponents or commas.');
	}
	const [whole, fraction = ''] = amount.split('.');
	if (fraction.length > market.decimals) {
		throw new Error(`Use at most ${market.decimals} decimals for ${market.input}.`);
	}
	const units = BigInt(whole + fraction.padEnd(market.decimals, '0'));
	if (units <= BigInt(0) || units > maxU64) {
		throw new Error('Enter a positive amount within the supported token range.');
	}
	if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 300) {
		throw new Error('Slippage must be an integer from 1 to 300 basis points.');
	}
	return {
		body: { network: market.network, from: market.from, to: market.to, amount, slippageBps },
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

function readUnits(value: unknown): string {
	if (
		typeof value !== 'string' ||
		!/^(0|[1-9]\d{0,19})$/.test(value) ||
		value === '0'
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

function checkState(item: IDataObject) {
	const unavailable = ['stale', 'degraded', 'partial', 'pending', 'expired', 'unavailable', 'error'];
	if (
		item.error != null ||
		item.stale ||
		item.expired ||
		item.degraded ||
		item.partial ||
		item.isPartial ||
		item.available === false ||
		item.submitted ||
		item.executable ||
		(item.state !== undefined && item.state !== 'available') ||
		unavailable.some((flag) => item.status === flag || item.freshness === flag)
	) {
		throw new Error('Bitpont returned an unavailable or incomplete estimate.');
	}
}

function checkFee(
	fee: IDataObject,
	quote: IDataObject,
	request: ReturnType<typeof makeRequest>,
	estimated: string,
): string {
	const { body, inputUnits } = request;
	const units = readUnits(body.network === 'solana' ? fee.amount : fee.expectedBaseUnits);
	const amount = BigInt(units);
	const output = BigInt(estimated);
	// Check the returned terms only. The request never supplies fee settings.
	if (fee.bps !== 40) throw new Error('Unexpected fee rate. Check current terms on Bitpont.');
	if (body.network === 'solana') {
		const input = fee.side === 'input';
		// Match the actual fee mint, independently of the swap direction or fee side.
		const mint = input ? body.from : body.to;
		const collection = mint === markets.solana.from
			? 'B3HiHN6tDz2frTVYCn29fcS8n1qV1jmR3Q27PPhvqrzh'
			: '3jxYbKdyyVvnucTBMnUEXGiK6BCJvFHuDUcJx9qUCptA';
		const expected = input
			? (BigInt(inputUnits) * BigInt(40)) / BigInt(10000)
			: (output * BigInt(40)) / BigInt(9960);
		const difference = amount - expected;
		if (
			(!input && fee.side !== 'output') ||
			(fee.amountSource !== 'provider' &&
				fee.amountSource !== (input ? 'input-estimate' : 'output-estimate')) ||
			fee.mint !== mint ||
			fee.feeBps !== fee.bps ||
			fee.recipient !== 'Dy1rNjNSqYNtdCj2YqKFLp4uytBXEUW712PGatynn74H' ||
			fee.collectionAccountState !== 'ready' ||
			fee.account !== collection ||
			(input ? amount !== expected : difference < BigInt(-1) || difference > BigInt(1))
		) {
			throw new Error('The Solana fee terms could not be verified.');
		}
	} else {
		const gross = BigInt(readUnits(quote.grossAmountOut));
		if (
			fee.side !== 'output' ||
			fee.token !== body.to ||
			fee.recipient !== 'TTHn31VoqZKjyCDQJnR1NmBn1pdCZFjF7h' ||
			record(quote.route).version !== 'v3' ||
			gross !== output + amount ||
			(gross * BigInt(40)) / BigInt(10000) !== amount
		) {
			throw new Error('The TRON fee terms could not be verified.');
		}
	}
	return units;
}

export function readQuote(
	raw: unknown,
	request: ReturnType<typeof makeRequest>,
	started: number,
): IDataObject {
	const { market, body, inputUnits } = request;
	const response = record(raw);
	if (
		response.resource !== 'agent.swapNetworkQuote' ||
		response.state !== 'available' ||
		typeof response.requestId !== 'string' ||
		!response.requestId.trim()
	) {
		throw new Error('No current quote available. Check the market and amount on Bitpont.');
	}
	const data = record(response.data);
	const quote = record(data.quote);
	const fee = record(quote.fee);
	for (const item of [response, data, quote]) checkState(item);
	const solana = body.network === 'solana';
	if (
		data.network !== body.network ||
		(quote.network !== undefined && quote.network !== body.network) ||
		record(data.steps).quote !== market.operation ||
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
	if (solana && BigInt(estimated) > maxU64) {
		throw new Error('The Solana quote exceeds the token amount range.');
	}
	const floor = (BigInt(estimated) * BigInt(10000 - body.slippageBps)) / BigInt(10000);
	// Solana rounds once to a whole output base unit. Preserve the TRON rounding allowance.
	const tolerance = solana ? BigInt(0) : BigInt(1);
	if (BigInt(minimum) > BigInt(estimated) || BigInt(minimum) + tolerance < floor) {
		throw new Error('The quote minimum is outside the requested slippage range.');
	}
	const side = fee.side;
	const feeUnits = checkFee(fee, quote, request, estimated);
	const served = response.servedAt;
	const now = Date.now();
	if (
		!Number.isSafeInteger(started) ||
		started <= 0 ||
		started > now ||
		typeof served !== 'number' ||
		!Number.isSafeInteger(served) ||
		served <= 0 ||
		served > now + 30000 ||
		now - served > 300000 ||
		(!solana && quote.expiresAt == null)
	) {
		throw new Error('The quote timing could not be verified.');
	}
	// A wrapper may shorten the validity window. Never extend any upstream deadline.
	let reviewUntil = solana ? Math.min(started, served) + 20000 : Infinity;
	for (const item of [response, data, quote]) {
		const time = item.expiresAt;
		if (time == null) continue;
		if (typeof time !== 'number' || !Number.isSafeInteger(time)) {
			throw new Error('The quote timing could not be verified.');
		}
		reviewUntil = Math.min(reviewUntil, time);
	}
	if (reviewUntil <= now || reviewUntil <= served || reviewUntil > now + 300000) {
		throw new Error('This estimate has expired or has an invalid deadline. Request a fresh quote.');
	}
	// Use the selected market's token precision, never JavaScript floats.
	return {
		network: body.network,
		inputToken: market.input,
		inputAddress: body.from,
		inputAmount: body.amount,
		outputToken: market.output,
		outputAddress: body.to,
		estimatedOutput: decimal(estimated, market.outputDecimals),
		minimumOutput: decimal(minimum, market.outputDecimals),
		slippageBps: body.slippageBps,
		feeBps: fee.bps,
		feeToken: side === 'input' ? market.input : market.output,
		feeAmount: decimal(feeUnits, side === 'input' ? market.decimals : market.outputDecimals),
		servedAt: new Date(served).toISOString(),
		reviewUntil: new Date(reviewUntil).toISOString(),
		marketUrl: 'https://www.bitpont.com' + market.path,
	};
}
