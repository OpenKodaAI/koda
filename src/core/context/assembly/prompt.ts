/**
 * The request shape assembly produces: a structural subset of the AI SDK's `ModelMessage`
 * (`ai` 7.1.4: `SystemModelMessage`, `UserModelMessage`, `AssistantModelMessage`,
 * `ToolModelMessage`). The Core outside `provider-net` may not import the SDK (lint, M2 §4.1),
 * so the shape is restated here; the runtime adapter hands it to the SDK unchanged.
 */

/** `providerOptions` / `providerMetadata`: per provider name, JSON values. */
import type { AttachmentPart } from '../../uploads';
export type ProviderOptions = Record<string, Record<string, JsonValue>>;
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface TextPart {
  type: 'text';
  text: string;
  providerOptions?: ProviderOptions;
}

export interface ReasoningPart {
  type: 'reasoning';
  text: string;
  providerOptions?: ProviderOptions;
}

export interface ToolCallPart {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
  providerOptions?: ProviderOptions;
}

export interface ToolResultPart {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output:
    | { type: 'text'; value: string }
    | { type: 'error-text'; value: string }
    | {
        type: 'content';
        value: [
          TextPart,
          { type: 'file'; mediaType: string; data: { type: 'data'; data: Uint8Array } },
        ];
      };
  providerOptions?: ProviderOptions;
}

export interface SystemPromptMessage {
  role: 'system';
  content: string;
  providerOptions?: ProviderOptions;
}

export type UserPart = TextPart | Exclude<AttachmentPart, { type: 'text' }>;
export interface UserPromptMessage {
  role: 'user';
  content: UserPart[];
  providerOptions?: ProviderOptions;
}

export interface AssistantPromptMessage {
  role: 'assistant';
  content: (TextPart | ReasoningPart | ToolCallPart)[];
  providerOptions?: ProviderOptions;
}

export interface ToolPromptMessage {
  role: 'tool';
  content: ToolResultPart[];
  providerOptions?: ProviderOptions;
}

export type PromptMessage =
  SystemPromptMessage | UserPromptMessage | AssistantPromptMessage | ToolPromptMessage;
