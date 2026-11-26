export type CompletionChunk = {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: [{ index: 0; delta: { role?: 'assistant'; content?: string }; finish_reason: string | null }];
};

export type OpenAIError = {
  error: { message: string; type: string; code?: string; site?: string };
};
