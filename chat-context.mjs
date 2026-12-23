/** Only self-contained social/capability questions qualify; task requests keep normal routing. */
/** The arithmetic expression of a message that is nothing but arithmetic ("Calculate 17 * 23 + 19."), else null. */
export function standaloneMath(text) {
  const value = String(text || '').trim().toLowerCase().replace(/[!?.,]+$/g, '').trim();
  const math = value.replace(/^(?:calculate|compute|evaluate|what is|what's)\s*:?\s+/i, '');
  return math.length <= 2000 && /\d/.test(math) && /[+*/×÷^%]|\d\s*-\s*\d/.test(math) && /^[\d\s.eE+*/×÷^%()−-]+$/.test(math) && !/^\d{4}-\d{2}-\d{2}$/.test(math) ? math : null;
}

export function isLightweightChat(text) {
  const value = String(text || '').trim().toLowerCase().replace(/[!?.,]+$/g, '').trim();
  if (standaloneMath(text)) return true;
  return /^(?:hi|hello|hey|thanks|thank you|good morning|good evening)$/.test(value) ||
    /^(?:(?:hi|hello|hey)[,! .]+)?(?:what (?:are you good at|can you do)|how are you|who are you)$/.test(value);
}

// Words that ask for deliberate work: these turns keep full thinking under Auto, whatever their length.
const deliberateWork = /\b(?:research|search|browse|look up|web|investigate|analy[sz]e|analysis|compare|plan|design|architect|debug|fix|bug|error|prove|proof|derive|step by step|think (?:hard|carefully|it through)|reason|code|coding|script|program|function|algorithm|refactor|implement|build|deploy|calculate|solve|math|equation|translate|summari[sz]e|review|audit)\b/i;

/**
 * Thinking for one turn when the setting is Auto: 'concise' for a short, self-contained chat turn (no workspace
 * folder, attachment, image, skill, or words asking for deliberate work), 'full' otherwise. Measured on
 * gemma4:12b at 32K, five simple chat tasks took a median 26.1 s with full thinking and 6.4 s with concise,
 * with the same answers; tool tasks in a folder were not faster with concise thinking, so they keep full.
 */
export function autoThinkingEffort({ task = '', folder = '', images = 0, attachedText = '', skills = 0, forced = false, imageMode = false } = {}) {
  const text = String(task || '').trim();
  const simple = !folder && !images && !attachedText && !skills && !forced && !imageMode && text.length > 0 && text.length <= 400 && !deliberateWork.test(text);
  return simple ? 'concise' : 'full';
}

/** Compact guidance is opt-in and only applies to a self-contained, first-turn reply. */
export function canCompactChatContext(input = {}) {
 if(input.hasHistory || input.recalled || autoThinkingEffort(input)!=='concise')return false;
 const instruction=String(input.task||'').replace(/"[^"\n]*"|“[^”\n]*”/g,'');
 return !/\b(?:file|folder|directory|save|export|delete|remove|open|close|edit|update|replace|insert|upload|download|install|run|execute|terminal|shell|tool|skill|project|app|website|email|send|generate|image|video|pdf|markdown)\b|https?:\/\/|[A-Za-z]:\\|\.[a-z0-9]{1,6}\b/i.test(instruction);
}

export function explicitlyRequestsCpuOpinion(text) {
  const instructions = String(text || '').replace(/```[\s\S]*?```|^>.*$/gm, '').replace(/"[^"\n]*"|“[^”\n]*”/g, '');
  const requests = instructions.matchAll(/\b(?:call|invoke|use)\s+(?:the\s+)?(?:tool\s+)?`?(?:cpu_)?second_opinion\b|\b(?:ask|consult)\s+(?:Qwen|Gemma|Smart)\b|\b(?:get|request)\s+(?:a\s+)?second opinion\b/gi);
  return [...requests].some(match => !/(?:do not|don't|never|avoid|without)\s*$/i.test(instructions.slice(0, match.index)));
}

/** A conservative estimate, not a model tokenizer. Never trim user text to satisfy this check. */
export function cpuPromptBudget(messages, tools, settings) {
  const bytes = Buffer.byteLength(JSON.stringify({ messages, tools }), 'utf8');
  const estimatedTokens = Math.ceil(bytes / 3) + 512;
  const replyReserve = Math.min(settings.numPredict || 2048, Math.floor(settings.numCtx / 4));
  return { bytes, estimatedTokens, replyReserve, context: settings.numCtx, fits: estimatedTokens + replyReserve <= settings.numCtx };
}
export function checkCpuPromptBudget(messages, tools, settings) {
  if (!(settings.cpuOnly ?? settings.useCpuModel)) return;
  const { estimatedTokens, replyReserve, fits } = cpuPromptBudget(messages, tools, settings);
  if (!fits) {
    throw new Error('This CPU chat request is too large for the ' + settings.numCtx + '-token context (estimated ' + estimatedTokens + ' input tokens plus reply space). ' +
      'Shorten the message or attached excerpts, start a new chat, increase CPU context in Dashboard > Model settings (up to 16384), or select Gemma for its larger context. Your message has not been truncated.');
  }
}
