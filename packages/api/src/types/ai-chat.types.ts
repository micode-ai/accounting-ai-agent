/**
 * AI Chat Types
 * Types for the AI accounting chat agent
 */

import type { PayslipAttachment } from '../services/hr/payslip/lookup';

// ============================================
// LLM PROVIDER TYPES
// ============================================

export type LLMProvider = 'openai' | 'google';

export interface LLMConfig {
  provider: LLMProvider;
  model: string;
  maxTokens?: number;
  temperature?: number;
}

export const DEFAULT_LLM_CONFIG: Record<LLMProvider, LLMConfig> = {
  openai: {
    provider: 'openai',
    model: 'gpt-6-luna',
    maxTokens: 4096,
    temperature: 0.7,
  },
  google: {
    provider: 'google',
    model: 'gemini-2.5-flash',
    maxTokens: 4096,
    temperature: 0.7,
  },
};

/** OpenAI switches these off on 2027-01-14. They may still be stored in user settings or DEFAULT_LLM_MODEL. */
const RETIRED_OPENAI_MODELS = /^gpt-(4o|4o-mini|4\.1|4\.1-mini)(-\d{4}-\d{2}-\d{2})?$/;

/** The model to call for a stored setting: a retired one becomes the provider default. */
export function resolveChatModel(provider: LLMProvider, model?: string): string | undefined {
  if (provider === 'openai' && model && RETIRED_OPENAI_MODELS.test(model)) return DEFAULT_LLM_CONFIG.openai.model;
  return model;
}

/**
 * GPT-6 in Chat Completions rejects `max_tokens`, and rejects `temperature` unless reasoning is off.
 * This LangChain version knows neither parameter, so they go through `modelKwargs`.
 */
export function gpt6Params(maxTokens?: number): Record<string, unknown> {
  return { reasoning_effort: 'none', max_completion_tokens: maxTokens };
}

// ============================================
// MESSAGE TYPES
// ============================================

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: Date;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  metadata?: MessageMetadata;
  authorId?: string;
  authorName?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface MessageMetadata {
  model?: string;
  provider?: LLMProvider;
  tokens?: {
    prompt: number;
    completion: number;
  };
  processingTimeMs?: number;
  /** Assistant answer used a reminder tool: the web chat renders the live reminder list under it. */
  reminders?: boolean;
  /** Payslips attached by get_payslip (record ids and periods only): web download buttons, Telegram documents. */
  payslips?: PayslipAttachment[];
  /** Receipt-photo card state (web chat receipt OCR -> expense flow). */
  receipt?: {
    ocrId: string;
    ownerId: string;
    status: 'pending' | 'added' | 'cancelled' | 'expired';
  };
  /** Set on the user message that carries an uploaded receipt photo (not a typed prompt). */
  receiptUpload?: boolean;
}

// ============================================
// CONVERSATION TYPES
// ============================================

export interface AIConversationData {
  id: string;
  userId: string;
  title: string;
  topic?: string;
  messages: ChatMessage[];
  graphState?: ConversationGraphState;
  isShared?: boolean;
  organizationId?: string;
  ownerName?: string;
  /** The thread holds private or other-business AI Budget data (the share dialog warns). */
  containsPrivateAiBudgetData?: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date;
}

export interface ConversationGraphState {
  lastToolCalls?: ToolCall[];
  companyDataCached?: boolean;
  userLanguage?: 'pl' | 'en' | 'ru';
}

// ============================================
// API REQUEST/RESPONSE TYPES
// ============================================

export interface CreateConversationRequest {
  title?: string;
}

export interface CreateConversationResponse {
  id: string;
  title: string;
  createdAt: Date;
}

export interface SendMessageRequest {
  content: string;
  provider?: LLMProvider;
}

export interface SendMessageResponse {
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
}

export interface ConversationListItem {
  id: string;
  title: string;
  topic?: string;
  lastMessage?: string;
  messageCount: number;
  isShared?: boolean;
  ownerName?: string;
  containsPrivateAiBudgetData?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ============================================
// TOOL DEFINITIONS
// ============================================

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, ToolParameter>;
    required?: string[];
  };
}

export interface ToolParameter {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: string[];
  items?: ToolParameter;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  result: string;
  error?: string;
}

// ============================================
// WFIRMA TOOL TYPES
// ============================================

export interface GetContractorsArgs {
  search?: string;
  nip?: string;
  limit?: number;
}

export interface GetFinancialSummaryArgs {
  year: number;
}

export interface GetInvoicesArgs {
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  limit?: number;
}

// ============================================
// SERVICE TYPES
// ============================================

export interface AIChatServiceConfig {
  defaultProvider: LLMProvider;
  // Removed: API keys now stored only in database (user_api_credentials)
}

// ============================================
// TTS TYPES
// ============================================

export type Locale = 'en' | 'pl' | 'ru';

export type TTSSkipReason = 'disabled' | 'code_heavy' | 'table_content' | 'no_api_key' | 'error';

export interface TTSMetadata {
  locale: Locale;
  audioBase64?: string;
  skipped?: boolean;
  skipReason?: TTSSkipReason;
}

// ============================================
// RESULT TYPES
// ============================================

export interface ProcessMessageResult {
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
  toolsUsed?: string[];
  tts?: TTSMetadata;
  /** Language of the answer (follow-up texts such as Telegram file errors use it). */
  locale?: Locale;
}
