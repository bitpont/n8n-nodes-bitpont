import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';

const site = 'https://www.bitpont.com';
const usdc = {
	arbitrum: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
	base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
	ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
	solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};
const venues = {
	gmx: { path: '/api/v1/read/gmx.markets', page: '/perps/arbitrum/' },
	hyperliquid: { path: '/api/v1/read/hyperliquid.markets', page: '/perps/hyperliquid/' },
	phoenix: { path: '/perps/markets/phoenix/index.md', page: '/perps/markets/phoenix/' },
};
type Venue = keyof typeof venues;
type Network = keyof typeof usdc;
type Query =
	| { kind: 'markets'; venue: Venue; marketId: string }
	| { kind: 'earn'; network: Network; page: number; limit: number };

function check(
	condition: unknown,
	message = 'Unexpected Bitpont directory response.',
): asserts condition {
	if (!condition) throw new Error(message);
}

function object(value: unknown): Record<string, unknown> {
	check(value !== null && typeof value === 'object' && !Array.isArray(value));
	return value as Record<string, unknown>;
}

function text(value: unknown): string {
	check(typeof value === 'string' && value.trim() !== '' && value.length <= 2048);
	return value;
}

function integer(value: unknown): number {
	check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
	return value;
}

function decimal(value: unknown): string {
	const s = text(value);
	check(/^-?\d+(?:\.\d+)?$/.test(s));
	return s;
}

export function marketQuery(venue: unknown, marketId: unknown): Query {
	check(
		typeof venue === 'string' && Object.prototype.hasOwnProperty.call(venues, venue),
		'Choose a supported venue.',
	);
	check(
		typeof marketId === 'string' && /^[a-zA-Z0-9:_-]{0,100}$/.test(marketId),
		'Use an exact market ID or leave it empty.',
	);
	return { kind: 'markets', venue: venue as Venue, marketId };
}

export function earnQuery(network: unknown, page: unknown, limit: unknown): Query {
	check(
		typeof network === 'string' && Object.prototype.hasOwnProperty.call(usdc, network),
		'Choose a supported Earn network.',
	);
	check(
		typeof page === 'number' && Number.isSafeInteger(page) && page >= 1 && page <= 10000,
		'Page must be a whole number from 1 to 10000.',
	);
	check(
		typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && limit <= 25,
		'Limit must be a whole number from 1 to 25.',
	);
	return { kind: 'earn', network: network as Network, page, limit };
}

export function directoryRequest(query: Query): IHttpRequestOptions {
	const options = { timeout: 20000, disableFollowRedirect: true, returnFullResponse: true };
	if (query.kind === 'earn') {
		const { network, page, limit } = query;
		return {
			...options,
			method: 'POST',
			url: site + '/api/v1/agent/earn/offerings/search',
			json: true,
			body: { network, asset: usdc[network], page, limit },
		};
	}
	const markdown = query.venue === 'phoenix';
	return {
		...options,
		method: 'GET',
		url: site + venues[query.venue].path,
		json: !markdown,
		headers: { Accept: markdown ? 'text/markdown' : 'application/json' },
	};
}

function phoenixRows(body: unknown): IDataObject[] {
	check(typeof body === 'string' && body.length <= 2000000, 'Expected the Phoenix directory.');
	const count = body.match(/Browse (\d+) contracts/);
	const rows: IDataObject[] = [];
	for (const line of body.split('\n')) {
		if (!/^\|\s*\d+\s*\|/.test(line)) continue;
		const match = line.match(
			/^\|\s*(\d+)\s*\|\s*\[([^\]\n]+)\]\(<https:\/\/www\.bitpont\.com\/perps\/markets\/([a-z0-9-]+)\/>\)\s*\|\s*Phoenix Solana\s*\|/,
		);
		check(match && Number(match[1]) === rows.length + 1, 'Unexpected Phoenix contract or link.');
		// Directory figures are rounded. Keep only the identity and the hosted contract page.
		rows.push({
			id: match[3],
			label: text(match[2]),
			url: site + '/perps/markets/' + match[3] + '/',
		});
	}
	check(
		count && rows.length === Number(count[1]) && rows.length > 0,
		'Incomplete Phoenix directory.',
	);
	return rows;
}

function gmxRow(item: unknown): IDataObject {
	const row = object(item);
	const address = text(row.address);
	check(/^0x[a-f0-9]{40}$/i.test(address) && typeof row.available === 'boolean');
	return { id: text(row.id), label: text(row.symbol), address, available: row.available };
}

function hyperliquidRow(item: unknown): IDataObject {
	const row = object(item);
	const id = text(row.key);
	check(row.kind === 'perp' && row.dex === '' && /^perp:\d+$/.test(id));
	check(
		typeof row.delisted === 'boolean' &&
			typeof row.stale === 'boolean' &&
			typeof row.metrics === 'boolean',
	);
	const current = row.metrics && !row.stale && !row.delisted;
	return {
		id,
		label: text(row.label),
		coin: text(row.coin),
		delisted: row.delisted,
		stale: row.stale,
		mark: current ? decimal(row.mark) : null,
		funding: current ? decimal(row.funding) : null,
	};
}

function readEarn(
	query: Extract<Query, { kind: 'earn' }>,
	data: Record<string, unknown>,
): IDataObject {
	const { network, page, limit } = query;
	const total = integer(data.total);
	check(data.network === network && data.page === page && Array.isArray(data.items));
	const offset = (page - 1) * limit;
	const size = Math.max(0, Math.min(total - offset, limit));
	check(
		data.items.length === size && data.nextPage === (offset + size < total ? page + 1 : null),
		'Inconsistent Bitpont Earn page. Check the network and page number.',
	);
	const address = usdc[network];
	const rows = data.items.map((item: unknown) => {
		const row = object(item);
		check(row.kind === 'offering' && row.network === network && Array.isArray(row.assets));
		check(
			row.assets.some((entry: unknown) => {
				const asset = object(entry);
				return asset.address === address && asset.symbol === 'USDC';
			}),
			'Earn product does not match the selected USDC address.',
		);
		const path = text(row.workspace);
		check(/^\/earn\/(?:[a-zA-Z0-9_-]+\/)+$/.test(path), 'Unexpected Earn workspace.');
		return {
			url: site + path,
			name: text(row.name),
			protocol: text(row.protocol),
			category: text(row.category),
			identity: text(row.identity),
			risk: row.risk == null ? null : text(row.risk),
		};
	});
	return {
		source: 'Bitpont Earn',
		network,
		address,
		page,
		limit,
		total,
		nextPage: offset + size < total ? page + 1 : null,
		revision: text(data.revision),
		notice: text(data.notice),
		rows,
	};
}

export function readDirectory(query: Query, body: unknown): IDataObject {
	let rows: IDataObject[];
	let observedAt: number | null = null;
	if (query.kind === 'markets' && query.venue === 'phoenix') {
		rows = phoenixRows(body);
	} else {
		const response = object(body);
		const expected = query.kind === 'earn' ? 'agent.earnOfferingSearch' : query.venue + '.markets';
		check(
			response.resource === expected &&
				response.state === 'available' &&
				response.freshness !== 'stale',
			'Bitpont returned an unavailable or mismatched directory.',
		);
		const data = object(response.data);
		check(data.stale !== true && data.complete !== false, 'Stale or incomplete Bitpont directory.');
		if (query.kind === 'earn') return readEarn(query, data);
		check(
			response.freshness === 'observed' &&
				response.pagination == null &&
				data.nextCursor == null &&
				data.nextPage == null &&
				Array.isArray(data.markets) &&
				data.markets.length > 0,
		);
		observedAt = integer(response.observedAt);
		if (query.venue === 'gmx') {
			check(data.network === 'arbitrum', 'Expected GMX on Arbitrum.');
			rows = data.markets.map(gmxRow);
		} else {
			check(
				data.kind === 'perp' && data.stale === false && data.dex === '',
				'Expected Hyperliquid perpetuals.',
			);
			rows = data.markets.map(hyperliquidRow);
		}
	}
	check(new Set(rows.map((row) => row.id)).size === rows.length, 'Duplicate Bitpont market ID.');
	const found = query.marketId ? rows.filter((row) => row.id === query.marketId) : rows;
	check(found.length > 0, 'Market ID not found. Leave Market ID empty to list available IDs.');
	return {
		venue: query.venue,
		url: site + venues[query.venue].page,
		observedAt,
		directorySize: rows.length,
		count: found.length,
		rows: found,
	};
}
