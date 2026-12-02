import type { DebugVariable } from '@wasm-idle/core';

type ExpressionLanguage = 'default' | 'python' | 'cpp';

type Token =
	| { type: 'number'; value: string }
	| { type: 'boolean'; value: boolean }
	| { type: 'null' }
	| { type: 'string'; value: string }
	| { type: 'identifier'; value: string }
	| { type: 'operator'; value: string }
	| { type: 'paren'; value: '(' | ')' }
	| { type: 'bracket'; value: '[' | ']' }
	| { type: 'dot' };

export type DebugExpressionScalar = bigint | number | boolean | string | null;
export type DebugExpressionArray = DebugExpressionValue[] & { truncated?: boolean };
export interface DebugExpressionIndexedValue {
	__debugExpressionKind: 'array';
	length?: number;
	truncated?: boolean;
	get: (index: number) => DebugExpressionValue;
	keys?: () => number[];
}
export interface DebugExpressionObjectValue {
	__debugExpressionKind: 'object';
	has: (name: string) => boolean;
	get: (name: string) => DebugExpressionValue;
	keys?: () => string[];
}
export interface DebugExpressionRecord {
	[key: string]: DebugExpressionValue;
}
export type DebugExpressionValue =
	| DebugExpressionScalar
	| DebugExpressionArray
	| DebugExpressionIndexedValue
	| DebugExpressionObjectValue
	| DebugExpressionRecord;

const operators = ['&&', '||', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '!'];

const isDebugExpressionIndexedValue = (
	value: DebugExpressionValue
): value is DebugExpressionIndexedValue =>
	!!value &&
	typeof value === 'object' &&
	!Array.isArray(value) &&
	(value as DebugExpressionIndexedValue).__debugExpressionKind === 'array';

const isDebugExpressionObjectValue = (
	value: DebugExpressionValue
): value is DebugExpressionObjectValue =>
	!!value &&
	typeof value === 'object' &&
	!Array.isArray(value) &&
	(value as DebugExpressionObjectValue).__debugExpressionKind === 'object';

const parseQuotedValue = (
	text: string,
	start: number,
	language: ExpressionLanguage = 'default'
): { value: string; next: number } => {
	const quote = text[start];
	if (quote !== "'" && quote !== '"') throw new Error('expected quoted string');
	let index = start + 1;
	let value = '';
	while (index < text.length) {
		const character = text[index];
		if (!character) break;
		if (character === '\\') {
			const escaped = text[index + 1];
			if (!escaped) throw new Error('unterminated string literal');
			if (language === 'python' && (escaped === 'x' || escaped === 'u' || escaped === 'U')) {
				const width = escaped === 'x' ? 2 : escaped === 'u' ? 4 : 8;
				const digits = text.slice(index + 2, index + 2 + width);
				if (digits.length !== width || !/^[0-9a-f]+$/iu.test(digits))
					throw new Error('invalid hexadecimal escape');
				value += String.fromCodePoint(Number.parseInt(digits, 16));
				index += 2 + width;
				continue;
			}
			if (escaped === 'n') value += '\n';
			else if (escaped === 'r') value += '\r';
			else if (escaped === 't') value += '\t';
			else value += escaped;
			index += 2;
			continue;
		}
		if (character === quote) return { value, next: index + 1 };
		value += character;
		index += 1;
	}
	throw new Error('unterminated string literal');
};

const tokenizeDebugExpression = (source: string, language: ExpressionLanguage) => {
	const tokens: Token[] = [];
	for (let index = 0; index < source.length;) {
		const character = source[index];
		if (!character) break;
		if (/\s/.test(character)) {
			index += 1;
			continue;
		}
		if (character === '(' || character === ')') {
			tokens.push({ type: 'paren', value: character });
			index += 1;
			continue;
		}
		if (character === '[' || character === ']') {
			tokens.push({ type: 'bracket', value: character });
			index += 1;
			continue;
		}
		if (character === '.') {
			tokens.push({ type: 'dot' });
			index += 1;
			continue;
		}
		const operator = operators.find((candidate) => source.startsWith(candidate, index));
		if (operator) {
			tokens.push({ type: 'operator', value: operator });
			index += operator.length;
			continue;
		}
		if (character === "'" || character === '"') {
			const parsed = parseQuotedValue(source, index, language);
			tokens.push({ type: 'string', value: parsed.value });
			index = parsed.next;
			continue;
		}
		const number = source.slice(index).match(/^\d+(?:\.\d+)?/);
		if (number?.[0]) {
			tokens.push({ type: 'number', value: number[0] });
			index += number[0].length;
			continue;
		}
		const identifier = source.slice(index).match(/^[A-Za-z_]\w*/);
		if (identifier?.[0]) {
			if (
				identifier[0] === 'true' ||
				identifier[0] === 'false' ||
				identifier[0] === 'True' ||
				identifier[0] === 'False'
			) {
				tokens.push({
					type: 'boolean',
					value: identifier[0] === 'true' || identifier[0] === 'True'
				});
			} else if (identifier[0] === 'null' || identifier[0] === 'None') {
				tokens.push({ type: 'null' });
			} else if (identifier[0] === 'and') {
				tokens.push({ type: 'operator', value: '&&' });
			} else if (identifier[0] === 'or') {
				tokens.push({ type: 'operator', value: '||' });
			} else if (identifier[0] === 'not') {
				tokens.push({ type: 'operator', value: language === 'python' ? 'not' : '!' });
			} else {
				tokens.push({ type: 'identifier', value: identifier[0] });
			}
			index += identifier[0].length;
			continue;
		}
		throw new Error(`unsupported token near "${source.slice(index)}"`);
	}
	return tokens;
};

function numericValue(source: string, language: ExpressionLanguage, variableType?: string) {
	if (
		language !== 'default' &&
		/^[+-]?\d+$/u.test(source) &&
		!/\b(?:float|double)\b/u.test(variableType ?? '')
	)
		return BigInt(source);
	return Number(source);
}

// Divide before rounding to binary64 so a wide numerator or denominator keeps its low bits.
function pythonIntegerQuotient(left: bigint, right: bigint): number {
	const negative = left < 0n !== right < 0n;
	let numerator = left < 0n ? -left : left;
	let denominator = right < 0n ? -right : right;
	if (numerator === 0n) return negative ? -0 : 0;
	let exponent = numerator.toString(2).length - denominator.toString(2).length;
	if (exponent > 1024) throw new Error('division result too large');
	if (exponent < -1075) return negative ? -0 : 0;
	const belowPower =
		exponent >= 0
			? numerator < denominator << BigInt(exponent)
			: numerator << BigInt(-exponent) < denominator;
	if (belowPower) exponent--;
	// For subnormals the unit stays 2^-1074. For normal values keep 53 significant bits.
	const unit = Math.max(-1074, exponent - 52);
	if (unit < 0) numerator <<= BigInt(-unit);
	else denominator <<= BigInt(unit);
	let significand = numerator / denominator;
	const twiceRemainder = 2n * (numerator % denominator);
	if (twiceRemainder > denominator || (twiceRemainder === denominator && significand % 2n !== 0n))
		significand++;
	const result = Number(significand) * 2 ** unit;
	if (!Number.isFinite(result)) throw new Error('division result too large');
	return negative ? -result : result;
}

const parseDebugPreviewValueAt = (
	text: string,
	start = 0,
	language: ExpressionLanguage = 'default',
	variableType?: string
): { value: DebugExpressionValue; next: number } => {
	let index = start;
	while (/\s/.test(text[index] || '')) index += 1;
	const character = text[index];
	if (character === '[') {
		index += 1;
		const items: DebugExpressionArray = [];
		while (true) {
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] === ']') return { value: items, next: index + 1 };
			if (text.startsWith('...', index)) {
				items.truncated = true;
				index += 3;
				while (/\s/.test(text[index] || '')) index += 1;
				if (text[index] === ']') return { value: items, next: index + 1 };
				throw new Error('unsupported array preview');
			}
			const item = parseDebugPreviewValueAt(text, index, language, variableType);
			items.push(item.value);
			index = item.next;
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] === ',') {
				index += 1;
				continue;
			}
			if (text[index] === ']') return { value: items, next: index + 1 };
			throw new Error('unsupported array preview');
		}
	}
	if (character === '(') {
		index += 1;
		const items: DebugExpressionArray = [];
		while (true) {
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] === ')') return { value: items, next: index + 1 };
			if (text.startsWith('...', index)) {
				items.truncated = true;
				index += 3;
				while (/\s/.test(text[index] || '')) index += 1;
				if (text[index] === ')') return { value: items, next: index + 1 };
				throw new Error('unsupported tuple preview');
			}
			const item = parseDebugPreviewValueAt(text, index, language, variableType);
			items.push(item.value);
			index = item.next;
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] === ',') {
				index += 1;
				continue;
			}
			if (text[index] === ')') return { value: items, next: index + 1 };
			throw new Error('unsupported tuple preview');
		}
	}
	if (character === '{') {
		index += 1;
		const entries: DebugExpressionRecord = {};
		while (true) {
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] === '}') return { value: entries, next: index + 1 };
			if (text.startsWith('...', index)) throw new Error('unavailable');
			let key = '';
			if (text[index] === "'" || text[index] === '"') {
				const parsedKey = parseQuotedValue(text, index, language);
				key = parsedKey.value;
				index = parsedKey.next;
			} else {
				const identifier = text.slice(index).match(/^[A-Za-z_]\w*/)?.[0];
				if (!identifier) throw new Error('unsupported object preview');
				key = identifier;
				index += identifier.length;
			}
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] !== ':') throw new Error('unsupported object preview');
			index += 1;
			const entry = parseDebugPreviewValueAt(text, index, language, variableType);
			entries[key] = entry.value;
			index = entry.next;
			while (/\s/.test(text[index] || '')) index += 1;
			if (text[index] === ',') {
				index += 1;
				continue;
			}
			if (text[index] === '}') return { value: entries, next: index + 1 };
			throw new Error('unsupported object preview');
		}
	}
	if (character === "'" || character === '"') return parseQuotedValue(text, index, language);
	if (text.startsWith('true', index)) return { value: true, next: index + 4 };
	if (text.startsWith('false', index)) return { value: false, next: index + 5 };
	if (text.startsWith('True', index)) return { value: true, next: index + 4 };
	if (text.startsWith('False', index)) return { value: false, next: index + 5 };
	if (text.startsWith('null', index)) return { value: null, next: index + 4 };
	if (text.startsWith('None', index)) return { value: null, next: index + 4 };
	const number = text.slice(index).match(/^-?\d+(?:\.\d+)?/);
	if (number?.[0])
		return {
			value: numericValue(number[0], language, variableType),
			next: index + number[0].length
		};
	throw new Error('unsupported preview');
};

export const parseStoredDebugValue = (
	value: string,
	language: ExpressionLanguage = 'default',
	variableType?: string
): DebugExpressionValue => {
	const source = value.trim();
	if (!source || source === '?') throw new Error('unavailable');
	if (source === 'true' || source === 'false' || source === 'True' || source === 'False') {
		return source === 'true' || source === 'True';
	}
	if (source === 'null' || source === 'None') return null;
	const numeric = numericValue(source, language, variableType);
	if (!Number.isNaN(numeric)) return numeric;
	if (
		source.startsWith('[') ||
		source.startsWith('(') ||
		source.startsWith('{') ||
		source.startsWith("'") ||
		source.startsWith('"')
	) {
		const parsed = parseDebugPreviewValueAt(source, 0, language, variableType);
		const trailing = source.slice(parsed.next).trim();
		if (trailing) throw new Error('unsupported preview');
		return parsed.value;
	}
	throw new Error('unsupported preview');
};

const quoteDebugString = (value: string) =>
	`'${value
		.replaceAll('\\', '\\\\')
		.replaceAll("'", "\\'")
		.replaceAll('\n', '\\n')
		.replaceAll('\r', '\\r')
		.replaceAll('\t', '\\t')}'`;

const formatDebugExpressionValueInternal = (
	value: DebugExpressionValue,
	nested: boolean,
	depth: number
): string => {
	if (value === null) return 'null';
	if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean')
		return `${value}`;
	if (typeof value === 'string') return nested ? quoteDebugString(value) : value;
	if (depth >= 4) return '...';
	if (Array.isArray(value)) {
		const previewLength = Math.min(value.length, 8);
		const items = value
			.slice(0, previewLength)
			.map((entry) => formatDebugExpressionValueInternal(entry, true, depth + 1));
		return `[${items.join(', ')}${value.truncated || value.length > previewLength ? ', ...' : ''}]`;
	}
	if (isDebugExpressionIndexedValue(value)) {
		const indexes = value.keys?.() || [];
		const previewLength = Math.min(indexes.length || value.length || 0, 8);
		const items: string[] = [];
		for (let index = 0; index < previewLength; index += 1) {
			const resolvedIndex = indexes[index] ?? index;
			items.push(
				formatDebugExpressionValueInternal(value.get(resolvedIndex), true, depth + 1)
			);
		}
		const isTruncated =
			value.truncated || (value.length != null && value.length > previewLength);
		return `[${items.join(', ')}${isTruncated ? ', ...' : ''}]`;
	}
	if (isDebugExpressionObjectValue(value)) {
		const keys = value.keys?.() || [];
		const previewLength = Math.min(keys.length, 8);
		const entries = keys.slice(0, previewLength).map((key) => {
			return `${key}: ${formatDebugExpressionValueInternal(value.get(key), true, depth + 1)}`;
		});
		return `{${entries.join(', ')}${keys.length > previewLength ? ', ...' : ''}}`;
	}
	const keys = Object.keys(value);
	const previewLength = Math.min(keys.length, 8);
	const entries = keys.slice(0, previewLength).map((key) => {
		return `${key}: ${formatDebugExpressionValueInternal(value[key]!, true, depth + 1)}`;
	});
	return `{${entries.join(', ')}${keys.length > previewLength ? ', ...' : ''}}`;
};

export const formatDebugExpressionValue = (value: DebugExpressionValue) =>
	formatDebugExpressionValueInternal(value, false, 0);

export const evaluateDebugExpressionWithResolver = (
	expression: string,
	resolveIdentifier: (name: string) => DebugExpressionValue,
	language: ExpressionLanguage = 'default'
) => {
	const source = expression.trim();
	if (!source) throw new Error('empty expression');
	const tokens = tokenizeDebugExpression(source, language);
	const parsedValues = new Map<string, DebugExpressionValue>();
	const resolveIdentifierValue = (name: string): DebugExpressionValue => {
		if (parsedValues.has(name)) return parsedValues.get(name)!;
		const value = resolveIdentifier(name);
		parsedValues.set(name, value);
		return value;
	};
	const readIndexedValue = (value: DebugExpressionValue, index: number): DebugExpressionValue => {
		if (!Number.isInteger(index)) throw new Error('unsupported index access');
		if (Array.isArray(value)) {
			if (index < 0 || index >= value.length) throw new Error('unavailable');
			return value[index]!;
		}
		if (isDebugExpressionIndexedValue(value)) {
			if (value.length != null && (index < 0 || index >= value.length)) {
				throw new Error('unavailable');
			}
			return value.get(index);
		}
		throw new Error('unsupported index access');
	};
	const readMemberValue = (value: DebugExpressionValue, name: string): DebugExpressionValue => {
		if (Array.isArray(value) || isDebugExpressionIndexedValue(value) || !value) {
			throw new Error('unsupported member access');
		}
		if (isDebugExpressionObjectValue(value)) {
			if (!value.has(name)) throw new Error('unavailable');
			return value.get(name);
		}
		if (typeof value !== 'object' || !Object.hasOwn(value, name))
			throw new Error('unavailable');
		return value[name]!;
	};
	const truthy = (value: DebugExpressionValue): boolean => {
		if (language !== 'python' || value === null || typeof value !== 'object')
			return Boolean(value);
		if (Array.isArray(value)) return value.length > 0 || !!value.truncated;
		if (isDebugExpressionIndexedValue(value))
			return (value.length ?? value.keys?.().length ?? 1) > 0;
		if (isDebugExpressionObjectValue(value)) return (value.keys?.().length ?? 1) > 0;
		return Object.keys(value).length > 0;
	};
	let cursor = 0;
	let evaluationEnabled = true;
	const parseWithoutEvaluation = (parse: () => DebugExpressionValue) => {
		const previous = evaluationEnabled;
		evaluationEnabled = false;
		try {
			return parse();
		} finally {
			evaluationEnabled = previous;
		}
	};
	const parsePrimary = (): DebugExpressionValue => {
		const token = tokens[cursor];
		if (!token) throw new Error('unexpected end of expression');
		if (token.type === 'number') {
			cursor += 1;
			return numericValue(token.value, language);
		}
		if (token.type === 'boolean') {
			cursor += 1;
			return token.value;
		}
		if (token.type === 'null') {
			cursor += 1;
			return null;
		}
		if (token.type === 'string') {
			cursor += 1;
			return token.value;
		}
		if (token.type === 'identifier') {
			cursor += 1;
			let resolved = evaluationEnabled ? resolveIdentifierValue(token.value) : null;
			while (true) {
				const bracket = tokens[cursor];
				if (bracket?.type === 'bracket' && bracket.value === '[') {
					cursor += 1;
					const index = Number(parseOr());
					const closing = tokens[cursor];
					if (!closing || closing.type !== 'bracket' || closing.value !== ']')
						throw new Error('missing closing bracket');
					cursor += 1;
					resolved = evaluationEnabled ? readIndexedValue(resolved, index) : null;
					continue;
				}
				if (bracket?.type === 'dot') {
					cursor += 1;
					const property = tokens[cursor];
					if (!property || property.type !== 'identifier')
						throw new Error('missing property name');
					cursor += 1;
					resolved = evaluationEnabled ? readMemberValue(resolved, property.value) : null;
					continue;
				}
				break;
			}
			return resolved;
		}
		if (token.type === 'paren' && token.value === '(') {
			cursor += 1;
			const result = parseOr();
			const closing = tokens[cursor];
			if (!closing || closing.type !== 'paren' || closing.value !== ')')
				throw new Error('missing closing parenthesis');
			cursor += 1;
			return result;
		}
		throw new Error('expected value');
	};
	const parseUnary = (): DebugExpressionValue => {
		const token = tokens[cursor];
		if (token?.type === 'operator' && token.value === '!') {
			cursor += 1;
			return !truthy(parseUnary());
		}
		if (token?.type === 'operator' && (token.value === '-' || token.value === '+')) {
			cursor += 1;
			const value = parseUnary();
			const numeric =
				typeof value === 'bigint' || (language !== 'default' && typeof value === 'boolean')
					? BigInt(value)
					: Number(value);
			return token.value === '-' ? -numeric : numeric;
		}
		return parsePrimary();
	};
	const parseMul = (): DebugExpressionValue => {
		let left = parseUnary();
		while (true) {
			const operator = tokens[cursor];
			if (operator?.type !== 'operator' || !['*', '/', '%'].includes(operator.value)) {
				return left;
			}
			cursor += 1;
			let right = parseUnary();
			if (!evaluationEnabled) continue;
			if (language === 'python' && (typeof left === 'string' || typeof right === 'string')) {
				const string = typeof left === 'string' ? left : (right as string);
				const count = typeof left === 'string' ? right : left;
				if (
					operator.value !== '*' ||
					(typeof count !== 'boolean' && typeof count !== 'bigint')
				)
					throw new Error('invalid string operand');
				if (string.length * Number(count) > 1_000_000)
					throw new Error('string result too large');
				left = string.repeat(Math.max(0, Number(count)));
				continue;
			}
			if (
				language === 'python' &&
				(operator.value === '/' || operator.value === '%') &&
				Number(right) === 0
			)
				throw new Error('division by zero');
			if (language !== 'default' && typeof left === 'boolean') left = BigInt(left);
			if (language !== 'default' && typeof right === 'boolean') right = BigInt(right);
			if (typeof left === 'bigint' && typeof right === 'bigint') {
				if (operator.value === '*') left *= right;
				else if (operator.value === '/')
					left =
						language === 'python' ? pythonIntegerQuotient(left, right) : left / right;
				else {
					const remainder: bigint = left % right;
					left =
						language === 'python' && remainder !== 0n && remainder < 0n !== right < 0n
							? remainder + right
							: remainder;
				}
				continue;
			}
			if (operator.value === '*') left = Number(left) * Number(right);
			if (operator.value === '/') left = Number(left) / Number(right);
			if (operator.value === '%') {
				const divisor = Number(right);
				const remainder = Number(left) % divisor;
				left =
					language === 'python' && remainder !== 0 && remainder < 0 !== divisor < 0
						? remainder + divisor
						: remainder;
			}
		}
	};
	const parseAdd = (): DebugExpressionValue => {
		let left = parseMul();
		while (true) {
			const operator = tokens[cursor];
			if (operator?.type !== 'operator' || !['+', '-'].includes(operator.value)) return left;
			cursor += 1;
			let right = parseMul();
			if (!evaluationEnabled) continue;
			if (
				language === 'python' &&
				(typeof left === 'string' || typeof right === 'string') &&
				(operator.value !== '+' || typeof left !== 'string' || typeof right !== 'string')
			)
				throw new Error('invalid string operand');
			if (language !== 'default' && typeof left === 'boolean') left = BigInt(left);
			if (language !== 'default' && typeof right === 'boolean') right = BigInt(right);
			if (typeof left === 'bigint' && typeof right === 'bigint') {
				left = operator.value === '+' ? left + right : left - right;
				continue;
			}
			if (operator.value === '+') {
				if (typeof left === 'string' || typeof right === 'string') {
					left = `${left ?? 'null'}${right ?? 'null'}`;
				} else {
					left = Number(left) + Number(right);
				}
			}
			if (operator.value === '-') left = Number(left) - Number(right);
		}
	};
	const numericOperand = (value: DebugExpressionValue) =>
		typeof value === 'bigint' ? value : Number(value);
	const compare = (
		left: DebugExpressionValue,
		right: DebugExpressionValue,
		operator: string
	): boolean => {
		if (operator === '==' || operator === '!=') {
			const numeric = (value: DebugExpressionValue) =>
				typeof value === 'number' ||
				typeof value === 'bigint' ||
				typeof value === 'boolean';
			const equal =
				language !== 'default' && numeric(left) && numeric(right)
					? numericOperand(left) <= numericOperand(right) &&
						numericOperand(left) >= numericOperand(right)
					: left === right;
			return operator === '==' ? equal : !equal;
		}
		const strings = typeof left === 'string' && typeof right === 'string';
		const a = strings ? left : numericOperand(left);
		const b = strings ? right : numericOperand(right);
		switch (operator) {
			case '<':
				return a < b;
			case '<=':
				return a <= b;
			case '>':
				return a > b;
			default:
				return a >= b;
		}
	};
	const ordering = ['<', '<=', '>', '>='];
	const equality = ['==', '!='];
	const parseComparison = (
		readOperand: () => DebugExpressionValue,
		operators: string[],
		chained: boolean
	) => {
		let left = readOperand();
		let result: boolean | undefined;
		for (;;) {
			const token = tokens[cursor];
			if (token?.type !== 'operator' || !operators.includes(token.value))
				return result ?? left;
			cursor++;
			if (chained && result === false) {
				parseWithoutEvaluation(readOperand);
				continue;
			}
			const right = readOperand();
			result = compare(left, right, token.value);
			left = chained ? right : result;
		}
	};
	const parseOrdering = () => parseComparison(parseAdd, ordering, false);
	const pythonComparisons = [...ordering, ...equality];
	const parseCondition = (): DebugExpressionValue => {
		const token = tokens[cursor];
		if (language !== 'python') return parseComparison(parseOrdering, equality, false);
		if (token?.type === 'operator' && token.value === 'not') {
			cursor++;
			return !truthy(parseCondition());
		}
		return parseComparison(parseAdd, pythonComparisons, true);
	};
	const parseAnd = (): DebugExpressionValue => {
		let left = parseCondition();
		while (true) {
			const operator = tokens[cursor];
			if (!operator || operator.type !== 'operator' || operator.value !== '&&') break;
			cursor += 1;
			if (evaluationEnabled && truthy(left)) {
				const right = parseCondition();
				left = language === 'python' ? right : truthy(right);
			} else {
				parseWithoutEvaluation(parseCondition);
				if (language !== 'python') left = false;
			}
		}
		return left;
	};
	const parseOr = (): DebugExpressionValue => {
		let left = parseAnd();
		while (true) {
			const operator = tokens[cursor];
			if (!operator || operator.type !== 'operator' || operator.value !== '||') break;
			cursor += 1;
			if (evaluationEnabled && !truthy(left)) {
				const right = parseAnd();
				left = language === 'python' ? right : truthy(right);
			} else {
				parseWithoutEvaluation(parseAnd);
				if (language !== 'python') left = true;
			}
		}
		return left;
	};
	const result = parseOr();
	if (cursor !== tokens.length) throw new Error('unexpected trailing tokens');
	return formatDebugExpressionValue(result);
};

export function evaluateDebugExpression(
	expression: string,
	variables: DebugVariable[],
	language: ExpressionLanguage = 'default'
) {
	const values = new Map<string, DebugVariable>();
	for (const variable of variables) values.set(variable.name, variable);
	return evaluateDebugExpressionWithResolver(
		expression,
		(name) => {
			const value = values.get(name);
			if (!value || value.value === '?') throw new Error('unavailable');
			return parseStoredDebugValue(value.value, language, value.type);
		},
		language
	);
}
