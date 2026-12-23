// Unsloth's authenticated OpenAI-compatible API. Credentials stay in the main process.
import { modelThinking } from './model-profiles.mjs';
export const defaultUnslothUrl = 'http://127.0.0.1:8888';

export function normalizeUnslothUrl(value = defaultUnslothUrl) {
  const url = new URL(String(value).trim() || defaultUnslothUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Use an HTTP or HTTPS Unsloth address without credentials, query or fragment.');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  return url.href.replace(/\/+$/, '');
}

let connection = { url: defaultUnslothUrl, key: '', enabled: false };
export function configureUnsloth({ url = defaultUnslothUrl, key = '', enabled = true, ensure } = {}) {
  connection = { url: normalizeUnslothUrl(url), key: String(key), enabled, ensure };
}
export function isUnslothHost(host) {
  try { return connection.enabled && Boolean(host) && normalizeUnslothUrl(host) === connection.url; } catch { return false; }
}

export class UnslothClient {
  constructor({ url = connection.url, key = connection.key, fetchImpl = fetch, ensure = connection.ensure } = {}) {
    this.url = normalizeUnslothUrl(url);
    this.key = key;
    this.fetch = fetchImpl;
    this.ensure = ensure;
  }
  async request(path, { signal, timeout = 15000, ...options } = {}) {
    const send = () => this.fetch(this.url + path, {
      ...options, redirect: 'error',
      headers: { 'content-type': 'application/json', ...(this.key ? { Authorization: 'Bearer ' + this.key } : {}) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)].filter(Boolean))
    });
    let response;
    try { response=await send(); }
    catch (error) {
      signal?.throwIfAborted();
      if (error.cause?.code!=='ECONNREFUSED') throw error;
      if (!await this.ensure?.(this.url)) throw Error('Unsloth is offline. Start Studio and check the address under Backend.',{cause:error.cause});
      signal?.throwIfAborted();
      response=await send();
    }
    if (!response.ok) {
      // Server errors can echo requests. Never surface the key in errors or logs.
      const raw = (await response.text().catch(() => '')).slice(0, 2000);
      let detail;
      try { const data = JSON.parse(raw); detail = data.error?.message || data.error || data.detail; } catch {}
      if (typeof detail !== 'string') detail = 'HTTP ' + response.status;
      if (this.key) detail = detail.split(this.key).join('[redacted]');
      if (response.status === 401 || response.status === 403) detail = 'API key refused. Create a key in Unsloth Settings > API and save it in Nebula.';
      throw new Error('Unsloth: ' + detail);
    }
    return response;
  }
  async models({ signal } = {}) {
    const response = await this.request('/v1/models', { signal });
    const data = await response.json();
    if (!Array.isArray(data.data)) throw new Error('Unsloth returned an invalid model list. Check the API address.');
    return data.data.filter(model => typeof model.id === 'string').map(model => ({
      id: model.id, loaded: typeof model.loaded === 'boolean' ? model.loaded : null,
      ...(typeof model.quant === 'string' ? { quantization: model.quant } : {}),
      ...(typeof model.task === 'string' ? { task: model.task } : {}),
      ...(Number.isFinite(model.size) ? { size: model.size } : {}),
      ...(Number.isFinite(model.context_length) ? { context: model.context_length } : {}),
      ...(typeof model.parameter_size === 'string' ? { parameterSize: model.parameter_size } : {})
    }));
  }
  async preload(model, options = {}) {
    const started = Date.now();
    await this.chat({ messages: [{ role: 'user', content: 'Reply OK.' }], settings: { ...options, model, numPredict: 1 }, signal: options.signal });
    return Math.round((Date.now() - started) / 100) / 10;
  }
  async chat({ messages, tools = [], settings, signal, onDelta, format, repetitionStart = () => -1, conciseThinkingChars = 2000 }) {
    if (!settings.model) throw new Error('Choose an Unsloth model in Dashboard > Models. Use Check connection in Settings > Backend to list available models.');
    const stopReply = new AbortController();
    const reasoning = modelThinking(settings);
    const body = {
      model: settings.model, messages: openAiMessages(messages), stream: true,
      stream_options: { include_usage: true }, max_tokens: settings.numPredict || 8192,
      // Nebula executes tools through its existing validation and permission boundary.
      enable_tools: false,
      ...(tools.length ? { tools } : {}),
      ...(settings.temperature != null ? { temperature: settings.temperature } : {}),
      ...(settings.think === false ? { chat_template_kwargs: { enable_thinking: false } }
        : typeof reasoning === 'string' ? { reasoning_effort: reasoning } : {}),
      ...(format ? { response_format: typeof format === 'object'
        ? { type: 'json_schema', json_schema: { name: 'response', schema: format } } : { type: 'json_object' } } : {})
    };
    const response = await this.request('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body),
      signal: AbortSignal.any([signal, stopReply.signal].filter(Boolean)), timeout: settings.requestTimeoutMs || 600000 });
    if (!response.body) throw new Error('Unsloth returned no response stream.');
    const reply = { content: '', thinking: '', tool_calls: [], promptTokens: null, outputTokens: null,
      doneReason: null, promptSeconds: null, outputSeconds: null };
    const calls = new Map();
    const decoder = new TextDecoder();
    let buffer = '', event = [], finished = false, checkedAt = 0, thoughtAt = 0;
    const consumeEvent = () => {
      if (!event.length) return;
      const text = event.join('\n'); event = [];
      if (text === '[DONE]') { finished = true; return; }
      const chunk = JSON.parse(text);
      if (chunk.error) throw new Error('Unsloth reported an inference error. Check its server log.');
      if (chunk.usage) {
        reply.promptTokens = chunk.usage.prompt_tokens ?? null;
        reply.outputTokens = chunk.usage.completion_tokens ?? null;
      }
      const choice = chunk.choices?.find(item => item.index === 0) ?? chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta || {};
      const thinking = delta.reasoning_content || delta.reasoning || '';
      if (thinking) { reply.thinking += thinking; onDelta?.({ thinking }); }
      if (delta.content) { reply.content += delta.content; onDelta?.({ content: delta.content }); }
      for (const part of delta.tool_calls || []) {
        const index = part.index ?? 0;
        const call = calls.get(index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name += part.function.name;
        if (part.function?.arguments) call.function.arguments += part.function.arguments;
        calls.set(index, call);
      }
      if (choice.finish_reason) {
        finished = true;
        reply.doneReason = ({ stop: 'stop', tool_calls: 'stop', length: 'length' })[choice.finish_reason] || choice.finish_reason;
      }
    };
    const line = text => {
      if (!text) consumeEvent();
      else if (text.startsWith('data:')) event.push(text.slice(5).trimStart());
    };
    const guarded = () => {
      for (const [key, threshold, previous] of [['content', 300, checkedAt], ['thinking', 500, thoughtAt]]) {
        if (reply[key].length - previous >= threshold) {
          if (key === 'content') checkedAt = reply[key].length; else thoughtAt = reply[key].length;
          const start = repetitionStart(reply[key]);
          if (start >= 0) { reply[key] = reply[key].slice(0, start).trimEnd(); reply.doneReason = 'repetition'; return true; }
        }
      }
      if (settings.thinkingEffort === 'concise' && !reply.content && !calls.size && reply.thinking.length > conciseThinkingChars) {
        reply.doneReason = 'thinking-limit'; return true;
      }
      return false;
    };
    try {
      for await (const part of response.body) {
        buffer += decoder.decode(part, { stream: true });
        const lines = buffer.split('\n'); buffer = lines.pop();
        for (const text of lines) line(text.replace(/\r$/, ''));
        if (guarded()) { stopReply.abort(); return reply; }
      }
      buffer += decoder.decode();
      if (buffer) line(buffer.replace(/\r$/, ''));
      consumeEvent();
    } finally {
      // Also cancel a stream when parsing fails so the model stops generating.
      stopReply.abort();
    }
    if (!finished) throw new Error('Unsloth stream ended before completion. Retry the message.');
    // A truncated or malformed call must never be executed with guessed/default arguments.
    if (calls.size && reply.doneReason === 'length') throw new Error('Unsloth tool call exceeded the reply budget. Increase the reply token limit.');
    reply.tool_calls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call], index) => {
      let args;
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { throw new Error('Unsloth returned malformed tool arguments. No tool was executed.'); }
      if (!call.function.name || !args || typeof args !== 'object' || Array.isArray(args))
        throw new Error('Unsloth returned an invalid tool call. No tool was executed.');
      return { ...call, id: call.id || 'call_' + index, function: { ...call.function, arguments: args } };
    });
    return reply;
  }
}

/** Match Nebula's named tool observations to OpenAI call IDs, including older saved transcripts. */
export function openAiMessages(messages) {
  let pending = [], serial = 0;
  return messages.map(message => {
    const result = { role: message.role, content: message.content || '' };
    if (message.role === 'assistant') {
      pending = (message.tool_calls || []).map(call => ({
        id: call.id || 'nebula_call_' + serial++, type: 'function',
        function: { name: call.function.name, arguments: typeof call.function.arguments === 'string'
          ? call.function.arguments : JSON.stringify(call.function.arguments || {}) }
      }));
      if (pending.length) result.tool_calls = pending.map(call => ({ ...call }));
      if (message.thinking) result.reasoning_content = message.thinking;
    }
    if (message.role === 'tool') {
      const index = message.tool_call_id ? pending.findIndex(call => call.id === message.tool_call_id)
        : pending.findIndex(call => call.function.name === message.tool_name);
      if (index >= 0) result.tool_call_id = pending.splice(index, 1)[0].id;
      else return { role: 'user', content: 'Earlier tool observation (' + (message.tool_name || 'tool') + '):\n' + result.content };
    }
    if (message.images?.length && message.role === 'user') result.content = [
      { type: 'text', text: result.content },
      ...message.images.map(data => ({ type: 'image_url', image_url: { url: /^data:/.test(data) ? data : 'data:image/png;base64,' + data } }))
    ];
    return result;
  });
}

export async function unslothModels(options) { return new UnslothClient().models(options); }
