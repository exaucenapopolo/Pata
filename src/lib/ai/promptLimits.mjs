export const ASSISTANT_MESSAGE_LIMIT = 1800;
export const ASSISTANT_DOCUMENT_LIMIT = 5000;
const DOCUMENT_CONTEXT_MARKER = 'CONTENU DU DOCUMENT :';

export function getAssistantPromptLimit(value) {
  return String(value || '').includes(DOCUMENT_CONTEXT_MARKER)
    ? ASSISTANT_DOCUMENT_LIMIT
    : ASSISTANT_MESSAGE_LIMIT;
}

/**
 * Keeps assistant prefills within the exact limit while retaining both the
 * opening context and the final instructions when a prompt must be shortened.
 */
export function fitAssistantPrompt(value) {
  const prompt = String(value || '');
  const limit = getAssistantPromptLimit(prompt);
  if (prompt.length <= limit) return { text: prompt, limit, truncated: false };

  const marker = '\n[… contexte condensé pour respecter la limite de Mč …]\n';
  const endingLength = Math.min(180, Math.floor((limit - marker.length) * 0.12));
  const beginningLength = Math.max(0, limit - marker.length - endingLength);
  const text = prompt.slice(0, beginningLength).trimEnd() + marker + prompt.slice(-endingLength).trimStart();
  return { text: text.slice(0, limit), limit, truncated: true };
}