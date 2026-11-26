/**
 * Chat web UIs have no function-calling API, so tool requests are either
 * rejected or emulated: the model is asked for one JSON tool call and the
 * reply is translated back into OpenAI's `tool_calls` shape. That is
 * best-effort prompting, not a real tool API.
 */

export type ToolFunction = {
  name: string;
  description?: string;
  parameters?: unknown;
};

export type ParsedReply = {
  content: string | null;
  toolCalls?: { name: string; arguments: string }[];
};

/** Accept OpenAI (`{type:'function',function:{...}}`) and bare function objects. */
export function normalizeTools(tools: unknown[] | undefined): ToolFunction[] {
  const normalized: ToolFunction[] = [];
  for (const entry of tools ?? []) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const fn = (record.function && typeof record.function === 'object' ? record.function : record) as Record<string, unknown>;
    if (typeof fn.name !== 'string' || !fn.name.trim()) continue;
    normalized.push({
      name: fn.name.trim(),
      ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
      ...(fn.parameters !== undefined ? { parameters: fn.parameters } : {}),
    });
  }
  return normalized;
}

export function emulationInstruction(tools: ToolFunction[]): string {
  return [
    'You can request tools. If the request needs one, reply with ONLY a JSON object and nothing else:',
    '{"tool_calls":[{"name":"<tool name>","arguments":{...}}]}',
    'Use a tool only when it is required; otherwise answer normally. Do not wrap the JSON in markdown fences or add prose.',
    `Tools: ${JSON.stringify(tools)}`,
  ].join('\n');
}

/** OpenAI's `arguments` is a JSON string; keep valid JSON and wrap anything else. */
function normalizeArguments(value: unknown): string {
  if (typeof value === 'string') {
    try {
      JSON.parse(value);
      return value;
    } catch {
      return JSON.stringify({ input: value });
    }
  }
  return JSON.stringify(value ?? {});
}

function callsOf(value: unknown): { name: string; arguments: string }[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  const raw = Array.isArray(record.tool_calls)
    ? record.tool_calls
    : record.tool_call
      ? [record.tool_call]
      : [];
  const calls: { name: string; arguments: string }[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const call = entry as Record<string, unknown>;
    const fn = (call.function && typeof call.function === 'object' ? call.function : call) as Record<string, unknown>;
    if (typeof fn.name !== 'string' || !fn.name.trim()) continue;
    calls.push({ name: fn.name.trim(), arguments: normalizeArguments(fn.arguments) });
  }
  return calls;
}

/** Parse a tool call from a plain, fenced or prose-wrapped JSON reply. */
export function parseToolReply(text: string): ParsedReply {
  const trimmed = text.trim();
  const candidates = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) candidates.push(fenced[1].trim());
  const braces = /\{[\s\S]*\}/.exec(trimmed);
  if (braces) candidates.push(braces[0]);

  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    const calls = callsOf(value);
    if (calls.length) return { content: null, toolCalls: calls };
    if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).content === 'string') {
      return { content: (value as { content: string }).content };
    }
  }
  return { content: text };
}
