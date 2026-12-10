/**
 * AI Chat Service Utilities
 * Language detection and helper functions
 */

import { Locale, getOcrTranslations } from '../../i18n';
import type { ChatMessage } from '../../types/ai-chat.types';

/**
 * Detect locale from user message text
 * Uses simple heuristics: Cyrillic = Russian, Polish diacritics = Polish, else English
 */
export function detectLocale(text: string): Locale {
  // Check for Cyrillic characters (Russian)
  const cyrillicPattern = /[\u0400-\u04FF]/;
  if (cyrillicPattern.test(text)) {
    return 'ru';
  }

  // Check for Polish-specific diacritics
  const polishPattern = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
  if (polishPattern.test(text)) {
    return 'pl';
  }

  // Default to English for Latin text without Polish diacritics
  return 'en';
}

/**
 * Generate a default conversation title
 */
export function generateConversationTitle(): string {
  const now = new Date();
  return `Chat ${now.toLocaleDateString('pl-PL')} ${now.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`;
}

/**
 * Generate title from first message
 */
export function generateTitleFromMessage(message: string): string {
  const truncated = message.substring(0, 50);
  return truncated.length < message.length ? `${truncated}...` : truncated;
}

const RECEIPT_PHOTO_LABELS = new Set(
  (['pl', 'en', 'ru'] as const).map(locale => `📷 ${getOcrTranslations(locale).receiptPhoto}`)
);

/**
 * True for the user message created by a receipt-photo upload (not a typed prompt),
 * so it never counts as the conversation's "first user message" for the title.
 */
export function isReceiptUploadMessage(message: ChatMessage): boolean {
  return (
    message.metadata?.receiptUpload === true ||
    message.metadata?.receipt !== undefined ||
    RECEIPT_PHOTO_LABELS.has(message.content)
  );
}

/**
 * Sanitize user-controlled or external data before embedding in AI prompts.
 * Strips markdown structural elements (headings, bold, italic) that could be
 * interpreted as prompt instructions rather than data content.
 */
export function sanitizeForPrompt(value: string, maxLength = 500): string {
  return value
    .slice(0, maxLength)
    .replace(/^#{1,6}\s+/gm, '')       // strip markdown headings
    .replace(/\*\*(.*?)\*\*/g, '$1')   // strip bold (**)
    .replace(/__(.*?)__/g, '$1')       // strip bold (__)
    .replace(/\*(.*?)\*/g, '$1')       // strip italic (*)
    .replace(/_(.*?)_/g, '$1')         // strip italic (_)
    .trim();
}
