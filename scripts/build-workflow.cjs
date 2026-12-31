// Produce an import for n8n installations that only use built-in nodes.
// The HTTP requests and the offline response checks come from the same
// module as the custom node. Run npm run build before regenerating.
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require('typescript');
const { directoryRequest, earnQuery, marketQuery } = require('../dist/nodes/Bitpont/Markets.js');

const root = resolve(__dirname, '..');
const examples = file => JSON.parse(readFileSync(resolve(root, 'examples', file + '.json'), 'utf8'));
const id = number => '9300911d-d523-432c-99b4-' + String(number).padStart(12, '0');

function parserSource() {
	const file = resolve(root, 'nodes/Bitpont/Markets.ts');
	const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
	const selected = ast.statements.filter(s =>
		ts.isVariableStatement(s) || (ts.isFunctionDeclaration(s) &&
			!['directoryRequest', 'earnQuery', 'marketQuery'].includes(s.name.text)));
	const source = selected.map(s => s.getText(ast).replace(/^export /, '')).join('\n');
	const js = ts.transpileModule(source, {
		compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, newLine: ts.NewLineKind.LineFeed },
	}).outputText;
	if (/\b(?:require|export|import|fetch|eval)\b/.test(js)) throw Error('Expected only local response parsing');
	return js;
}

function build() {
	const input = [...examples('markets').nodes.slice(1), ...examples('usdc-products').nodes.slice(1)];
	const queries = input.map(({ parameters: p }) => p.operation === 'listMarkets'
		? marketQuery(p.venue, p.filters.marketId) : earnQuery(p.earnNetwork, p.page, p.pageSize));
	const nodes = [];
	const connections = {};
	function step(name, type, typeVersion, parameters, position) {
		nodes.push({ name, type: 'n8n-nodes-base.' + type, typeVersion, id: id(nodes.length + 1), parameters, position });
		return name;
	}
	function link(from, node, index = 0) {
		connections[from] ??= { main: [[]] };
		connections[from].main[0].push({ node, type: 'main', index });
	}
	const start = step('Read Bitpont directories', 'manualTrigger', 1, {}, [0, 480]);
	const merge = step('Collect seven responses', 'merge', 3.2,
		{ mode: 'append', numberInputs: queries.length }, [680, 400]);
	queries.forEach((query, i) => {
		const request = directoryRequest(query);
		const parameters = {
			method: request.method, url: request.url, authentication: 'none',
			options: {
				redirect: { redirect: { followRedirects: false } },
				response: { response: request.json
					? { fullResponse: true, responseFormat: 'json' }
					: { fullResponse: true, responseFormat: 'text', outputPropertyName: 'body' } },
				timeout: request.timeout,
			},
		};
		if (request.body) Object.assign(parameters, {
			sendBody: true, contentType: 'json', specifyBody: 'json', jsonBody: JSON.stringify(request.body, null, 2),
		});
		if (request.headers) Object.assign(parameters, {
			sendHeaders: true, headerParameters: { parameters: [{ name: 'Accept', value: request.headers.Accept }] },
		});
		const node = step(input[i].name, 'httpRequest', 4.2, parameters, [330, i * 165]);
		link(start, node);
		link(node, merge, i);
	});
	const jsCode = [
		'// Inputs follow the numbered Merge ports. Only the HTTP Request nodes go online.',
		'const queries = ' + JSON.stringify(queries, null, 2) + ';',
		parserSource(),
		'const responses = $input.all();',
		'check(responses.length === queries.length, "Missing a Bitpont response.");',
		'return queries.map((query, item) => {',
		'  const { statusCode, body } = responses[item].json;',
		'  check(statusCode === 200, "Expected HTTP 200 from Bitpont.");',
		'  return { json: readDirectory(query, body), pairedItem: { item } };',
		'});',
	].join('\n');
	const finish = step('Review Bitpont results', 'code', 2,
		{ mode: 'runOnceForAllItems', language: 'javaScript', jsCode }, [940, 480]);
	link(merge, finish);
	return {
		name: 'Bitpont markets and USDC products', nodes, connections, settings: { executionOrder: 'v1' },
		active: false, pinData: {},
	};
}

if (require.main === module) {
	writeFileSync(resolve(root, 'examples/bitpont-directories.json'), JSON.stringify(build(), null, 2) + '\n');
}
module.exports = { build };
