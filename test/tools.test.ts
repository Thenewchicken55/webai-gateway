import test from 'node:test';
import assert from 'node:assert/strict';
import { emulationInstruction, normalizeTools, parseToolReply } from '../src/tools.js';

const definitions = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
    },
  },
  { name: 'write_file' },
  { type: 'function', function: { description: 'missing name' } },
  { nonsense: true },
];

test('normalizes OpenAI and bare tool definitions', () => {
  const tools = normalizeTools(definitions);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['read_file', 'write_file'],
  );
  assert.equal(tools[0].description, 'Read a file');
  assert.deepEqual(tools[0].parameters, { type: 'object', properties: { path: { type: 'string' } } });
  assert.equal(tools[1].description, undefined);
});

test('builds an instruction that lists the tools', () => {
  const instruction = emulationInstruction(normalizeTools(definitions));
  assert.match(instruction, /"name":"read_file"/);
  assert.match(instruction, /tool_calls/);
  assert.match(instruction, /only a JSON object/i);
});

test('parses a fenced tool call', () => {
  const reply = parseToolReply('```json\n{"tool_calls":[{"name":"read_file","arguments":{"path":"a.ts"}}]}\n```');
  assert.equal(reply.content, null);
  assert.deepEqual(reply.toolCalls, [{ name: 'read_file', arguments: '{"path":"a.ts"}' }]);
});

test('parses a prose-wrapped tool call', () => {
  const reply = parseToolReply(
    'I will read it.\n{"tool_calls":[{"name":"read_file","arguments":{"path":"a.ts"}}]}\nDone.',
  );
  assert.deepEqual(reply.toolCalls, [{ name: 'read_file', arguments: '{"path":"a.ts"}' }]);
});

test('accepts function-style calls and JSON-string arguments', () => {
  const reply = parseToolReply('{"tool_calls":[{"function":{"name":"run","arguments":"{\\"cmd\\":\\"ls\\"}"}}]}');
  assert.deepEqual(reply.toolCalls, [{ name: 'run', arguments: '{"cmd":"ls"}' }]);
});

test('wraps non-JSON arguments so clients can still parse them', () => {
  const reply = parseToolReply('{"tool_call":{"name":"run","arguments":"ls -la"}}');
  assert.deepEqual(reply.toolCalls, [{ name: 'run', arguments: '{"input":"ls -la"}' }]);
});

test('falls back to text content', () => {
  assert.deepEqual(parseToolReply('Just an answer.'), { content: 'Just an answer.' });
  assert.deepEqual(parseToolReply('{"content":"hi there"}'), { content: 'hi there' });
  assert.deepEqual(parseToolReply('{"tool_calls":[]}'), { content: '{"tool_calls":[]}' });
});
