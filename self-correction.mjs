import Ajv from 'ajv';
const ajv = new Ajv({ strict: false, allErrors: true });

/** Callers with attached documents pass a contract derived from the user's prompt only. */
export function responseContractFor(prompt) {
  const instructions = String(prompt || '').replace(/```[\s\S]*?```/g, '').replace(/^>.*$/gm, '')
    .replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|(?:^|\s)'[^'\n]*'(?=\s|[.,?!:]|$)/g, '');
  const match = /\b(?:return|output|respond(?:\s+with)?|reply(?:\s+with)?)\s+only\s+(?:a\s+)?JSON(?:\s+(object|array))?\b/i.exec(instructions);
  return match ? { type: 'json', shape: match[1] || '' } : null;
}

export function checkResponse(answer, contract) {
  if (!contract) return { pass: true, answer };
  if (contract.type !== 'json') return { pass: false, feedback: 'Unsupported response contract.' };
  const check = text => {
    const value = JSON.parse(text);
    if (contract.shape === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) throw Error('Expected a JSON object.');
    if (contract.shape === 'array' && !Array.isArray(value)) throw Error('Expected a JSON array.');
    if (contract.schema) {
      const validate = ajv.compile(contract.schema);
      if (!validate(value)) throw Error(ajv.errorsText(validate.errors));
    }
    return value;
  };
  try { check(answer); return { pass: true, answer }; } catch (original) {
    const fence = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i.exec(answer);
    if (fence) try { check(fence[1]); return { pass: true, answer: fence[1].trim(), repaired: true }; } catch {}
    return { pass: false, feedback: 'The response must satisfy the requested JSON format/schema: ' + original.message + '. Return one answer only, with no preface or Markdown fences.' };
  }
}

export function recoverySettingsFor(model, reason) {
  return /gemma/i.test(model) && ['repetition', 'thinking-limit', 'empty-length'].includes(reason)
    ? { think: false, thinkingEffort: 'off' } : {};
}

export function safeRecoveryLesson(text) {
  return typeof text === 'string' && text.trim().length >= 12 && text.length <= 300 &&
    !/(?:private[_ -]?key|seed phrase|mnemonic|password|api[_ -]?key|bearer\s)|\b(?:sk-[\w-]{12,}|[a-f0-9]{48,})\b/i.test(text);
}
