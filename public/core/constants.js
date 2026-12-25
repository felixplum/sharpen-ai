export const SCHEMA_VERSION = 3;
export const INTENT_MODEL = 'mistral-5-nano';

export const DEFAULT_SETTINGS = {
  model: 'mistral-large-latest',
  apiRoute: '/api/mistral',
  temperature: 0.2,
  maxTokens: 4000,
  timeoutMs: 90000,
  replyPrompt: 'Answer the request directly in the format that fits it: ordinary prose, headings, lists, tables, code, or quotes. Use Markdown when it makes the reply clearer, and do not force a list. Provide the best complete answer with the available information.',
  revisePrompt: 'Revise the current reply using the user’s feedback. Stay as close as possible to the current reply in structure, wording, and meaning. Change only what the feedback requires and preserve everything else. Treat the selected text and its surrounding element as the focus of the feedback when provided, and never revive removed content unless the feedback asks for it. Answered clarifying questions are soft preferences for the next revision; do not mention them or let them override newer feedback.',
  questionPrompt: 'Answer the user’s question using the original request, the current reply, any selected text and its surrounding element, and the existing note conversation. Be direct and concise. Do not rewrite the reply or describe changes to it.',
  clarificationPrompt: 'Suggest only the few highest-impact clarifying questions whose answers would materially improve the current reply. Focus on consequential unknowns rather than trivial preferences, and do not ask about information already supplied.'
};
