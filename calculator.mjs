import Decimal from 'decimal.js';

// Isolated decimal settings: importing this tool must not alter another module's Decimal config.
// Keep guard digits internally, then round the displayed result to 40 significant digits.
const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP, minE: -10000000, maxE: 10000000 });
const limits = { characters: 2000, tokens: 256, depth: 32, arguments: 32 };
const constants = new Map([['pi', D.acos(-1)], ['e', D.exp(1)]]);
function checked(value) {
  if (!value.isFinite()) throw new Error('This operation has no finite real result.');
  if (!value.isZero() && Math.abs(value.e) > 1000) throw new Error('Result exceeds the supported magnitude (1e-1000 to 1e1000).');
  return value;
}
function power(base, exponent) {
  if (exponent.abs().gt(1000)) throw new Error('Power exponent must be between -1000 and 1000.');
  if (base.isZero() && exponent.isZero()) throw new Error('0^0 is undefined.');
  return checked(base.pow(exponent));
}
const functions = new Map([
  ['abs', [1, 1, x => x.abs()]], ['sqrt', [1, 1, x => x.sqrt()]],
  ['floor', [1, 1, x => x.floor()]], ['ceil', [1, 1, x => x.ceil()]],
  ['round', [1, 1, x => x.round()]], ['ln', [1, 1, x => x.ln()]],
  ['log10', [1, 1, x => x.log(10)]], ['pow', [2, 2, power]],
  ['min', [1, 32, (...xs) => D.min(...xs)]], ['max', [1, 32, (...xs) => D.max(...xs)]],
  ['sum', [1, 32, (...xs) => D.sum(...xs)]], ['mean', [1, 32, (...xs) => D.sum(...xs).div(xs.length)]]
]);

/** Bounded expression parser. No eval, Function, VM, property access, scripts, or process launches. */
export function calculate(expression) {
  if (typeof expression !== 'string' || !expression.trim() || expression.length > limits.characters)
    throw new Error('Supply a mathematical expression of 1–2,000 characters.');
  const text = expression.replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-');
  const tokens = [];
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at])) { at++; continue; }
    const part = text.slice(at);
    const token = part.match(/^(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*|\*\*|[+\-*/%^(),])/u)?.[0];
    if (!token) throw new Error('Unsupported character at position ' + (at + 1) + '. Only mathematical expressions are allowed.');
    tokens.push(token); at += token.length;
    if (tokens.length > limits.tokens) throw new Error('Expression is too complex (maximum 256 tokens).');
  }
  let at = 0, depth = 0;
  const peek = () => tokens[at];
  const take = expected => {
    if (peek() !== expected) throw new Error('Expected "' + expected + '" at token ' + (at + 1) + '.');
    at++;
  };
  function primary() {
    const token = tokens[at++];
    if (token === '(') { const value = add(); take(')'); return value; }
    if (token && /^(?:\d|\.\d)/.test(token)) {
      const exponent = token.match(/[eE]([+-]?\d+)$/)?.[1];
      if (exponent && Math.abs(Number(exponent)) > 1000) throw new Error('Scientific exponent must be between -1000 and 1000.');
      return checked(new D(token));
    }
    const name = token?.toLowerCase();
    if (constants.has(name)) return constants.get(name);
    const fn = functions.get(name);
    if (!fn) throw new Error('Expected a number, parentheses, or a supported math function' + (token ? ': ' + token : ' at the end of the expression') + '.');
    take('(');
    const args = [];
    if (peek() !== ')') do {
      if (args.length >= limits.arguments) throw new Error('Too many function arguments (maximum 32).');
      args.push(add());
      if (peek() !== ',') break;
      at++;
    } while (true);
    take(')');
    if (args.length < fn[0] || args.length > fn[1]) throw new Error(name + ' requires ' + (fn[0] === fn[1] ? fn[0] : fn[0] + '–' + fn[1]) + ' arguments.');
    return checked(fn[2](...args));
  }
  function unary() {
    if (++depth > limits.depth) throw new Error('Expression nesting is too deep (maximum 32).');
    try {
      if (peek() === '+' || peek() === '-') { const sign = tokens[at++]; const value = unary(); return sign === '-' ? value.neg() : value; }
      let value = primary();
      if (peek() === '^' || peek() === '**') { at++; value = power(value, unary()); }
      return value;
    } finally { depth--; }
  }
  function multiply() {
    let value = unary();
    while (['*', '/', '%'].includes(peek())) {
      const operator = tokens[at++], right = unary();
      if ((operator === '/' || operator === '%') && right.isZero()) throw new Error('Division or remainder by zero is undefined.');
      value = checked(operator === '*' ? value.mul(right) : operator === '/' ? value.div(right) : value.mod(right));
    }
    return value;
  }
  function add() {
    let value = multiply();
    while (peek() === '+' || peek() === '-') { const operator = tokens[at++], right = multiply(); value = checked(operator === '+' ? value.add(right) : value.sub(right)); }
    return value;
  }
  const value = add();
  if (at !== tokens.length) throw new Error('Unexpected token "' + peek() + '". Use explicit multiplication and no thousands separators.');
  return { expression, result: value.isZero() ? '0' : value.toSignificantDigits(40).toString(), significantDigits: 40,
    precision: 'Decimal arithmetic; results are rounded to 40 significant digits. % means remainder; calculate 15% as 15/100.' };
}

export const calculatorTool = { type: 'function', function: {
  name: 'calculate',
  description: 'Evaluate math directly without Python, shell commands or permissions. Supports decimal/scientific numbers, + - * /, % remainder, ^ or ** powers, parentheses; abs sqrt floor ceil round ln log10 pow min max sum mean; constants pi/e. 40 significant digits. For percentages use 15/100, not 15%.',
  parameters: { type: 'object', properties: { expression: { type: 'string', minLength: 1, maxLength: 2000 } }, required: ['expression'], additionalProperties: false }
} };
