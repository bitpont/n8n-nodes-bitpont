const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { build } = require('../scripts/build-workflow.cjs');
const flow = require('../examples/bitpont-directories.json');

const byType = name => flow.nodes.filter(n => n.type === 'n8n-nodes-base.' + name);
const requests = byType('httpRequest');
const [parser] = byType('code');
const [merge] = byType('merge');
const linked = step => flow.connections[step.name].main[0];
const usdc = {
	ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
	base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
	arbitrum: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
	solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};

test('built-in workflow matches the node source and needs no package, schedule or credentials', () => {
	assert.deepEqual(flow, build(), 'Regenerate with node scripts/build-workflow.cjs after building');
	assert.equal(flow.active, false);
	assert.deepEqual(flow.pinData, {});
	assert.equal(flow.nodes.length, 10);
	assert.ok(flow.nodes.every(n => n.type.startsWith('n8n-nodes-base.') && !n.credentials));
	const [trigger] = byType('manualTrigger');
	assert.deepEqual(linked(trigger).map(item => item.node), requests.map(r => r.name));
	assert.equal(requests.length, 7);
	assert.equal(merge.parameters.numberInputs, 7);
	assert.equal(merge.parameters.mode, 'append');
	assert.equal(linked(merge)[0].node, parser.name);
	for (const [index, request] of requests.entries()) {
		assert.deepEqual(linked(request), [{ node: merge.name, index, type: 'main' }]);
		const p = request.parameters;
		assert.equal(p.authentication, 'none');
		assert.equal(p.options.redirect.redirect.followRedirects, false);
		assert.equal(p.options.response.response.fullResponse, true);
		assert.equal(new URL(p.url).origin, 'https://www.bitpont.com');
		if (index < 3) {
			assert.equal(p.method, 'GET');
			assert.equal(p.sendBody, undefined);
		} else {
			assert.equal(p.method, 'POST');
			assert.equal(new URL(p.url).pathname, '/api/v1/agent/earn/offerings/search');
			const network = Object.keys(usdc)[index - 3];
			assert.deepEqual(JSON.parse(p.jsonBody), { network, asset: usdc[network], page: 1, limit: 10 });
		}
	}
});

function fixtures() {
	const response = data => ({ state: 'available', freshness: 'observed', observedAt: 123000, ...data });
	return [
		response({ resource: 'gmx.markets', data: { network: 'arbitrum', markets: [
			{ id: 'btc', symbol: 'BTC', address: '0x' + '1'.repeat(40), available: true },
		] } }),
		response({ resource: 'hyperliquid.markets', data: { stale: false, kind: 'perp', dex: '', markets: [
			{ kind: 'perp', dex: '', key: 'perp:5', coin: 'SOL', label: 'SOL', stale: false,
				delisted: false, metrics: true, mark: '123.45', funding: '0.00001' },
		] } }),
		'Browse 1 contracts\n| 1 | [SOL-PERP](<https://www.bitpont.com/perps/markets/sol-perp/>) | Phoenix Solana | 123.45 |',
		...Object.entries(usdc).map(([network, address]) => response({
			resource: 'agent.earnOfferingSearch', freshness: 'unknown', observedAt: null,
			data: { network, page: 1, total: 1, nextPage: null, revision: 'r1', notice: 'Check the product.',
				items: [{ kind: 'offering', name: 'Example', category: 'Lending', network,
					identity: address, assets: [{ address, symbol: 'USDC' }], protocol: 'example',
					workspace: '/earn/' + network + '/example/' }] },
		})),
	].map(body => ({ json: { statusCode: 200, body } }));
}

function execute(rows) {
	const code = '(function () {\n' + parser.parameters.jsCode + '\n})()';
	return JSON.parse(JSON.stringify(vm.runInNewContext(code, { $input: { all: () => rows } }, { timeout: 2000 })));
}

test('the exported Code node keeps venue identities, native USDC and n8n item links', () => {
	const rows = execute(fixtures());
	assert.deepEqual(rows.slice(0, 3).map(v => v.json.rows[0].id), ['btc', 'perp:5', 'sol-perp']);
	assert.deepEqual(rows.slice(3).map(v => v.json.address), Object.values(usdc));
	assert.deepEqual(rows.map(v => v.pairedItem.item), [0, 1, 2, 3, 4, 5, 6]);
});

test('missing, misrouted or redirected inputs cannot yield a partial report', () => {
	const input = fixtures();
	assert.throws(() => execute(input.slice(1)), /Missing a Bitpont response/);
	const wrongOrder = [...input];
	[wrongOrder[3], wrongOrder[4]] = [wrongOrder[4], wrongOrder[3]];
	assert.throws(() => execute(wrongOrder), /Unexpected Bitpont directory/);
	input[2].json.statusCode = 302;
	assert.throws(() => execute(input), /Expected HTTP 200/);
});
