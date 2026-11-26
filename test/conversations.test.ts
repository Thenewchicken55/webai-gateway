import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationKey, sanitizeConversationId } from '../src/conversations.js';

test('sanitizes client conversation ids', () => {
  assert.equal(sanitizeConversationId('  chat-42  '), 'chat-42');
  assert.equal(sanitizeConversationId('user@example.com/../etc'), 'userexample.com..etc');
  assert.equal(sanitizeConversationId('../../etc/passwd'), '....etcpasswd');
  assert.equal(sanitizeConversationId('x'.repeat(300))?.length, 120);
  assert.equal(sanitizeConversationId('   '), undefined);
  assert.equal(sanitizeConversationId(undefined), undefined);
});

test('keeps conversation keys distinct per provider and profile', () => {
  assert.notEqual(conversationKey('copilot', 'same'), conversationKey('claude', 'same'));
  assert.notEqual(conversationKey('copilot', 'same'), conversationKey('copilot', 'same', 'work'));
  assert.equal(conversationKey('copilot', 'same'), conversationKey('copilot', 'same', 'default'));
});
