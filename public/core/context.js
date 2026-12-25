function clarificationThread(thread) {
  const question = thread.messages.find(message => message.intent === 'clarification')?.text;
  if (!question) return null;
  const answers = thread.messages.filter(message => message.intent === 'answer').map(message => message.text);
  return { question, answers, quote: thread.quote || '' };
}

export function clarificationContext(artifact) {
  return (artifact?.threads || []).filter(thread => thread.status === 'answered').map(clarificationThread).filter(details => details && details.answers.length).map(details => ({
    question: details.question,
    answer: details.answers.join('\n'),
    quote: details.quote
  }));
}

export function hasPendingClarifications(artifact) {
  return (artifact?.threads || []).some(thread => thread.status === 'answered' && !thread.appliedVersion);
}

export function questionContext(artifact) {
  return (artifact?.threads || []).map(clarificationThread).filter(Boolean).map(details => ({
    question: details.question,
    answer: details.answers.join('\n'),
    quote: details.quote
  }));
}
