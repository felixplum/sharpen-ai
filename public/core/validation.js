import { SCHEMA_VERSION } from './constants.js';

function validMessage(message) {
  return Boolean(message && typeof message.id === 'string' && ['user', 'assistant'].includes(message.role) && typeof message.text === 'string'
    && (message.role === 'assistant' || ['question', 'feedback', 'answer'].includes(message.intent)));
}

function validThread(thread) {
  return Boolean(thread && typeof thread.id === 'string' && typeof thread.quote === 'string'
    && (thread.surroundingText === undefined || typeof thread.surroundingText === 'string')
    && (thread.status === undefined || ['open', 'answered'].includes(thread.status))
    && (thread.impact === undefined || Number.isFinite(thread.impact))
    && (thread.appliedVersion === undefined || Number.isInteger(thread.appliedVersion))
    && Array.isArray(thread.messages) && thread.messages.length > 0 && thread.messages.every(validMessage));
}

function validVersion(version) {
  return Boolean(version && Number.isInteger(version.version) && version.version >= 1 && typeof version.content === 'string'
    && typeof version.note === 'string' && typeof version.createdAt === 'string');
}

function validArtifact(artifact) {
  return Boolean(artifact && typeof artifact.content === 'string' && artifact.content.trim() && Number.isInteger(artifact.version) && artifact.version >= 1
    && typeof artifact.note === 'string' && typeof artifact.createdAt === 'string' && typeof artifact.updatedAt === 'string'
    && Array.isArray(artifact.history) && artifact.history.every(validVersion)
    && Array.isArray(artifact.threads) && artifact.threads.every(validThread));
}

export function isValidChat(value) {
  return Boolean(value && value.schemaVersion === SCHEMA_VERSION && typeof value.id === 'string' && typeof value.title === 'string'
    && value.request && typeof value.request.id === 'string' && typeof value.request.text === 'string'
    && (value.artifact === null || validArtifact(value.artifact)));
}
