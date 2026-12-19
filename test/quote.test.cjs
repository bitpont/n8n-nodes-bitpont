const test = require('node:test');
const assert = require('node:assert/strict');
const { Bitpont } = require('../dist/nodes/Bitpont/Bitpont.node.js');

const node = new Bitpont();
const sample = { operation: 'getSwapQuote', network: 'solana', amount: '0.1', slippageBps: 50 };
const trx = { ...sample, network: 'tron', amount: '1' };
function reply({ body }) {
	const sol = body.network === 'solana';
	const units = sol ? '100000000' : '1000000';
	const quote = sol
		? {
				inputMint: body.from,
				outputMint: body.to,
				amount: units,
				submitted: false,
				feeReady: true,
				outAmount: '6000000',
				minOut: '5970000',
				fee: { bps: 40, mint: body.to, side: 'output', amount: '24096' },
			}
		: {
				from: body.from,
				to: body.to,
				amountIn: units,
				expiresAt: Date.now() + 60000,
				amountOut: '280000',
				minimumOut: '278600',
				fee: { bps: 40, token: body.to, side: 'output', expectedBaseUnits: '1124' },
			};
	return {
		resource: 'agent.swapNetworkQuote',
		state: 'available',
		servedAt: Date.now(),
		data: {
			network: body.network,
			operation: sol ? 'solQuote' : 'tronQuote',
			workspace: sol ? '/swap/sol/usdc/' : '/swap/tron/trx/usdt/',
			amountBaseUnits: units,
			quote: { ...quote, slippageBps: body.slippageBps },
		},
	};
}

function run(params, httpRequest = reply, keep = false) {
	return node.execute.call({
		getInputData: () => params.map(() => ({ json: { unrelated: 'ignored' } })),
		getNodeParameter: (key, index) => params[index][key],
		getNode: () => ({
			name: 'Bitpont',
			type: 'n8n-nodes-bitpont.bitpont',
			typeVersion: 1,
			parameters: {},
			position: [0, 0],
		}),
		continueOnFail: () => keep,
		helpers: { httpRequest },
	});
}

test('uses one fixed quote-only endpoint per item with no wallet or extra fields', async () => {
	const calls = [];
	const [results] = await run([sample, trx], (req) => {
		calls.push(req);
		return reply(req);
	});
	assert.equal(calls.length, 2);
	for (const [i, req] of calls.entries()) {
		assert.equal(req.method, 'POST');
		assert.equal(req.url, 'https://www.bitpont.com/api/v1/agent/swap/network-quote');
		assert.deepEqual(Object.keys(req.body).sort(), [
			'amount',
			'from',
			'network',
			'slippageBps',
			'to',
		]);
		assert.equal(req.disableFollowRedirect, true);
		assert.equal(req.json, true);
		assert.deepEqual(results[i].pairedItem, { item: i });
	}
	assert.equal(calls[0].body.from, 'So11111111111111111111111111111111111111112');
	assert.equal(calls[1].body.to, 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
	assert.equal(results[0].json.estimatedOutput, '6');
	assert.equal(results[0].json.minimumOutput, '5.97');
	assert.equal(results[0].json.feeAmount, '0.024096');
	assert.equal(results[1].json.minimumOutput, '0.2786');
	assert.equal(results[1].json.feeToken, 'USDT');
	assert.equal(results[1].json.marketUrl, 'https://www.bitpont.com/swap/tron/trx/usdt/');
	assert.equal(results[0].json.marketUrl, 'https://www.bitpont.com/swap/sol/usdc/');
});

test('rejects invalid input without issuing any network requests', async () => {
	let calls = 0;
	for (const change of [
		{ operation: 'submit' },
		{ network: 'other' },
		{ amount: '0.0000000001' },
		{ amount: '-1' },
		{ amount: '0' },
		{ amount: 4 },
		{ amount: '1e2' },
		{ amount: '18446744073.709551616' },
		{ slippageBps: 0 },
		{ slippageBps: 301 },
		{ slippageBps: 1.5 },
		{ network: 'tron', amount: '1.0000001' },
	]) {
		await assert.rejects(
			run([{ ...sample, ...change }], () => {
				calls++;
			}),
		);
	}
	assert.equal(calls, 0);
});

for (const [scenario, mutate] of [
	['wrong token', (r) => (r.data.quote.inputMint = 'other')],
	['wrong market', (r) => (r.data.workspace = '/other')],
	['wrong amount', (r) => (r.data.amountBaseUnits = '100')],
	['quote unavailable', (r) => (r.state = 'unavailable')],
	['unsafe minimum', (r) => (r.data.quote.minOut = '1000')],
	['inverted minimum', (r) => (r.data.quote.minOut = '6100000')],
	['wrong slippage', (r) => (r.data.quote.slippageBps = 300)],
	['missing fee details', (r) => delete r.data.quote.fee],
	['wrong fee identity', (r) => (r.data.quote.fee.mint = 'other')],
	['non-integer units', (r) => (r.data.quote.outAmount = 4.5)],
	['stale observation', (r) => (r.servedAt = Date.now() - 40000)],
	['already submitted', (r) => (r.data.quote.submitted = true)],
]) {
	test('refuses ' + scenario, async () => {
		await assert.rejects(
			run([sample], (req) => {
				const r = reply(req);
				mutate(r);
				return r;
			}),
		);
	});
}
test('reports rate limits once without retry and preserves item links', async () => {
	let calls = 0;
	const [result] = await run(
		[sample, trx],
		(req) => {
			if (++calls === 1) throw { response: { status: 429 } };
			return reply(req);
		},
		true,
	);
	assert.equal(calls, 2);
	assert.match(result[0].json.error, /Retry-After/);
	assert.deepEqual(result[0].pairedItem, { item: 0 });
	assert.equal(result[1].json.outputToken, 'USDT');
});

test('keeps large base-unit strings exact', async () => {
	const [result] = await run([{ ...sample, amount: '9007199.254740993' }], (req) => {
		const r = reply(req);
		r.data.quote.amount = r.data.amountBaseUnits = '9007199254740993';
		r.data.quote.outAmount = '9007199254740993';
		r.data.quote.minOut = '9007199254740992';
		return r;
	});
	assert.equal(result[0].json.estimatedOutput, '9007199254.740993');
	assert.equal(result[0].json.minimumOutput, '9007199254.740992');
});

test('recovers gracefully on expired TRON quotes', async () => {
	await assert.rejects(
		run([trx], (req) => {
			const r = reply(req);
			r.data.quote.expiresAt = Date.now() - 10;
			return r;
		}),
		/expired/,
	);
});

test('example workflow triggers one linked quote with valid node parameters', async () => {
	const workflow = require('../examples/swap-quote.json');
	const pkg = require('../package.json');
	const [trigger, quote] = workflow.nodes;
	assert.equal(workflow.active, false);
	assert.equal(trigger.type, 'n8n-nodes-base.manualTrigger');
	assert.equal(workflow.connections[trigger.name].main[0][0].node, quote.name);
	assert.equal(quote.type, pkg.name + '.' + node.description.name);
	assert.equal(quote.typeVersion, node.description.version);
	const [results] = await run([quote.parameters]);
	assert.equal(results[0].json.marketUrl, 'https://www.bitpont.com/swap/sol/usdc/');
});
