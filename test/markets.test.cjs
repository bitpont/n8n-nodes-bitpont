const test = require('node:test');
const assert = require('node:assert/strict');
const { Bitpont } = require('../dist/nodes/Bitpont/Bitpont.node.js');

const node = new Bitpont();
const site = 'https://www.bitpont.com';
const address = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const markets = (venue, marketId = '') => ({ operation: 'listMarkets', venue, filters: { marketId } });
const products = { operation: 'listUsdcProducts', earnNetwork: 'ethereum', page: 1, pageSize: 1 };
const phoenix = 'Browse 1 contracts\n| 1 | [SOL-PERP](<https://www.bitpont.com/perps/markets/sol-perp/>) | Phoenix Solana | 123.45 |';
const gmx = {
	resource: 'gmx.markets', state: 'available', freshness: 'observed', observedAt: 123000,
	data: { network: 'arbitrum', markets: [
		{ id: 'btc', symbol: 'BTC / USD', address: '0x' + '1'.repeat(40), available: true },
		{ id: 'eth', symbol: 'ETH / USD', address: '0x' + '2'.repeat(40), available: false },
	] },
};
const hl = {
	resource: 'hyperliquid.markets', state: 'available', freshness: 'observed', observedAt: 123000,
	data: { kind: 'perp', dex: '', stale: false, markets: [
		{ kind: 'perp', dex: '', key: 'perp:5', coin: 'SOL', label: 'SOL / USD', stale: false,
			delisted: false, metrics: true, mark: '123.450000000000001', funding: '-0.000002' },
	] },
};
const product = {
	network: 'ethereum', kind: 'offering', protocol: 'aave', identity: address,
	name: 'USDC', category: 'Lending', workspace: '/earn/ethereum/aave/usdc/',
	assets: [{ symbol: 'USDC', address }], risk: 'Example risk',
};
const earn = {
	resource: 'agent.earnOfferingSearch', state: 'available', freshness: 'unknown',
	data: { network: 'ethereum', page: 1, total: 3, nextPage: 2, items: [product],
		revision: 'example-1', notice: 'Check the product page.' },
};
const run = async (input, response, keep = false) => {
	const [items] = await node.execute.call({
		getNode: () => ({ name: 'Bitpont', type: 'n8n-nodes-bitpont.bitpont', typeVersion: 1,
			parameters: {}, position: [0, 0] }),
		getInputData: () => input.map(() => ({ json: { ignore: true } })),
		getNodeParameter: (key, index, fallback) => input[index][key] ?? fallback,
		continueOnFail: () => keep,
		helpers: { httpRequest: async req => typeof response === 'function'
			? response(req) : { statusCode: 200, body: response } },
	});
	assert.deepEqual(items.map(i => i.pairedItem.item), input.map((_, i) => i));
	return items.map(i => i.json);
};

test('shipped inactive workflows use distinct branches with declared operations and fields', () => {
	for (const [file, count] of [['markets', 3], ['usdc-products', 4]]) {
		const flow = require('../examples/' + file + '.json');
		assert.equal(flow.active, false);
		assert.deepEqual(flow.pinData, {});
		assert.equal(flow.nodes.length, count + 1);
		const links = flow.connections['Manual Trigger'].main[0];
		assert.deepEqual(links.map(l => l.node), flow.nodes.slice(1).map(n => n.name));
		assert.equal(new Set(flow.nodes.map(n => n.id)).size, flow.nodes.length);
		for (const step of flow.nodes.slice(1)) {
			assert.equal(step.type, 'n8n-nodes-bitpont.bitpont');
			assert.equal(step.typeVersion, node.description.version);
			assert.equal(step.credentials, undefined);
			const props = node.description.properties.filter(p => p.type !== 'notice' &&
				(!p.displayOptions || p.displayOptions.show.operation.includes(step.parameters.operation)));
			assert.deepEqual(props.map(p => p.name).sort(), Object.keys(step.parameters).sort());
			for (const p of props.filter(p => p.type === 'options'))
				assert.ok(p.options.some(o => o.value === step.parameters[p.name]));
		}
	}
});

test('one fixed read per venue, regardless of filter, with no forwarded input', async () => {
	const calls = [];
	const records = [gmx, hl, phoenix];
	const output = await run([markets('gmx', 'btc'), markets('hyperliquid', 'perp:5'), markets('phoenix', 'sol-perp')],
		async req => { calls.push(req); return { statusCode: 200, body: records.shift() }; });
	assert.deepEqual(calls.map(r => r.url), ['/api/v1/read/gmx.markets', '/api/v1/read/hyperliquid.markets',
		'/perps/markets/phoenix/index.md'].map(path => site + path));
	for (const req of calls) {
		assert.equal(req.method, 'GET');
		assert.equal(req.body, undefined);
		assert.equal(req.disableFollowRedirect, true);
		assert.equal(req.returnFullResponse, true);
		assert.equal(req.timeout, 20000);
	}
	assert.equal(calls[2].json, false);
	assert.deepEqual(output.map(o => o.count), [1, 1, 1]);
	assert.equal(output[0].directorySize, 2);
	assert.equal(output[1].rows[0].mark, '123.450000000000001');
	assert.equal(output[1].rows[0].funding, '-0.000002');
	assert.equal(output[2].observedAt, null);
	assert.deepEqual(output[2].rows, [{ id: 'sol-perp', label: 'SOL-PERP', url: site + '/perps/markets/sol-perp/' }]);
});

test('an empty filter lists the venue, an unknown ID cannot silently select a different row', async () => {
	const [result] = await run([{ operation: 'listMarkets', venue: 'gmx' }], gmx);
	assert.deepEqual(result.rows.map(row => row.available), [true, false]);
	await assert.rejects(run([markets('gmx', 'bt')], gmx), /not found/);
});

test('invalid inputs never leave the workflow', async () => {
	let requests = 0;
	const input = [markets('constructor'), markets('spot'), markets('phoenix', '../btc'),
		{ ...products, earnNetwork: 'toString' }, { ...products, page: 0 },
		{ ...products, pageSize: 26 }, { ...products, page: 1.5 }, { ...products, pageSize: '5' }];
	const output = await run(input, () => { requests++; }, true);
	assert.equal(requests, 0);
	assert.ok(output.every(o => o.error));
});

test('rejects stale, partial, duplicated, mismatched and malformed market rows', async () => {
	for (const change of [
		j => j.data.markets.push(j.data.markets[0]), j => j.data.network = 'base',
		j => j.freshness = 'stale', j => j.resource = 'other', j => j.state = 'unavailable',
		j => j.data.complete = false, j => j.data.stale = true, j => j.pagination = { next: 2 },
		j => j.data.markets[1].address = 'unknown', j => j.data.markets = [],
	]) {
		const value = structuredClone(gmx);
		change(value);
		await assert.rejects(run([markets('gmx', 'btc')], value));
	}
	for (const patch of [{ kind: 'spot' }, { key: 'spot:5' }, { dex: 'other' }, { mark: 'NaN' }]) {
		const value = structuredClone(hl);
		Object.assign(value.data.markets[0], patch);
		await assert.rejects(run([markets('hyperliquid')], value));
	}
});

test('stale, unavailable or delisted Hyperliquid metrics never appear as live numbers', async () => {
	for (const patch of [{ stale: true }, { delisted: true }, { metrics: false }]) {
		const value = structuredClone(hl);
		Object.assign(value.data.markets[0], patch);
		const [result] = await run([markets('hyperliquid')], value);
		assert.equal(result.rows[0].mark, null);
		assert.equal(result.rows[0].funding, null);
	}
});

test('Phoenix requires the declared count, source, ordering, unique ID and exact Bitpont URL', async () => {
	for (const raw of [phoenix.replace('1 contracts', '2 contracts'), phoenix.replace('Phoenix Solana', 'Other'),
		phoenix.replace('www.bitpont.com', 'other.invalid'), phoenix.replace('| 1', '| 3'),
		phoenix.replace('sol-perp/', '../'), phoenix.replace('1 contracts', '2 contracts') +
			'\n' + phoenix.split('\n')[1].replace('| 1', '| 2'), '']) {
		await assert.rejects(run([markets('phoenix')], raw));
	}
});

test('Earn queries exactly the selected native USDC asset and preserves pagination and revision', async () => {
	const sent = [];
	const [page] = await run([products], req => { sent.push(req); return { statusCode: 200, body: earn }; });
	assert.equal(sent.length, 1);
	assert.equal(sent[0].method, 'POST');
	assert.equal(sent[0].url, site + '/api/v1/agent/earn/offerings/search');
	assert.equal(sent[0].disableFollowRedirect, true);
	assert.deepEqual(sent[0].body, { network: 'ethereum', asset: address, page: 1, limit: 1 });
	assert.equal(page.nextPage, 2);
	assert.equal(page.revision, 'example-1');
	assert.equal(page.rows[0].risk, product.risk);
	assert.equal(page.rows[0].url, site + product.workspace);
	const last = { ...earn, data: { ...earn.data, page: 3, nextPage: null } };
	const [final] = await run([{ ...products, page: 3 }], last);
	assert.equal(final.nextPage, null);
});

test('matches USDC by the network address, regardless of the other assets in a product', async () => {
	for (const [network, asset] of Object.entries({
		ethereum: address, base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
		arbitrum: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
		solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
	})) {
		const value = structuredClone(earn);
		const item = value.data.items[0];
		item.network = value.data.network = network;
		item.workspace = '/earn/' + network + '/example/';
		item.assets = [{ symbol: 'USDC.e', address: 'other' }, { symbol: 'USDC', address: asset }];
		const [record] = await run([{ ...products, earnNetwork: network }], req => {
			assert.equal(req.body.asset, asset);
			return { statusCode: 200, body: value };
		});
		assert.equal(record.address, asset);
	}
});

test('rejects wrong pages, assets, response identities and untrusted product links', async () => {
	for (const change of [
		d => d.nextPage = 3, d => d.page = 3, d => d.items = [], d => d.network = 'solana',
		d => d.items[0].assets[0].address = 'USDC', d => d.items[0].assets[0].symbol = 'USDC.e',
		d => d.items[0].network = 'base', d => d.items[0].workspace = '//other.invalid/',
		d => d.items[0].workspace = '/earn/../', d => d.items[0].workspace = '/earn/%2e%2e/',
	]) {
		const value = structuredClone(earn);
		change(value.data);
		await assert.rejects(run([products], value));
	}
});

test('a failed directory item stays paired without dropping the remaining output', async () => {
	const [error, next] = await run([markets('gmx'), markets('hyperliquid')], hl, true);
	assert.ok(error.error);
	assert.equal(next.venue, 'hyperliquid');
	const [failure] = await run([products], () => { throw Error('private upstream text'); }, true);
	assert.equal(failure.error, 'Unable to retrieve a Bitpont directory.');
	await assert.rejects(run([products], () => ({ statusCode: 302, body: earn })), /complete directory/);
});
