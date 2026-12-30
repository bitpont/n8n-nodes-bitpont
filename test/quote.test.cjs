const test = require('node:test');
const assert = require('node:assert/strict');
const { Bitpont } = require('../dist/nodes/Bitpont/Bitpont.node.js');

const node = new Bitpont();
const sample = { operation: 'getSwapQuote', network: 'solana', amount: '0.1', slippageBps: 50 };
const trx = { ...sample, network: 'tron', amount: '1' };
const reverse = { ...sample, network: 'solana-usdc-sol', amount: '100' };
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
				fee: {
					bps: 40, feeBps: 40, mint: body.to, side: 'output', amount: '24096',
					amountSource: 'provider',
					collectionAccountState: 'ready',
					recipient: 'Dy1rNjNSqYNtdCj2YqKFLp4uytBXEUW712PGatynn74H',
					account: '3jxYbKdyyVvnucTBMnUEXGiK6BCJvFHuDUcJx9qUCptA',
				},
			}
		: {
				from: body.from,
				to: body.to,
				amountIn: units,
				expiresAt: Date.now() + 60000,
				amountOut: '280000',
				minimumOut: '278600',
				grossAmountOut: '281124',
				route: { version: 'v3' },
				fee: {
					bps: 40, token: body.to, side: 'output', expectedBaseUnits: '1124',
					recipient: 'TTHn31VoqZKjyCDQJnR1NmBn1pdCZFjF7h',
				},
			};
	return {
		resource: 'agent.swapNetworkQuote',
		requestId: 'example-request',
		state: 'available',
		servedAt: Date.now(),
		data: {
			network: body.network,
			operation: sol ? 'solQuote' : 'tronQuote',
			steps: { quote: sol ? 'solQuote' : 'tronQuote' },
			workspace: sol ? '/swap/sol/usdc/' : '/swap/tron/trx/usdt/',
			amountBaseUnits: units,
			quote: { ...quote, slippageBps: body.slippageBps },
		},
	};
}

function run(params, httpRequest = reply, keep = false, statusCode = 200) {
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
		helpers: {
			httpRequest: async (req) => {
				const body = await httpRequest(req);
				return req.returnFullResponse ? { statusCode, body } : body;
			},
		},
	});
}

function reverseReply(req) {
	const r = reply(req);
	assert.equal(req.body.network, 'solana');
	assert.equal(req.body.from, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
	assert.equal(req.body.to, 'So11111111111111111111111111111111111111112');
	r.data.workspace = '/swap/usdc/sol/';
	r.data.amountBaseUnits = r.data.quote.amount = '100000000';
	r.data.quote.outAmount = '1650000001';
	r.data.quote.minOut = '1641750000';
	r.data.quote.fee.amount = String((1650000001n * 40n) / 9960n);
	r.data.quote.fee.account = 'B3HiHN6tDz2frTVYCn29fcS8n1qV1jmR3Q27PPhvqrzh';
	return r;
}

test('USDC to SOL uses the existing Solana API with exact assets and nine output decimals', async () => {
	const calls = [];
	const [rows] = await run([reverse], (req) => { calls.push(req); return reverseReply(req); });
	assert.equal(calls.length, 1);
	assert.deepEqual(Object.keys(calls[0].body).sort(), ['amount', 'from', 'network', 'slippageBps', 'to']);
	assert.equal(rows[0].json.network, 'solana');
	assert.equal(rows[0].json.inputToken, 'USDC');
	assert.equal(rows[0].json.outputToken, 'SOL');
	assert.equal(rows[0].json.estimatedOutput, '1.650000001');
	assert.equal(rows[0].json.minimumOutput, '1.64175');
	assert.equal(rows[0].json.feeToken, 'SOL');
	assert.equal(rows[0].json.feeAmount, '0.006626506');
	assert.equal(rows[0].json.marketUrl, 'https://www.bitpont.com/swap/usdc/sol/');
	assert.deepEqual(rows[0].pairedItem, { item: 0 });
	assert.ok(node.description.properties.find((p) => p.name === 'network').options.some((o) => o.value === reverse.network));
});

test('reverse Solana input fee matches the USDC mint and preserves six-decimal precision', async () => {
	const [rows] = await run([reverse], (req) => {
		const r = reverseReply(req);
		Object.assign(r.data.quote.fee, {
			side: 'input', mint: req.body.from, amount: '400000', amountSource: 'input-estimate',
			account: '3jxYbKdyyVvnucTBMnUEXGiK6BCJvFHuDUcJx9qUCptA',
		});
		return r;
	});
	assert.equal(rows[0].json.feeToken, 'USDC');
	assert.equal(rows[0].json.feeAmount, '0.4');
});

test('reverse Solana refuses mismatched quote and fee identities, unsafe minimums and unknown amounts', async () => {
	for (const mutate of [
		(r) => (r.data.workspace = '/swap/sol/usdc/'),
		(r) => (r.data.quote.inputMint = r.data.quote.inputMint.toLowerCase()),
		(r) => (r.data.quote.minOut = '1641749999'),
		(r) => (r.data.quote.fee.account = '3jxYbKdyyVvnucTBMnUEXGiK6BCJvFHuDUcJx9qUCptA'),
		(r) => (r.data.quote.fee.mint = r.data.quote.inputMint),
		(r) => (r.data.quote.fee.bps = 0),
		(r) => (r.data.quote.fee.collectionAccountState = 'missing'),
		(r) => (r.data.quote.fee.side = 'input'),
		(r) => (r.data.quote.expiresAt = Date.now() - 1),
	]) {
		const [rows] = await run([reverse], (req) => { const r = reverseReply(req); mutate(r); return r; }, true);
		assert.deepEqual(Object.keys(rows[0].json), ['error']);
	}
	let called = false;
	await assert.rejects(run([{ ...reverse, amount: '0.0000001' }], () => { called = true; }));
	assert.equal(called, false);
});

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
		assert.equal(req.returnFullResponse, true);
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
	['missing request ID', (r) => delete r.requestId],
	['empty request ID', (r) => (r.requestId = ' ')],
	['missing steps', (r) => delete r.data.steps],
	['null steps', (r) => (r.data.steps = null)],
	['error in an available response', (r) => (r.error = { message: 'untrusted' })],
	['quote unavailable', (r) => (r.state = 'unavailable')],
	['unsafe minimum', (r) => (r.data.quote.minOut = '1000')],
	['one unit below the Solana slippage floor', (r) => (r.data.quote.minOut = '5969999')],
	['inverted minimum', (r) => (r.data.quote.minOut = '6100000')],
	['wrong slippage', (r) => (r.data.quote.slippageBps = 300)],
	['missing fee details', (r) => delete r.data.quote.fee],
	['wrong fee identity', (r) => (r.data.quote.fee.mint = 'other')],
	['missing fee source', (r) => delete r.data.quote.fee.amountSource],
	['wrong fee source', (r) => (r.data.quote.fee.amountSource = 'input-estimate')],
	['Solana output exceeding u64', (r) => {
		const output = 18446744073709551616n;
		r.data.quote.outAmount = r.data.quote.minOut = String(output);
		r.data.quote.fee.amount = String((output * 40n) / 9960n);
	}],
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
test('withholds transport error details from workflow output and thrown errors', async () => {
	const failed = async () => { throw new Error('untrusted upstream response'); };
	const [result] = await run([sample], failed, true);
	assert.deepEqual(result[0].json, { error: 'Unable to retrieve a Bitpont quote.' });
	await assert.rejects(run([sample], failed), /Unable to retrieve a Bitpont quote/);
});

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

test('rounds the Solana threshold down once and preserves TRON rounding', async () => {
	const [rows] = await run([sample, trx], (req) => {
		const r = reply(req);
		if (req.body.network === 'solana') r.data.quote.outAmount = '6000001';
		else r.data.quote.minimumOut = '278599';
		return r;
	});
	assert.equal(rows[0].json.minimumOutput, '5.97');
	assert.equal(rows[1].json.minimumOutput, '0.278599');
});

test('keeps large base-unit strings exact', async () => {
	const [result] = await run([{ ...sample, amount: '9007199.254740993' }], (req) => {
		const r = reply(req);
		r.data.quote.amount = r.data.amountBaseUnits = '9007199254740993';
		r.data.quote.outAmount = '9007199254740993';
		r.data.quote.minOut = '9007199254740992';
		r.data.quote.fee.amount = String((9007199254740993n * 40n) / 9960n);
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

for (const market of [sample, trx]) {
	test(market.network + ' honors state and timing at every response level', async () => {
		for (const change of [
			(r) => (r.stale = true),
			(r) => (r.expired = true),
			(r) => (r.data.expired = true),
			(r) => (r.data.quote.expired = true),
			(r) => (r.servedAt = Date.now() - 300001),
			(r) => (r.data.partial = true),
			(r) => (r.data.quote.freshness = 'stale'),
			(r) => (r.data.quote.executable = true),
			(r) => (r.data.quote.submitted = true),
			(r) => (r.data.quote.network = 'wrong'),
			(r) => (r.data.steps = { quote: 'wrong' }),
			(r) => (r.data.expiresAt = Date.now() - 1000),
			(r) => (r.expiresAt = 'invalid'),
		]) {
			await assert.rejects(run([market], (req) => {
				const r = reply(req);
				change(r);
				return r;
			}));
		}
		const deadline = Date.now() + 5000;
		const [rows] = await run([market], (req) => ({ ...reply(req), expiresAt: deadline }));
		assert.equal(rows[0].json.reviewUntil, new Date(deadline).toISOString());
	});

	test(market.network + ' refuses an inconsistent fee before displaying amounts', async () => {
		for (const change of [
			(q) => (q.fee.bps = 0),
			(q) => (q.fee.recipient = 'unexpected'),
			(q) => (q.fee.side = 'input'),
			(q) => (q.fee[market === sample ? 'amount' : 'expectedBaseUnits'] = '1'),
			(q) => market === sample ? (q.fee.account = 'wrong') : (q.grossAmountOut = '281123'),
			(q) => market === sample ? (q.fee.feeBps = 50) : (q.route.version = 'v2'),
		]) {
			const [rows] = await run([market], (req) => {
				const r = reply(req);
				change(r.data.quote);
				return r;
			}, true);
			assert.deepEqual(Object.keys(rows[0].json), ['error']);
			assert.match(rows[0].json.error, /fee/i);
		}
	});
}

test('keeps an exact SOL input fee and the one-unit output rounding tolerance', async () => {
	const [input] = await run([sample], (req) => {
		const r = reply(req);
		Object.assign(r.data.quote.fee, {
			side: 'input',
			amountSource: 'input-estimate',
			mint: req.body.from,
			amount: '400000',
			account: 'B3HiHN6tDz2frTVYCn29fcS8n1qV1jmR3Q27PPhvqrzh',
		});
		return r;
	});
	assert.equal(input[0].json.feeToken, 'SOL');
	assert.equal(input[0].json.feeAmount, '0.0004');
	for (const fee of ['24095', '24097']) {
		const [rows] = await run([sample], (req) => {
			const r = reply(req);
			r.data.quote.fee.amount = fee;
			return r;
		});
		assert.equal(rows[0].json.feeToken, 'USDC');
	}
});

test('never shows HTTP partial or pending results even with a complete-looking quote', async () => {
	for (const status of [202, 206]) {
		let calls = 0;
		const [rows] = await run([sample, trx], (req) => {
			calls++;
			return reply(req);
		}, true, status);
		assert.equal(calls, 2);
		for (const [i, row] of rows.entries()) {
			assert.deepEqual(Object.keys(row.json), ['error']);
			assert.deepEqual(row.pairedItem, { item: i });
		}
	}
});

test('rejects a SOL input fee sent to the USDC account or an unrelated account', async () => {
	for (const account of ['3jxYbKdyyVvnucTBMnUEXGiK6BCJvFHuDUcJx9qUCptA', '1'.repeat(32)]) {
		await assert.rejects(run([sample], (req) => {
			const r = reply(req);
			Object.assign(r.data.quote.fee, {
				side: 'input', mint: req.body.from, amount: '400000', amountSource: 'input-estimate', account,
			});
			return r;
		}), /fee/i);
	}
});

for (const market of [sample, trx]) {
	test(market.network + ' drops an expired row before returning a slow batch', async (t) => {
		let now = 1800000000000;
		t.mock.method(Date, 'now', () => now);
		let calls = 0;
		const [rows] = await run([market, { ...sample, amount: '0' }, trx], (req) => {
			if (++calls === 2) now += market === sample ? 20000 : 1000;
			const response = reply(req);
			if (calls === 1 && market === trx) response.data.expiresAt = now + 1000;
			return response;
		}, true);
		assert.equal(calls, 2);
		assert.deepEqual(rows.map((row) => row.pairedItem.item), [0, 1, 2]);
		assert.deepEqual(Object.keys(rows[0].json), ['error']);
		assert.match(rows[0].json.error, /expired/i);
		assert.match(rows[1].json.error, /positive amount/i);
		assert.equal(rows[2].json.minimumOutput, '0.2786');
	});
}

test('fails a strict batch if an earlier quote expires while waiting for the last item', async (t) => {
	let now = 1800000000000;
	t.mock.method(Date, 'now', () => now);
	let calls = 0;
	await assert.rejects(run([sample, trx], (req) => {
		if (++calls === 2) now += 20001;
		return reply(req);
	}), /expired/i);
	assert.equal(calls, 2);
});

test('keeps a quote until the last millisecond before its deadline', async (t) => {
	let now = 1800000000000;
	t.mock.method(Date, 'now', () => now);
	const [rows] = await run([sample, trx], (req) => {
		if (req.body.network === 'tron') now += 19999;
		return reply(req);
	});
	assert.equal(rows[0].json.minimumOutput, '5.97');
	assert.equal(rows[1].json.minimumOutput, '0.2786');
});
