export function exportChatMarkdown(chat) {
  const lines = [`# ${chat.title}`, '', '**You**', '', chat.request.text, ''];
  if (chat.artifact) {
    lines.push('**Sharpen**', '', chat.artifact.content, '');
    for (const thread of chat.artifact.threads) {
      if (thread.quote) lines.push(`> Selected: ${thread.quote.replace(/\n/g, ' ')}`, '');
      for (const message of thread.messages) {
        lines.push(`**${message.role === 'user' ? 'You' : 'Sharpen'}:** ${message.text}`, '');
      }
    }
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
