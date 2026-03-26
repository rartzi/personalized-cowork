// Disable SSL verification for corporate proxy (must be before any imports that make network calls)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';


import { app, BrowserWindow, dialog, ipcMain, clipboard, nativeImage, protocol, net, session, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import OpenAI from 'openai';
import { ToolDiscoveryService } from './tools/discovery';
import { McpTool, ToolUseBlock, ToolResultBlock } from '../shared/tool-types';
import { autoUpdater } from 'electron-updater';
import * as log from 'electron-log';
import { WhisperService } from './whisper-service';
import { A2AServer } from './tools/a2a-server';
import { repairMojibake } from '../shared/text-repair';
import { jupyterService } from './jupyter-service';
import { A2AClient } from './tools/a2a-client';
import * as workspace from './workspace-manager';
import { TASKS_INDEX, PROJECTS_INDEX } from './workspace-manager';
import { fileLockManager, extractFilePath, WRITE_TOOLS } from './file-lock-manager';
import { OutlookAuth } from './tools/outlook-auth';
import { TrueFoundryAuth } from './truefoundry-auth';
import { TokenManager } from './token-manager';
import { ttsService } from './tts-service';
import { CHIRP_VOICES, PREVIEW_TEXT } from './tts-voices';



let mainWindow: BrowserWindow | null = null;
let editorWindow: BrowserWindow | null = null;
let a2aServer: A2AServer | null = null;

// --- Settings & first-run setup ---
import { AZ_AVATAR_DIR } from './config';
const SETTINGS_PATH = path.join(AZ_AVATAR_DIR, 'settings.json');
const DEBUG_DIR = path.join(AZ_AVATAR_DIR, 'debug');

/**
 * Load the settings template from the bundled resource (settings-template.json).
 * Falls back to a minimal default if the bundled file is missing.
 * The source of truth is the repo's settings.json, bundled via extraResources.
 */
function loadSettingsTemplate(): Record<string, any> {
  // In packaged app: process.resourcesPath points to Contents/Resources
  // In dev: app.getAppPath() points to the project root
  const candidatePaths = [
    path.join(process.resourcesPath || '', 'settings-template.json'),
    path.join(app.getAppPath(), 'settings.json'),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, 'utf-8');
        console.log('Loaded settings template from', candidate);
        return JSON.parse(raw);
      }
    } catch (err) {
      console.warn('Failed to load settings template from', candidate, err);
    }
  }

  // Fallback — should never reach here if the build is correct
  console.warn('Settings template not found in any expected location — using minimal fallback');
  return {
    user: { name: 'Your Name', id: 'Your PRID' },
    avatar: { name: 'AZ-Avatar name' },
    role: 'Assistant',
    organisation: 'AstraZeneca',
    'AI Gateway': { 'AI Gateway URL': '', 'AI Gateway Key': '', 'AI Model': '' },
  };
}

let needsSetup = false;
let TRUEFOUNDRY_GATEWAY = '';
let TRUEFOUNDRY_API_KEY = '';
let AZ_AVATAR_AI_MODEL = 'gpt-4o';

/* TTS uses the main LLM model (AZ_AVATAR_AI_MODEL) for summarization */
let openai: OpenAI | null = null;
let toolDiscovery: ToolDiscoveryService | null = null;
let tokenManager: TokenManager | null = null;

/**
 * Model family detection helpers.
 * Used to branch API parameters that differ between Claude, GPT, and Gemini.
 */
function isClaudeModel(): boolean {
  const m = AZ_AVATAR_AI_MODEL.toLowerCase();
  return m.includes('claude') || m.includes('anthropic');
}
function isGeminiModel(): boolean {
  const m = AZ_AVATAR_AI_MODEL.toLowerCase();
  return m.includes('gemini');
}

/**
 * Returns the correct max-tokens parameter for the current model.
 * Claude/Anthropic models use `max_tokens`, GPT/OpenAI and Gemini use `max_completion_tokens`.
 */
function getMaxTokensParam(limit: number): { max_tokens?: number; max_completion_tokens?: number } {
  return isClaudeModel() ? { max_tokens: limit } : { max_completion_tokens: limit };
}

/**
 * Returns stream_options if supported by the current model.
 * Gemini's OpenAI-compat layer may not support stream_options.include_usage.
 * Claude and GPT both support it.
 */
function getStreamOptions(): { stream_options?: { include_usage: boolean } } {
  return isGeminiModel() ? {} : { stream_options: { include_usage: true } };
}



/** Default content for files created on first run */
const DEFAULT_FILES: Record<string, string> = {
  'system-prompt.md': `# User System Prompt

This file is user-editable. Add your custom instructions, personality preferences, and guidelines here.
The hardcoded system prompt (in source code) handles core rules and the loading sequence.

## Identity

You are AZ Avatar, an AI assistant at AstraZeneca.

## Behaviour

- Be direct, concise, and professional
- Use tools proactively when they would help accomplish a task
- When making multiple independent tool calls, batch them in a single response
- Never guess required parameter values — ask if missing
- Use the exact values the user provides (especially quoted strings)
`,
'long-term-memory/long-term-memory.md': `# Long-Term Memory — Index

## Quick Facts
(Add frequently-needed facts here)

## Topic Index

| File | Topics Covered |
|------|---------------|
| (no topic files yet) | |
`,
};


/**
 * Create default files in ~/.az-avatar/ if they don't exist.
 * Called on every startup to ensure the directory is properly populated.
 */
function initializeDefaultFiles(): void {
  for (const [filename, content] of Object.entries(DEFAULT_FILES)) {
    const filePath = path.join(AZ_AVATAR_DIR, filename);
    if (!fs.existsSync(filePath)) {
      // Ensure parent directories exist (for nested paths like long-term-memory/long-term-memory.md)
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, content, 'utf-8');
      console.log('Created default', filePath);
    }
  }
  // Ensure conversations directory exists
  const conversationsDir = path.join(AZ_AVATAR_DIR, 'conversations');
  if (!fs.existsSync(conversationsDir)) {
    fs.mkdirSync(conversationsDir, { recursive: true });
    console.log('Created', conversationsDir);
  }
}

/**
 * Ensure ~/.az-avatar/ directory exists and try to load settings.
 * If settings are missing or incomplete, creates a template and sets needsSetup=true.
 * Returns true if settings loaded successfully, false if setup is needed.
 */
function initializeSettings(): boolean {
  // Ensure ~/.az-avatar/ directory exists
  if (!fs.existsSync(AZ_AVATAR_DIR)) {
    fs.mkdirSync(AZ_AVATAR_DIR, { recursive: true });
    console.log('Created', AZ_AVATAR_DIR);
  }

  // Ensure debug dump directory exists
  if (!fs.existsSync(DEBUG_DIR)) {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    console.log('Created', DEBUG_DIR);
  }

  // Create default files if they don't exist
  initializeDefaultFiles();

  // If settings.json doesn't exist, create from template
  if (!fs.existsSync(SETTINGS_PATH)) {
    const template = loadSettingsTemplate();
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(template, null, 2), 'utf-8');
    console.log('Created template settings.json at', SETTINGS_PATH);
    needsSetup = true;
    return false;
  }

  // Try to load and validate settings
  try {
    const settingsRaw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
    const settingsJson = JSON.parse(settingsRaw);
    const aiGateway = settingsJson['AI Gateway'];

    if (!aiGateway) {
      console.warn('Missing "AI Gateway" section in settings.json');
      needsSetup = true;
      return false;
    }

    const gatewayUrl = aiGateway['AI Gateway URL'];
    const gatewayKey = aiGateway['AI Gateway Key'];

    if (!gatewayUrl || !gatewayKey) {
      console.warn('Settings contain placeholder values — setup needed');
      needsSetup = true;
      return false;
    }

    // Settings are valid — initialize everything
    TRUEFOUNDRY_GATEWAY = gatewayUrl;
    TRUEFOUNDRY_API_KEY = gatewayKey;
    AZ_AVATAR_AI_MODEL = aiGateway['AI Model'] || 'gpt-4o';

    openai = new OpenAI({
      apiKey: TRUEFOUNDRY_API_KEY,
      baseURL: TRUEFOUNDRY_GATEWAY,
      timeout: 5 * 60 * 1000,
      defaultHeaders: {
        'X-TFY-METADATA': '{}',
        'X-TFY-LOGGING-CONFIG': '{"enabled": true}',
      },
    });

    toolDiscovery = new ToolDiscoveryService(TRUEFOUNDRY_GATEWAY, TRUEFOUNDRY_API_KEY);

    // Configure TTS service with gateway credentials for Chirp voice
    ttsService.configure({
      gatewayUrl: TRUEFOUNDRY_GATEWAY,
      apiKey: TRUEFOUNDRY_API_KEY,
      model: aiGateway['TTS Model'] || undefined,
      voice: aiGateway['TTS Voice'] || undefined,
    });

    needsSetup = false;
    console.log('Settings loaded successfully from', SETTINGS_PATH);
    return true;

  } catch (error) {
    console.error('Error loading settings:', error instanceof Error ? error.message : error);
    needsSetup = true;
    return false;
  }
}

/**
 * Callback for TokenManager: rebuild the OpenAI client and update ToolDiscovery
 * when the JWT token is refreshed. This avoids a full initializeSettings() call
 * which would re-read settings.json and recreate everything.
 */
function onTokenRefreshed(newToken: string): void {
  TRUEFOUNDRY_API_KEY = newToken;

  // Rebuild the OpenAI client with the fresh token
  openai = new OpenAI({
    apiKey: newToken,
    baseURL: TRUEFOUNDRY_GATEWAY,
    timeout: 5 * 60 * 1000,
    defaultHeaders: {
      'X-TFY-METADATA': '{}',
      'X-TFY-LOGGING-CONFIG': '{"enabled": true}',
    },
  });

  // Update the existing ToolDiscovery's API key (preserves MCP session)
  if (toolDiscovery) {
    toolDiscovery.updateApiKey(newToken);
  }

  console.log('[onTokenRefreshed] OpenAI client rebuilt, ToolDiscovery key updated');
}

// Initialization is deferred to app.whenReady() — app.getAppPath() is not available before that.

// Helper to get toolDiscovery safely — throws if not initialized
function getToolDiscovery(): ToolDiscoveryService {
  if (!toolDiscovery) throw new Error('AI Gateway not configured. Please complete setup first.');
  return toolDiscovery;
}

// Abort controllers per conversation — allows concurrent streams and per-conversation abort
const abortControllers = new Map<string, AbortController>();
// Fallback for streams without a conversationId
let currentAbortController: AbortController | null = null;

/**
 * Load user settings from ~/.az-avatar/settings.json
 * This file contains user preferences, identity, and configuration
 * that should be available to the AI at the start of every conversation.
 */
function loadSettings(): string {
  try {
    const settingsPath = path.join(AZ_AVATAR_DIR, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf-8').trim();
      if (raw.length > 0) {
        const settings = JSON.parse(raw);
        const formatted = JSON.stringify(settings, null, 2);
        console.log('Loaded settings from', settingsPath);
        return formatted;
      }
    }
  } catch (error) {
    console.warn('Could not load settings file:', error);
  }
  return '';
}

/**
 * Load system prompt from ~/.az-avatar/system-prompt.md
 * This file contains the base personality and instructions for the AI.
 */
function loadSystemPrompt(): string {
  try {
    const promptPath = path.join(AZ_AVATAR_DIR, 'system-prompt.md');
    if (fs.existsSync(promptPath)) {
      const content = fs.readFileSync(promptPath, 'utf-8').trim();
      if (content.length > 0) {
        console.log('Loaded system prompt from', promptPath);
        return content;
      }
    }
  } catch (error) {
    console.warn('Could not load system prompt file:', error);
  }
  return '';
}

/**
 * Load long-term memory index from ~/.az-avatar/long-term-memory/long-term-memory.md
 * Only the index is loaded into the system prompt — topic files are loaded on demand via read_file.
 */
function loadLongTermMemory(): string {
  try {
    const indexPath = path.join(AZ_AVATAR_DIR, 'long-term-memory', 'long-term-memory.md');
    if (fs.existsSync(indexPath)) {
      const content = fs.readFileSync(indexPath, 'utf-8').trim();
      if (content.length > 0) {
        console.log('Loaded long-term memory index from', indexPath);
        return content;
      }
    }
    // Fallback: try legacy long-term-memory.md for backwards compatibility
    const legacyPath = path.join(AZ_AVATAR_DIR, 'long-term-memory.md');
    if (fs.existsSync(legacyPath)) {
      const content = fs.readFileSync(legacyPath, 'utf-8').trim();
      if (content.length > 0) {
        console.log('Loaded legacy long-term memory from', legacyPath);
        return content;
      }
    }
  } catch (error) {
    console.warn('Could not load long-term memory:', error);
  }
  return '';
}

/**
 * Get the short-term memory file path for a specific conversation.
 * Per-conversation memory is stored as ~/.az-avatar/conversations/<id>-distilled.md
 */
function getConversationMemoryPath(conversationId: string): string {
  return path.join(AZ_AVATAR_DIR, 'conversations', `${conversationId}-distilled.md`);
}

/**
 * Load short-term memory for a conversation.
 * Per-conversation memory is stored at ~/.az-avatar/conversations/<id>-distilled.md.
 * No fallback — each conversation is independent.
 */
function loadShortTermMemory(conversationId?: string): string {
  try {
    if (conversationId) {
      const perConvPath = getConversationMemoryPath(conversationId);
      if (fs.existsSync(perConvPath)) {
        const content = fs.readFileSync(perConvPath, 'utf-8').trim();
        if (content.length > 0) {
          console.log('Loaded per-conversation memory from', perConvPath);
          return content;
        }
      }
    }
  } catch (error) {
    console.warn('Could not load short-term memory file:', error);
  }
  return '';
}

/**
 * Execute a tool - either locally or via MCP gateway
 * Local tools (filesystem, CLI) are executed via local MCP server in-process
 * Remote MCP tools are executed via the TrueFoundry gateway
 */
async function executeTool(toolName: string, toolArgs: Record<string, unknown>): Promise<any> {
  console.log(`Executing tool: ${toolName}`, toolArgs);

  try {
    // Get local MCP server from discovery service
    const localMcpServer = getToolDiscovery().getLocalMcpServer();
    const localTools = await localMcpServer.listTools();
    const isLocalTool = localTools.some(t => t.name === toolName);

    if (isLocalTool) {
      console.log(`→ Executing as local MCP tool`);
      const result = await localMcpServer.callTool(toolName, toolArgs);
      return result;
    }

    // Execute via remote MCP gateway
    console.log(`→ Executing via remote MCP gateway`);
    return await executeMcpTool(toolName, toolArgs);
  } catch (error) {
    console.error(`Tool execution error for ${toolName}:`, error);
    throw error;
  }
}

/**
 * Execute a tool via the TrueFoundry MCP gateway
 * Requires MCP session from the tool discovery service
 */
async function executeMcpTool(toolName: string, toolArgs: Record<string, unknown>): Promise<any> {
  const mcpEndpoint = `${TRUEFOUNDRY_GATEWAY}/mcp/fetch/server`;

  // Get the MCP session ID from the discovery service
  const sessionId = getToolDiscovery().getSessionId();
  if (!sessionId) {
    throw new Error('No MCP session ID available. Tool discovery may have failed.');
  }

  const requestBody = {
    jsonrpc: '2.0',
    id: Date.now(),
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: toolArgs,
    },
  };

  console.log('MCP request:', JSON.stringify(requestBody, null, 2));

  const response = await fetch(mcpEndpoint, {
    method: 'POST',
    headers: {
      'Authorization': `JWT ${TRUEFOUNDRY_API_KEY}`,
      'Content-Type': 'application/json',
      'X-TFY-METADATA': '{}',
      'Mcp-Session-Id': sessionId,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    // 401: attempt token refresh and retry the MCP call
    if (response.status === 401 && tokenManager) {
      console.log('[executeMcpTool] 401 — attempting token refresh...');
      const refreshed = await tokenManager.refreshAfterAuthError();
      if (refreshed) {
        const retryResponse = await fetch(mcpEndpoint, {
          method: 'POST',
          headers: {
            'Authorization': `JWT ${TRUEFOUNDRY_API_KEY}`,
            'Content-Type': 'application/json',
            'X-TFY-METADATA': '{}',
            'Mcp-Session-Id': sessionId,
          },
          body: JSON.stringify(requestBody),
        });
        if (retryResponse.ok) {
          console.log('[executeMcpTool] Retry after token refresh succeeded');
          // Continue processing with the retry response
          const retryContentType = retryResponse.headers.get('content-type');
          const retryText = await retryResponse.text();
          let retryData;
          if (retryContentType?.includes('text/event-stream')) {
            const dataMatch = retryText.match(/^data: (.+)$/m);
            if (dataMatch && dataMatch[1]) {
              retryData = JSON.parse(dataMatch[1]);
            } else {
              throw new Error('Could not parse SSE response');
            }
          } else {
            retryData = JSON.parse(retryText);
          }
          return retryData.result || retryData;
        }
        const retryErrorText = await retryResponse.text();
        console.error('[executeMcpTool] Retry after refresh failed:', retryResponse.status, retryErrorText);
      }
    }
    const errorText = await response.text();
    console.error('MCP tool execution failed:', response.status, errorText);
    throw new Error(`MCP tool execution failed: ${response.status} ${response.statusText} - ${errorText}`);
  }

  const contentType = response.headers.get('content-type');
  const text = await response.text();

  console.log('MCP response:', text.substring(0, 500));

  let data;
  if (contentType?.includes('text/event-stream')) {
    // Parse SSE format
    const dataMatch = text.match(/^data: (.+)$/m);
    if (dataMatch && dataMatch[1]) {
      data = JSON.parse(dataMatch[1]);
    } else {
      throw new Error('Could not parse SSE response');
    }
  } else {
    data = JSON.parse(text);
  }

  console.log('Parsed MCP result:', JSON.stringify(data, null, 2).substring(0, 500));

  // MCP protocol response format: { jsonrpc: "2.0", result: { content: [...] } }
  if (data.result) {
    return data.result;
  }

  return data;
}

// ---------------------------------------------------------------------------
// Worktree CWD Enforcement
// ---------------------------------------------------------------------------

/**
 * Tools whose `cwd` parameter should default to the task worktree path.
 * These tools operate on a git repo or execute commands in a working directory.
 */
const CWD_TOOLS = new Set([
  'execute_command', 'git_status', 'git_diff', 'git_add', 'git_commit',
  'git_log', 'git_branch', 'git_checkout', 'git_worktree',
]);

/**
 * Auto-inject worktree defaults into tool arguments.
 *
 * When a task has a worktree, this ensures:
 * 1. CWD_TOOLS get `cwd` defaulted to the worktree path (if not explicitly set)
 * 2. Prevents accidental operations on the primary repo checkout
 *
 * This is a safety net — the LLM should also be told via <task_context>,
 * but this catches cases where the agent forgets or the instruction falls
 * out of its context window.
 */
function applyWorktreeDefaults(
  toolName: string,
  toolArgs: Record<string, unknown>,
  worktreePath: string
): Record<string, unknown> {
  // Only inject cwd if the tool supports it and the agent didn't explicitly set it
  if (CWD_TOOLS.has(toolName) && !toolArgs.cwd) {
    console.log(`[worktree-enforce] Auto-injecting cwd="${worktreePath}" for ${toolName}`);
    return { ...toolArgs, cwd: worktreePath };
  }
  return toolArgs;
}


// Image attachment type
interface ImageAttachment {
  id: string;
  dataUrl: string;
  mimeType: string;
  name?: string;
}

// Message type for chat
interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  images?: ImageAttachment[];
}

/**
 * Convert a ChatMessage to OpenAI API format.
 * If the message has images, uses the multimodal content array format.
 */
function toOpenAIMessage(m: ChatMessage): any {
  if (m.images && m.images.length > 0 && m.role === 'user') {
    const contentParts: any[] = [];
    // Add images first
    for (const img of m.images) {
      contentParts.push({
        type: 'image_url',
        image_url: { url: img.dataUrl },
      });
    }
    // Add text
    if (m.content) {
      contentParts.push({ type: 'text', text: m.content });
    }
    return { role: m.role, content: contentParts };
  }
  return { role: m.role, content: m.content };
}

// === Conversation size management ===
// These constants control how much history we send to the LLM and keep on disk.
// Model constants are defined here so trimming functions can reference them.

/** Model context window size in tokens */
const MODEL_CONTEXT_WINDOW = 200000;

/** Average characters per token (calibrated at runtime via lastKnownCharsPerToken) */
const CHARS_PER_TOKEN = 3.5;

/** Number of recent messages to include in the LLM context window (sliding window) */
const CONTEXT_WINDOW_MESSAGES = 80;

/** Max character length for a single tool result before truncation */
const MAX_TOOL_RESULT_LENGTH = 30000;

/**
 * Estimate rough size of a message in characters (proxy for tokens).
 * Images are counted as a fixed size since they get processed differently.
 */
function estimateMessageSize(msg: any): number {
  if (typeof msg.content === 'string') {
    return msg.content.length;
  }
  if (Array.isArray(msg.content)) {
    let size = 0;
    for (const part of msg.content) {
      if (part.type === 'text') size += (part.text || '').length;
      else if (part.type === 'image_url') size += 300000; // ~85K tokens × 4 chars/token — images are huge context consumers
    }
    return size;
  }
  return JSON.stringify(msg).length;
}

/**
 * Select the most recent messages to send to the LLM (sliding window).
 * This does NOT include system messages — those are added separately.
 * - Takes the last `maxMessages` non-system messages
 * - Ensures we don't orphan tool results (skips leading 'tool' messages)
 * - Ensures every assistant tool_call has matching tool results
 * - Strips images from older messages to save tokens
 */
function selectRecentMessages(messages: any[], maxMessages: number): any[] {
  if (messages.length <= maxMessages) {
    return trimContextBloat(ensureToolCallIntegrity(messages));
  }

  let recent = messages.slice(-maxMessages);

  // Don't start with orphaned tool results
  while (recent.length > 0 && recent[0].role === 'tool') {
    recent = recent.slice(1);
  }

  // Ensure tool call/result pairs are complete
  recent = ensureToolCallIntegrity(recent);

  // Trim images and verbose tool/assistant results from older messages
  recent = trimContextBloat(recent);

  // Log context stats
  const totalChars = recent.reduce((sum: number, m: any) => sum + estimateMessageSize(m), 0);
  const roleCounts = recent.reduce((acc: Record<string, number>, m: any) => {
    acc[m.role] = (acc[m.role] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  console.log(`Context window: ${messages.length} → ${recent.length} messages (~${(totalChars / 1024).toFixed(0)}KB) [${Object.entries(roleCounts).map(([r, c]) => `${r}:${c}`).join(' ')}]`);

  return recent;
}

/**
 * Trim images and verbose tool/assistant content from older messages to save tokens.
 * 
 * Layer 2 design (derived from model constants):
 * - Budget is derived from MODEL_CONTEXT_WINDOW, not hardcoded
 * - Only the LAST message keeps images (images are ~85K tokens each!)
 * - Only the last 2 messages keep full tool results / assistant content
 * - Everything else is trimmed hard — old tool results to 200 chars, old assistant to 400
 * - Budget enforcement drops oldest messages if still over budget
 * 
 * Context budget hierarchy:
 *   Layer 2 (this): MESSAGE_BUDGET_FRACTION (75%) of total char budget → trim + drop old messages
 *   Layer 3 (distillation): DISTILLATION_THRESHOLD (90%) of total → summarize conversation
 *   Layer 2 must be lower than Layer 3 so aggressive trimming kicks in before distillation.
 */
function trimContextBloat(messages: any[]): any[] {
  const len = messages.length;
  // Derive message budget from model constants:
  // Total char budget = MODEL_CONTEXT_WINDOW * CHARS_PER_TOKEN = 200K * 3.5 = 700KB
  // Reserve ~25% for system prompt (~50KB), tool defs (~25KB), output (~100KB), overhead
  // Message budget = 75% of total = ~525KB
  const MESSAGE_BUDGET_FRACTION = 0.75;
  const totalCharBudget = MODEL_CONTEXT_WINDOW * CHARS_PER_TOKEN;
  const MAX_CONTEXT_BUDGET = Math.floor(totalCharBudget * MESSAGE_BUDGET_FRACTION);

  // Tier thresholds (measured from the END of the array)
  const IMAGE_KEEP_LAST = 1;        // ONLY last message keeps images
  const FULL_CONTENT_LAST = 2;      // keep full content in last 2 messages only
  const MODERATE_TRIM_LAST = 5;     // moderate trim for messages 3-5 from end

  const TOOL_LIMIT_AGGRESSIVE = 200;   // very short summaries for old tool results
  const TOOL_LIMIT_MODERATE = 800;
  const ASSISTANT_LIMIT_AGGRESSIVE = 400;
  const ASSISTANT_LIMIT_MODERATE = 1500;

  let trimmedCount = 0;
  let charsSaved = 0;

  let result = messages.map((msg, idx) => {
    const distFromEnd = len - 1 - idx;

    // --- Strip images from all but the very last message ---
    if (distFromEnd >= IMAGE_KEEP_LAST && Array.isArray(msg.content)) {
      const hasImages = msg.content.some((part: any) => part.type === 'image_url');
      if (hasImages) {
        const filtered = msg.content.filter((part: any) => part.type !== 'image_url');
        const imgCount = msg.content.length - filtered.length;
        charsSaved += imgCount * 300000; // each image ~300K chars
        if (filtered.length === 0) {
          msg = { ...msg, content: '[image removed to save context]' };
        } else {
          msg = { ...msg, content: filtered };
        }
        trimmedCount++;
      }
    }

    // Skip recent messages entirely — they need full content
    if (distFromEnd < FULL_CONTENT_LAST) return msg;

    const isModerate = distFromEnd < MODERATE_TRIM_LAST;

    // --- Trim tool result messages ---
    if (msg.role === 'tool') {
      const limit = isModerate ? TOOL_LIMIT_MODERATE : TOOL_LIMIT_AGGRESSIVE;
      const originalLen = typeof msg.content === 'string' ? msg.content.length : JSON.stringify(msg.content).length;
      if (originalLen > limit) {
        msg = truncateMessageContent(msg, limit);
        trimmedCount++;
        charsSaved += originalLen - limit;
      }
    }

    // --- Trim assistant messages ---
    if (msg.role === 'assistant' && typeof msg.content === 'string') {
      const limit = isModerate ? ASSISTANT_LIMIT_MODERATE : ASSISTANT_LIMIT_AGGRESSIVE;
      if (msg.content.length > limit) {
        const originalLen = msg.content.length;
        msg = { ...msg, content: msg.content.substring(0, limit) + `\n...[trimmed ${originalLen - limit} chars]` };
        trimmedCount++;
        charsSaved += originalLen - limit;
      }
    }

    return msg;
  });

  // --- Budget enforcement: drop oldest messages if still over budget ---
  let totalChars = result.reduce((sum, msg) => sum + estimateMessageSize(msg), 0);
  let droppedCount = 0;

  while (totalChars > MAX_CONTEXT_BUDGET && result.length > 4) {
    const dropped = result.shift();
    if (dropped) {
      const droppedSize = estimateMessageSize(dropped);
      totalChars -= droppedSize;
      charsSaved += droppedSize;
      droppedCount++;
    }
  }

  // After dropping, fix orphaned tool results at the start
  while (result.length > 0 && result[0].role === 'tool') {
    const dropped = result.shift();
    if (dropped) {
      totalChars -= estimateMessageSize(dropped);
      droppedCount++;
    }
  }

  if (trimmedCount > 0 || droppedCount > 0) {
    console.log(`Context trimming: trimmed ${trimmedCount} messages, dropped ${droppedCount} oldest, saved ~${(charsSaved / 1024).toFixed(1)}KB, final ~${(totalChars / 1024).toFixed(1)}KB`);
  }

  return result;
}

/**
 * Truncate a message's content (string or multimodal array) to a character limit.
 */
function truncateMessageContent(msg: any, limit: number): any {
  if (typeof msg.content === 'string') {
    if (msg.content.length > limit) {
      return { ...msg, content: msg.content.substring(0, limit) + `\n...[trimmed ${msg.content.length - limit} chars]` };
    }
    return msg;
  }
  if (Array.isArray(msg.content)) {
    // Strip images entirely, truncate text parts
    const trimmed = msg.content
      .filter((part: any) => part.type !== 'image_url')
      .map((part: any) => {
        if (part.type === 'text' && part.text && part.text.length > limit) {
          return { ...part, text: part.text.substring(0, limit) + `\n...[trimmed ${part.text.length - limit} chars]` };
        }
        return part;
      });
    if (trimmed.length === 0) {
      return { ...msg, content: '[content trimmed to save context]' };
    }
    return { ...msg, content: trimmed };
  }
  return msg;
}

/**
 * Ensure tool call/result integrity in a message array.
 * - Every assistant message with tool_calls must have ALL matching tool results
 * - Orphaned tool results (without preceding assistant tool_call) are removed
 * - If an assistant message has tool_calls but missing results, strip the tool_calls
 */
function ensureToolCallIntegrity(messages: any[]): any[] {
  // Collect all tool_call IDs from assistant messages and tool result IDs
  const toolCallIds = new Set<string>();
  const toolResultIds = new Set<string>();

  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        toolCallIds.add(tc.id);
      }
    }
    if (msg.role === 'tool' && msg.tool_call_id) {
      toolResultIds.add(msg.tool_call_id);
    }
  }

  // Find mismatches
  const callsWithoutResults = new Set([...toolCallIds].filter(id => !toolResultIds.has(id)));
  const resultsWithoutCalls = new Set([...toolResultIds].filter(id => !toolCallIds.has(id)));

  if (callsWithoutResults.size === 0 && resultsWithoutCalls.size === 0) {
    return messages; // All good
  }

  console.log(`Tool call integrity fix: ${callsWithoutResults.size} calls without results, ${resultsWithoutCalls.size} results without calls`);

  return messages.map(msg => {
    // Strip tool_calls from assistant messages if their results are missing
    if (msg.role === 'assistant' && msg.tool_calls) {
      const validCalls = msg.tool_calls.filter((tc: any) => !callsWithoutResults.has(tc.id));
      if (validCalls.length === 0) {
        // All tool calls are orphaned — return as text-only message
        const { tool_calls, ...rest } = msg;
        return { ...rest, content: rest.content || '' };
      }
      if (validCalls.length < msg.tool_calls.length) {
        return { ...msg, tool_calls: validCalls };
      }
    }
    // Remove orphaned tool results
    if (msg.role === 'tool' && msg.tool_call_id && resultsWithoutCalls.has(msg.tool_call_id)) {
      return null; // Mark for removal
    }
    return msg;
  }).filter(msg => msg !== null);
}

/**
 * Emergency trim: extract system messages and last N non-system messages,
 * fix tool call integrity, apply trimContextBloat to reduce content,
 * ensure first non-system message is 'user' role (required by Anthropic),
 * and sanitize all messages.
 */
function emergencyTrimMessages(allMessages: any[], keepLast: number = 10): any[] {
  const sysMsg = allMessages.filter((m: any) => m.role === 'system');
  let nonSys = allMessages.filter((m: any) => m.role !== 'system').slice(-keepLast);

  // Fix orphaned tool calls/results
  nonSys = ensureToolCallIntegrity(nonSys);

  // Apply aggressive trimming to the kept messages (don't just keep them full!)
  nonSys = trimContextBloat(nonSys);

  // Drop leading non-user messages (Anthropic requires user-first after system)
  while (nonSys.length > 0 && nonSys[0].role !== 'user') {
    nonSys = nonSys.slice(1);
  }

  // If no user message at all, add a placeholder
  if (nonSys.length === 0 || nonSys[0].role !== 'user') {
    nonSys.unshift({ role: 'user', content: 'Please continue.' });
  }

  return [...sysMsg, ...nonSys].map(sanitizeMessage);
}





/**
 * Truncate a tool result string if it exceeds the maximum length.
 */
/**
 * Strip parameter descriptions from a JSON Schema (input_schema) to reduce tool definition size.
 * Keeps param names, types, and required — removes verbose description strings.
 * The LLM can infer param purpose from good names (path, content, command, etc.).
 */
function stripParamDescriptions(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  const stripped: any = { type: schema.type };
  if (schema.required) stripped.required = schema.required;
  if (schema.properties) {
    stripped.properties = {};
    for (const [key, prop] of Object.entries(schema.properties as Record<string, any>)) {
      const cleanProp: any = { type: prop.type };
      // Keep enum values — they're essential for the LLM to know valid options
      if (prop.enum) cleanProp.enum = prop.enum;
      // Keep items for array types
      if (prop.items) cleanProp.items = prop.items?.type ? { type: prop.items.type } : prop.items;
      // Keep nested properties (for object params) but strip their descriptions too
      if (prop.properties) {
        cleanProp.properties = {};
        for (const [k, v] of Object.entries(prop.properties as Record<string, any>)) {
          cleanProp.properties[k] = { type: (v as any).type };
          if ((v as any).enum) cleanProp.properties[k].enum = (v as any).enum;
        }
        if (prop.required) cleanProp.required = prop.required;
      }
      if (prop.default !== undefined) cleanProp.default = prop.default;
      stripped.properties[key] = cleanProp;
    }
  }
  return stripped;
}


function truncateToolResult(result: string): string {
  if (result.length <= MAX_TOOL_RESULT_LENGTH) return result;
  const truncated = result.substring(0, MAX_TOOL_RESULT_LENGTH);
  return truncated + `\n\n... [truncated: ${result.length - MAX_TOOL_RESULT_LENGTH} characters omitted]`;
}

/**
 * Sanitize a string to ensure it's safe for JSON serialization.
 * Removes or replaces characters that can break JSON.
 * This is critical because tool results and LLM-generated arguments
 * can contain characters that break the API gateway's JSON parser.
 */
/**
 * Sanitize a tool name to match the API constraint: [a-zA-Z0-9_-]+
 * The LLM streaming can sometimes produce corrupted tool names
 * (e.g. 'git_diff" />' instead of 'git_diff') due to XML/streaming artifacts.
 * This strips any invalid characters and returns only the valid portion.
 */
function sanitizeToolName(name: string): string {
  if (typeof name !== 'string') return 'unknown';
  // Extract only valid characters matching the API pattern [a-zA-Z0-9_-]+
  const cleaned = name.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) return 'unknown';
  return cleaned;
}


function sanitizeString(str: string): string {
  if (typeof str !== 'string') return String(str);
  // Replace null bytes and other control characters that break JSON
  let cleaned = str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  // Remove BOM and other zero-width characters that can cause issues
  cleaned = cleaned.replace(/[\uFEFF\uFFFE\uFFFF]/g, '');
  // Remove lone surrogates (invalid Unicode that breaks JSON serialization)
  cleaned = cleaned.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '');
  cleaned = cleaned.replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  return cleaned;
}

/**
 * Deep sanitize a message object to ensure all strings are JSON-safe.
 */
function sanitizeMessage(msg: any): any {
  if (typeof msg === 'string') return sanitizeString(msg);
  if (Array.isArray(msg)) return msg.map(sanitizeMessage);
  if (msg && typeof msg === 'object') {
    const cleaned: any = {};
    for (const [key, value] of Object.entries(msg)) {
      cleaned[key] = sanitizeMessage(value);
    }
    return cleaned;
  }
  return msg;
}

/**
 * Estimate the total JSON payload size of conversation messages (in bytes).
 * Used for debugging request size issues.
 */
function estimatePayloadSize(messages: any[]): number {
  try {
    return JSON.stringify(messages).length;
  } catch {
    return -1; // JSON serialization itself failed
  }
}

/**
 * Validate that messages can be serialized to JSON.
 * Returns null if OK, or an error description if not.
 */
function validateMessagesJSON(messages: any[]): string | null {
  try {
    JSON.stringify(messages);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
// === Context distillation ===
// Instead of emergency trimming (which loses all context), we distill the conversation
// into a summary that gets saved to the conversation's short-term memory.
// NOTE: MODEL_CONTEXT_WINDOW and CHARS_PER_TOKEN are defined at the top of the
// conversation-management section (near CONTEXT_WINDOW_MESSAGES).

/** Last known real token count from the API — used to calibrate estimates */
let lastKnownInputTokens = 0;
let lastKnownCharsPerToken = CHARS_PER_TOKEN;

/** Cached context breakdowns — keyed by conversationId so each conversation has its own
 *  breakdown that matches its indicator circle. Populated at each context-usage emit and
 *  by computeContextUsage (conversation switch). */
const contextBreakdownCache = new Map<string, {
  breakdown: Record<string, { chars: number; tokens: number; label: string }>;
  total: { chars: number; tokens: number; maxTokens: number };
  messageCount: number;
}>();

/** Helper to get/set the cached breakdown for a conversation */
function getCachedBreakdown(convId?: string) {
  return convId ? contextBreakdownCache.get(convId) : undefined;
}
function setCachedBreakdown(convId: string | undefined, data: {
  breakdown: Record<string, { chars: number; tokens: number; label: string }>;
  total: { chars: number; tokens: number; maxTokens: number };
  messageCount: number;
}) {
  if (convId) {
    contextBreakdownCache.set(convId, data);
    // Limit cache size — keep last 20 conversations
    if (contextBreakdownCache.size > 20) {
      const oldest = contextBreakdownCache.keys().next().value;
      if (oldest) contextBreakdownCache.delete(oldest);
    }
  }
}

/** Hardcoded system prompt — shared between handleChat and computeContextUsage for accurate measurement */
const HARDCODED_SYSTEM_PROMPT = `You are AZ Avatar, an AI assistant running as a local Electron app.

At startup, you load context from files in ~/.az-avatar/ in this strict order:
1. settings.json — user identity and preferences (not editable by you)
2. This hardcoded system prompt — core operational rules (not editable by the user)
3. system-prompt.md — user-editable instructions and personality customisation
4. long-term-memory/long-term-memory.md — memory index loaded into context (topic files loaded on demand)
5. Per-conversation short-term memory — session context for this specific conversation
6. Dynamic context — discovered tools, skills catalog, voice mode
7. Last N messages from the conversation (recent window only — NOT the full history)

Context window architecture:
- Only the system prompt + memories + last few messages are sent to you on each turn.
- The full conversation history is stored locally for the UI but NOT sent to you.
- You MUST proactively save important context to short-term memory using write_file, because older messages will fall out of your window.
- Short-term memory path for this conversation: ~/.az-avatar/conversations/<conversationId>-distilled.md (the exact path is shown in the <short_term_memory> block below, or write to the path shown there).
- When you need to preserve context (key decisions, file paths, progress, plans), write it to the per-conversation memory file immediately.

Core rules:
- Always read and respect settings.json and system-prompt.md content.
- Use long-term memory (indexed at ~/.az-avatar/long-term-memory/long-term-memory.md) to store important facts, decisions, and knowledge that should persist across ALL sessions and conversations. The index is always loaded into context. Topic files in the same directory are loaded on demand with read_file. When saving new knowledge, either update an existing topic file or create a new one and update the index.
- Use per-conversation short-term memory to track current tasks, in-progress work, and session context for THIS conversation. Update it proactively — especially before complex multi-step tasks.
- Never fabricate tool results or parameter values.
- When multiple independent tool calls are needed, execute them in parallel.
- If a user provides a specific value for a parameter, use it exactly as given.`;

/** Compact tool usage instructions — shared across handleChat, computeContextUsage, and context breakdown */
const TOOL_USAGE_INSTRUCTIONS = `\nYou have access to tools (defined in the tools parameter). Use them proactively when they would help accomplish a task.\n\nWhen making function calls using tools that accept array or object parameters ensure those are structured using JSON. For example:\n{"parameter": [{"color": "orange", "options": {"option_key_1": true, "option_key_2": "value"}}, {"color": "purple", "options": {"option_key_1": true, "option_key_2": "value"}}]}\n\nAnswer the user's request using the relevant tool(s), if they are available. Check that all the required parameters for each tool call are provided or can reasonably be inferred from context. IF there are no relevant tools or there are missing values for required parameters, ask the user to supply these values; otherwise proceed with the tool calls. If the user provides a specific value for a parameter (for example provided in quotes), make sure to use that value EXACTLY. DO NOT make up values for or ask about optional parameters.\n\nIf you intend to call multiple tools and there are no dependencies between the calls, make all of the independent calls in the same response, otherwise you MUST wait for previous calls to finish first to determine the dependent values (do NOT use placeholders or guess missing parameters).`;



/** Trigger distillation when context reaches this percentage of the window (Layer 3 — rarely triggered) */
const DISTILLATION_THRESHOLD = 0.90;

/** Max chars before we trigger distillation (90% of 200K tokens × 3.5 chars/token = 630KB) */
const MAX_CONTEXT_CHARS = Math.floor(MODEL_CONTEXT_WINDOW * DISTILLATION_THRESHOLD * CHARS_PER_TOKEN);

/**
 * Estimate total character count for an array of messages (proxy for token count).
 */
function estimateTotalContextChars(messages: any[]): number {
  let total = 0;
  for (const msg of messages) {
    total += estimateMessageSize(msg);
  }
  return total;
}

/**
 * Estimate the baseline context size from system prompt, settings, memories, tool defs, etc.
 * This is the "floor" — even an empty conversation uses this much context.
 * Cached to avoid re-reading files on every switch.
 */
// Context baseline measurement — see measureContextBaseline()

/**
 * Measure the actual context components by building them the same way the LLM call does.
 * Returns a detailed breakdown of each component's char count.
 * Cached with a TTL to avoid re-reading files and re-discovering tools on every switch.
 */
interface ContextBreakdown {
  settings: number;
  hardcodedPrompt: number;
  userPrompt: number;
  longTermMemory: number;
  toolsInPrompt: number;     // Tool names+descriptions in system message
  toolDefinitions: number;   // Full JSON schemas sent as `tools` parameter
  skillsCatalog: number;
  overhead: number;          // XML tags, instructions, formatting
}

let cachedBreakdown: ContextBreakdown | null = null;
let breakdownCacheTime = 0;
const BREAKDOWN_CACHE_TTL = 60000; // Refresh every 60s

function measureContextBaseline(): ContextBreakdown {
  const now = Date.now();
  if (cachedBreakdown !== null && (now - breakdownCacheTime) < BREAKDOWN_CACHE_TTL) {
    return cachedBreakdown;
  }

  // 1. Settings
  const settings = loadSettings();
  const settingsChars = settings ? `\n<user_settings>\n${settings}\n</user_settings>`.length : 0;

  // 2. Hardcoded system prompt — measure the actual template
  // (This is an approximation of the hardcoded prompt in handleChat; we measure a representative version)
  const hardcodedPromptChars = 2200; // The actual hardcoded block is ~2.2KB of text

  // 3. User system prompt from file
  const userPrompt = loadSystemPrompt();
  const userPromptChars = userPrompt ? `\n<user_system_prompt>\n${userPrompt}\n</user_system_prompt>`.length : 0;

  // 4. Long-term memory
  const ltm = loadLongTermMemory();
  const ltmChars = ltm ? `\n<long_term_memory file="~/.az-avatar/long-term-memory/long-term-memory.md">\n${ltm}\n</long_term_memory>`.length : 0;

  // 5. Tool names+descriptions in system message + instruction wrapper
  let toolsInPromptChars = 0;
  let toolDefsChars = 0;
  try {
    const td = getToolDiscovery();
    const tools = td.getLastDiscoveredTools?.() || [];
    if (tools.length > 0) {
      // Uses shared constant — same as handleChat
      toolsInPromptChars = TOOL_USAGE_INSTRUCTIONS.length;


      // What goes as the separate `tools` parameter — full JSON schemas
      const toolDefinitions = tools.map((t: any) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: stripParamDescriptions(t.input_schema) },
      }));
      toolDefsChars = JSON.stringify(toolDefinitions).length;
    }
  } catch {
    // If tool discovery hasn't run yet, use a reasonable estimate
    toolsInPromptChars = 6000;
    toolDefsChars = 25000;
  }

  // 6. Skills catalog
  let skillsChars = 0;
  try {
    const localMcpServer = getToolDiscovery().getLocalMcpServer();
    const skillsManager = localMcpServer.getSkillsManager();
    const compactCatalog = skillsManager.getCompactCatalog();
    // Progressive disclosure: only skill names in system prompt (~200 bytes)
    skillsChars = compactCatalog ? compactCatalog.length + 100 : 100;
  } catch {
    skillsChars = 300;
  }

  // 7. Overhead (short-term memory wrapper, voice mode, misc XML)
  const overheadChars = 500;

  const breakdown: ContextBreakdown = {
    settings: settingsChars,
    hardcodedPrompt: hardcodedPromptChars,
    userPrompt: userPromptChars,
    longTermMemory: ltmChars,
    toolsInPrompt: toolsInPromptChars,
    toolDefinitions: toolDefsChars,
    skillsCatalog: skillsChars,
    overhead: overheadChars,
  };

  const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
  cachedBreakdown = breakdown;
  breakdownCacheTime = now;
  console.log(`Context baseline measured: ~${(total / 1024).toFixed(1)}KB (~${Math.floor(total / CHARS_PER_TOKEN / 1000)}K tokens) [settings:${(settingsChars/1024).toFixed(1)}K prompt:${(hardcodedPromptChars/1024).toFixed(1)}K user:${(userPromptChars/1024).toFixed(1)}K ltm:${(ltmChars/1024).toFixed(1)}K tools-prompt:${(toolsInPromptChars/1024).toFixed(1)}K tools-json:${(toolDefsChars/1024).toFixed(1)}K skills:${(skillsChars/1024).toFixed(1)}K]`);
  return breakdown;
}

/**
 * Compute context usage by building the actual payload (system message + messages + tool defs)
 * and measuring its real JSON size — no estimates or approximations.
 */
function computeContextUsage(messages: any[], conversationId?: string): { percent: number; tokens: number; maxTokens: number } {
  try {
    // 1. Build the real system message (same components as handleChat)
    const settings = loadSettings();
    const settingsBlock = settings ? `\n<user_settings>\n${settings}\n</user_settings>` : '';
    const systemPromptFromFile = loadSystemPrompt();
    const userPromptBlock = systemPromptFromFile ? `\n<user_system_prompt>\n${systemPromptFromFile}\n</user_system_prompt>` : '';
    const longTermMemory = loadLongTermMemory();
    const ltmBlock = longTermMemory ? `\n<long_term_memory file="~/.az-avatar/long-term-memory/long-term-memory.md">\n${longTermMemory}\n</long_term_memory>` : '';
    const shortTermMemory = conversationId ? loadShortTermMemory(conversationId) : null;
    const memoryFilePath = conversationId ? getConversationMemoryPath(conversationId) : '(no conversation ID)';
    const stmBlock = shortTermMemory
      ? `\n<short_term_memory file="${memoryFilePath}">\n${shortTermMemory}\n</short_term_memory>`
      : `\n<short_term_memory file="${memoryFilePath}">\n(empty)\n</short_term_memory>`;

    // Skills catalog
    let skillsBlock = '';
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const compactCatalog = localMcpServer.getSkillsManager().getCompactCatalog();
      if (compactCatalog) skillsBlock = `\n\n${compactCatalog}\n\n<skill_usage_instructions>\nTo use a skill when the user's request matches one, call skill_activate with the skill name to load full instructions.\nSkills have three sources: "personal" (user-created, editable), "built-in" (shipped with app, read-only), and "enterprise" (from org, read-only).\nEnterprise skills take precedence over built-in/personal skills with the same name.\n</skill_usage_instructions>`;
    } catch { /* tools not ready yet */ }

    // Tools: compact instruction in system message + full tool defs as API parameter
    // Match handleChat: NO tool list in system message (names+descriptions come from `tools` API param)
    let toolsInPromptBlock = '';
    let toolDefinitions: any[] = [];
    try {
      const tools = getToolDiscovery().getLastDiscoveredTools?.() || [];
      if (tools.length > 0) {
        toolsInPromptBlock = TOOL_USAGE_INSTRUCTIONS;

        toolDefinitions = tools.map((t: any) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: stripParamDescriptions(t.input_schema) },
        }));
      }
    } catch { /* tools not ready yet */ }

    const systemMessage = {
      role: 'system',
      content: [settingsBlock, HARDCODED_SYSTEM_PROMPT, userPromptBlock, ltmBlock, stmBlock, toolsInPromptBlock, skillsBlock].filter(Boolean).join('\n'),
    };

    // 2. Build the real message list (same sliding window as handleChat)
    const allUserMessages = messages.map(toOpenAIMessage);
    const recentMessages = selectRecentMessages(allUserMessages, CONTEXT_WINDOW_MESSAGES);
    const payload = [systemMessage, ...recentMessages];

    // 3. Measure the ACTUAL size — JSON.stringify, not estimates
    const messagesSize = JSON.stringify(payload).length;
    const toolDefsSize = toolDefinitions.length > 0 ? JSON.stringify(toolDefinitions).length : 0;
    const totalChars = messagesSize + toolDefsSize;

    // Use calibrated chars-per-token if we have real API data, otherwise default
    const cpt = lastKnownCharsPerToken > 0 ? lastKnownCharsPerToken : CHARS_PER_TOKEN;
    const tokens = Math.floor(totalChars / cpt);
    const percent = Math.min(100, Math.round((tokens / MODEL_CONTEXT_WINDOW) * 100));
    console.log(`computeContextUsage: ${recentMessages.length} msgs, payload=${(messagesSize/1024).toFixed(1)}KB, tools=${(toolDefsSize/1024).toFixed(1)}KB, total=${(totalChars/1024).toFixed(1)}KB, ${tokens} tokens (cpt=${cpt.toFixed(2)}), ${percent}%`);

    // Cache breakdown so get-context-breakdown matches the indicator exactly
    {
      const toTokens = (c: number) => Math.floor(c / cpt);
      const recentMsgsChars = recentMessages.length > 0 ? JSON.stringify(recentMessages).length : 0;
      const settingsChars = settingsBlock.length;
      const hardcodedChars = HARDCODED_SYSTEM_PROMPT.length;
      const userPromptChars = userPromptBlock.length;
      const ltmChars = ltmBlock.length;
      const stmChars = stmBlock.length;
      const toolsPromptChars = toolsInPromptBlock.length;
      const skillsCatChars = skillsBlock.length;
      const componentSum = settingsChars + hardcodedChars + userPromptChars + ltmChars + stmChars + toolsPromptChars + toolDefsSize + skillsCatChars + recentMsgsChars;
      const overheadChars = Math.max(0, totalChars - componentSum);

      setCachedBreakdown(conversationId, {
        messageCount: recentMessages.length,
        total: { chars: totalChars, tokens, maxTokens: MODEL_CONTEXT_WINDOW },
        breakdown: {
          settings: { chars: settingsChars, tokens: toTokens(settingsChars), label: 'Settings (settings.json)' },
          hardcodedPrompt: { chars: hardcodedChars, tokens: toTokens(hardcodedChars), label: 'Hardcoded System Prompt' },
          userPrompt: { chars: userPromptChars, tokens: toTokens(userPromptChars), label: 'User System Prompt (system-prompt.md)' },
          longTermMemory: { chars: ltmChars, tokens: toTokens(ltmChars), label: 'Long-term Memory' },
          shortTermMemory: { chars: stmChars, tokens: toTokens(stmChars), label: 'Short-term Memory (distilled)' },
          toolsInPrompt: { chars: toolsPromptChars, tokens: toTokens(toolsPromptChars), label: 'Tool Instructions (in system prompt)' },
          toolDefinitions: { chars: toolDefsSize, tokens: toTokens(toolDefsSize), label: 'Tool Schemas (JSON definitions)' },
          skillsCatalog: { chars: skillsCatChars, tokens: toTokens(skillsCatChars), label: 'Skills Catalog' },
          messages: { chars: recentMsgsChars, tokens: toTokens(recentMsgsChars), label: `Conversation Messages (${recentMessages.length} msgs)` },
          misc: { chars: overheadChars, tokens: toTokens(overheadChars), label: 'JSON/structural overhead' },
        },
      });
    }

    return { percent, tokens, maxTokens: MODEL_CONTEXT_WINDOW };
  } catch (err) {
    // Fallback to baseline estimate if something fails
    console.warn('computeContextUsage failed, using baseline estimate:', err);
    const baseline = measureContextBaseline();
    const baselineChars = Object.values(baseline).reduce((a, b) => a + b, 0);
    const cpt = lastKnownCharsPerToken > 0 ? lastKnownCharsPerToken : CHARS_PER_TOKEN;
    const tokens = Math.floor(baselineChars / cpt);
    const percent = Math.min(100, Math.round((tokens / MODEL_CONTEXT_WINDOW) * 100));
    return { percent, tokens, maxTokens: MODEL_CONTEXT_WINDOW };
  }
}



/**
 * Distill a conversation: ask the LLM to summarize the conversation so far,
 * then save the summary to the conversation's short-term memory file.
 * Returns the summary text, or null if distillation failed.
 */
async function distillConversation(
  conversationMessages: any[],
  conversationId: string
): Promise<string | null> {
  if (!openai) return null;

  try {
    // Build a compact version of the conversation for the distillation request
    const nonSystemMessages = conversationMessages.filter(m => m.role !== 'system');

    // Create a text summary of all messages
    const conversationText = nonSystemMessages.map(msg => {
      const role = msg.role === 'assistant' ? 'Assistant' : msg.role === 'user' ? 'User' : 'Tool';
      let content = '';
      if (typeof msg.content === 'string') {
        content = msg.content;
      } else if (Array.isArray(msg.content)) {
        content = msg.content
          .filter((p: any) => p.type === 'text')
          .map((p: any) => p.text)
          .join('\n');
      }
      // Include tool calls summary
      if (msg.tool_calls) {
        const toolSummary = msg.tool_calls
          .map((tc: any) => tc.function?.name || 'unknown')
          .join(', ');
        content += `\n[Called tools: ${toolSummary}]`;
      }
      // Truncate very long messages for the summary request
      if (content.length > 2000) {
        content = content.substring(0, 2000) + '... [truncated]';
      }
      return `${role}: ${content}`;
    }).join('\n\n');

    // Truncate the whole conversation text if it's too long for a summary request
    const maxSummaryInput = 100000; // 100K chars should be plenty for summarization
    const truncatedText = conversationText.length > maxSummaryInput
      ? conversationText.substring(conversationText.length - maxSummaryInput)
      : conversationText;

    console.log(`Distilling conversation (${nonSystemMessages.length} messages, ~${(conversationText.length / 1024).toFixed(0)}KB)...`);

    const response = await openai.chat.completions.create({
      model: AZ_AVATAR_AI_MODEL,
      messages: [
        {
          role: 'system',
          content: `You are a conversation summarizer. Given a conversation between a user and an AI assistant, produce a detailed summary that captures:
1. What the user asked for and the overall goal
2. Key decisions made and their rationale
3. Important facts, file paths, code changes, and technical details discussed
4. Current state of any in-progress work
5. Any problems encountered and how they were resolved
6. What still needs to be done (next steps)

Be thorough but concise. Use bullet points. Include specific values (paths, names, numbers) — these are critical for continuity. The summary will be used as context for the AI to continue the conversation seamlessly.

Format as Markdown with clear section headers.`
        },
        {
          role: 'user',
          content: `Please summarize this conversation:\n\n${truncatedText}`
        }
      ],
      ...getMaxTokensParam(16384),
    });

    const summary = response.choices[0]?.message?.content;
    if (!summary) {
      console.error('Distillation returned no content');
      return null;
    }

    // Save the summary to the conversation's short-term memory
    const memoryContent = `# Session Context (Auto-distilled)\n\n_This summary was auto-generated when the conversation context grew too large._\n_Distilled at: ${new Date().toISOString()}_\n\n${summary}`;

    const memoryPath = getConversationMemoryPath(conversationId);
    // Ensure conversations directory exists
    const convDir = path.join(AZ_AVATAR_DIR, 'conversations');
    if (!fs.existsSync(convDir)) {
      fs.mkdirSync(convDir, { recursive: true });
    }
    fs.writeFileSync(memoryPath, memoryContent, 'utf-8');

    console.log(`Distillation complete. Summary saved to ${memoryPath} (${summary.length} chars)`);
    return summary;
  } catch (error) {
    console.error('Distillation failed:', error);
    return null;
  }
}


// Chat function using TrueFoundry gateway
async function chat(messages: ChatMessage[]): Promise<{ success: boolean; content?: string; error?: string }> {
  if (!openai) return { success: false, error: 'AI Gateway not configured. Please complete setup first.' };
  try {
    const response = await openai.chat.completions.create({
      model: AZ_AVATAR_AI_MODEL,
      messages: messages,
      ...getMaxTokensParam(16384),
    });

    const content = response.choices[0]?.message?.content;
    if (content) {
      return { success: true, content };
    }
    return { success: false, error: 'No content in response' };
  } catch (error) {
    // 401 / JWT expired: refresh token and retry once
    if (tokenManager && tokenManager.isAuthError(error)) {
      console.log('[chat] Auth error — attempting token refresh...');
      const refreshed = await tokenManager.refreshAfterAuthError();
      if (refreshed && openai) {
        try {
          const retryResponse = await openai.chat.completions.create({
            model: AZ_AVATAR_AI_MODEL,
            messages: messages,
            ...getMaxTokensParam(16384),
          });
          const retryContent = retryResponse.choices[0]?.message?.content;
          if (retryContent) return { success: true, content: retryContent };
          return { success: false, error: 'No content in response (after token refresh)' };
        } catch (retryErr) {
          const retryMsg = retryErr instanceof Error ? retryErr.message : 'Unknown error';
          return { success: false, error: `Token refreshed but retry failed: ${retryMsg}` };
        }
      }
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { success: false, error: message };
  }
}

/**
 * Unified streaming chat function with tool support.
 *
 * Implements an agentic loop:
 * 1. Send messages to LLM with available tools
 * 2. If LLM calls tools, execute them via MCP gateway
 * 3. Send tool results back to LLM
 * 4. Continue until LLM returns a final response (stop reason)
 */
async function chatStreamWithTools(
  messages: ChatMessage[],
  onText: (text: string) => void,
  onToolUse: (tool: ToolUseBlock) => void,
  onToolResult: (result: ToolResultBlock) => void,
  onError: (error: string) => void,
  onDone: () => void,
  abortSignal?: AbortSignal,
  options?: { voiceMode?: boolean; conversationId?: string }
): Promise<void> {
  if (!openai || !toolDiscovery) {
    onError('AI Gateway not configured. Please complete setup first.');
    onDone();
    return;
  }
  try {
    // Set voice mode on local MCP server so it can show/hide the speak tool
    const voiceEnabled = options?.voiceMode ?? false;
    const conversationId = options?.conversationId;
    getToolDiscovery().getLocalMcpServer().setVoiceMode(voiceEnabled);

    // Wrap onDone to auto-release file locks when streaming ends
    const originalOnDone = onDone;
    onDone = () => {
      if (conversationId) {
        fileLockManager.releaseAllForConversation(conversationId);
      }
      originalOnDone();
    };

    // Discover available tools
    const tools = await getToolDiscovery().discoverTools();

    if (tools.length === 0) {
      console.log('WARNING: No tools discovered — proceeding without tools');
    }

    console.log(`\n=== Starting agentic chat with ${tools.length} MCP tools ===`);
    console.log('Tools:', tools.map(t => t.name).join(', '));

    // === Build system message in strict loading order ===
    // 1. Settings (who the user is) — ~/.az-avatar/settings.json
    // 2. Hardcoded system prompt (core rules, not user-editable)
    // 3. User system prompt (custom instructions) — ~/.az-avatar/system-prompt.md
    // 4. Long-term memory (persistent knowledge) — ~/.az-avatar/long-term-memory/long-term-memory.md
    // 5. Short-term memory (per-conversation distilled context)
    // 6. Dynamic context (tools, skills, voice mode)
    // 7. Conversation history — ~/.az-avatar/conversation-history.json (as message array)

    // 1. Load user settings
    const settings = loadSettings();
    const settingsBlock = settings
      ? `\n<user_settings>\n${settings}\n</user_settings>`
      : '';

    // 2. Load system prompt from file
    const systemPromptFromFile = loadSystemPrompt();

    // 3. Load long-term memory
    const longTermMemory = loadLongTermMemory();
    const longTermMemoryBlock = longTermMemory
      ? `\n<long_term_memory file="~/.az-avatar/long-term-memory/long-term-memory.md">\n${longTermMemory}\n</long_term_memory>`
      : '';

    // 4. Load short-term memory (per-conversation)
    const shortTermMemory = loadShortTermMemory(conversationId);
    const memoryFilePath = conversationId
      ? getConversationMemoryPath(conversationId)
      : '(no conversation ID — memory not available)';
    const shortTermMemoryBlock = shortTermMemory
      ? `\n<short_term_memory file="${memoryFilePath}">\n${shortTermMemory}\n</short_term_memory>`
      : `\n<short_term_memory file="${memoryFilePath}">\n(empty — write here to persist context across turns)\n</short_term_memory>`;


    // 4b. Task context — if this conversation is linked to a workspace task,
    // inject the task metadata + body so the LLM knows it's working on a task
    let taskContextBlock = '';
    let taskWorktreePath: string | undefined;
    if (conversationId) {
      try {
        const linkedTask = workspace.getTaskByConversationId(conversationId);
        if (linkedTask) {
          taskWorktreePath = linkedTask.worktreePath;
          const wtAttr = linkedTask.worktreePath ? ` workingDirectory="${linkedTask.worktreePath}"` : '';
          const wtBranch = linkedTask.worktreeBranch ? ` branch="${linkedTask.worktreeBranch}"` : '';
          taskContextBlock = `\n<task_context id="${linkedTask.id}" status="${linkedTask.status}"${linkedTask.projectId ? ` project="${linkedTask.projectId}"` : ''}${wtAttr}${wtBranch}>\n# ${repairMojibake(linkedTask.title)}\n${repairMojibake(linkedTask.body || '(empty task card)')}\n</task_context>\n`;
        }
      } catch { /* task lookup failed — proceed without context */ }
    }


    // 5. Build dynamic context (tools, skills, voice mode)
    // Tool list removed from system prompt — the `tools` API parameter already
    // provides tool names + descriptions to the LLM. No need to duplicate them here.

    // Inject skills catalog into the system prompt
    const localMcpServer = getToolDiscovery().getLocalMcpServer();
    const skillsManager = localMcpServer.getSkillsManager();
    // Progressive skill disclosure: only inject skill names into system prompt
    // Full descriptions are returned by skill_list, full body by skill_activate
    const compactSkillsCatalog = skillsManager.getCompactCatalog();
    const skillsBlock = compactSkillsCatalog
      ? `\n\n${compactSkillsCatalog}\n\n<skill_usage_instructions>\nTo use a skill when the user's request matches one, call skill_activate with the skill name to load full instructions.\nSkills have three sources: "personal" (user-created, editable), "built-in" (shipped with app, read-only), and "enterprise" (from org, read-only).\nEnterprise skills take precedence over built-in/personal skills with the same name.\n</skill_usage_instructions>`
      : '';


    const voiceBlock = voiceEnabled
      ? `\n<voice_mode>\nVoice mode is ON. Your response will be read aloud via text-to-speech.\nCRITICAL RULES FOR VOICE:\n- Your written response is ALSO spoken aloud. Do NOT write long responses — the user hears every word.\n- For simple questions: 1-2 sentences max.\n- After using tools or completing tasks: say a SHORT summary of what was done (e.g. "Done, I created the file and committed it"). Do NOT repeat details, code, or lists — the user can already see them on screen.\n- NEVER read out file contents, code blocks, long lists, or technical details. Just summarise the outcome.\n- Be conversational and natural, as if talking to a colleague.\n- If there are important details, say "you can see the details on screen".\n</voice_mode>\n`
      : '';


    // Hardcoded core system prompt (not user-editable)
    // Use the shared HARDCODED_SYSTEM_PROMPT constant (defined at module level)

    // Assemble system message in order
    const systemMessage = {
      role: 'system' as const,
      content: [
        // 1. User settings
        settingsBlock,
        // 2. Hardcoded system prompt (core rules)
        HARDCODED_SYSTEM_PROMPT,
        // 3. User system prompt (from file)
        systemPromptFromFile ? `\n<user_system_prompt>\n${systemPromptFromFile}\n</user_system_prompt>` : '',
        // 4. Long-term memory
        longTermMemoryBlock,
        // 5. Short-term memory
        shortTermMemoryBlock,
        // 5b. Task context (if conversation is linked to a task)
        taskContextBlock,
        // 6a. Tools — compact instruction only (tool names+descriptions come from `tools` API param)
        tools.length > 0 ? TOOL_USAGE_INSTRUCTIONS : '',



        // 6b. Voice mode
        voiceBlock,
        // 6c. Skills
        skillsBlock,
      ].filter(Boolean).join('\n'),
    };

    // 7. Initialize conversation with system message + recent message window
    // Only send the last MAX_MESSAGES_TO_LLM messages, not the entire history.
    // The full history is stored locally for the UI; this is the "sliding window" for the LLM.
    const allUserMessages = messages.map(toOpenAIMessage);
    const recentMessages = selectRecentMessages(allUserMessages, CONTEXT_WINDOW_MESSAGES);
    const conversationMessages: any[] = [
      systemMessage,
      ...recentMessages
    ];

    const toolDefinitions = tools.map(t => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: stripParamDescriptions(t.input_schema),
      },
    }));

    // Agentic loop: continue until we get a final response
    let maxIterations = 100; // Safety limit to prevent infinite loops
    let iteration = 0;
    let continuationCount = 0; // Track auto-continuations due to max_tokens
    const maxContinuations = 5; // Safety limit for auto-continue

    while (iteration < maxIterations) {
      iteration++;
      console.log(`\n--- Iteration ${iteration} ---`);

      // Check for abort before each iteration
      if (abortSignal?.aborted) {
        console.log('Agentic loop aborted by user before iteration');
        onDone();
        return;
      }

      // === Context distillation check (pre-trim estimate for distillation trigger only) ===
      const toolDefsChars = toolDefinitions.length > 0 ? JSON.stringify(toolDefinitions).length : 0;
      // Use JSON.stringify for accurate measurement (content-only estimate misses tool_calls, JSON overhead)
      const prePayloadChars = estimatePayloadSize(conversationMessages) + toolDefsChars;

      if (prePayloadChars > MAX_CONTEXT_CHARS && conversationId) {
        console.log(`Context size (~${(prePayloadChars / 1024).toFixed(0)}KB chars, ~${Math.floor(prePayloadChars / CHARS_PER_TOKEN / 1000)}K tokens) exceeds ${Math.floor(DISTILLATION_THRESHOLD * 100)}% of model window. Distilling...`);
        onText('\n\n*[Context distillation in progress — summarizing conversation to stay within limits...]*\n\n');

        const summary = await distillConversation(conversationMessages, conversationId);
        if (summary) {
          // Rebuild: keep system message + last few messages (not just 1)
          // This preserves recent continuity while the summary captures older context
          const nonSystemMessages = conversationMessages.filter(m => m.role !== 'system');
          let keepMessages = nonSystemMessages.slice(-5); // keep last 5 messages
          keepMessages = ensureToolCallIntegrity(keepMessages);
          keepMessages = trimContextBloat(keepMessages); // trim bloat from kept messages too
          // Ensure first non-system message is 'user' (required by Anthropic)
          while (keepMessages.length > 0 && keepMessages[0].role !== 'user') {
            keepMessages = keepMessages.slice(1);
          }
          if (keepMessages.length === 0) {
            const lastUserMsg = [...nonSystemMessages].reverse().find(m => m.role === 'user');
            if (lastUserMsg) keepMessages = [lastUserMsg];
          }

          // Reload system prompt with the fresh distilled memory
          const freshShortTermMemory = loadShortTermMemory(conversationId);
          const freshMemoryPath = getConversationMemoryPath(conversationId);
          const freshShortTermMemoryBlock = freshShortTermMemory
            ? `\n<short_term_memory file="${freshMemoryPath}">\n${freshShortTermMemory}\n</short_term_memory>`
            : `\n<short_term_memory file="${freshMemoryPath}">\n(empty — write here to persist context across turns)\n</short_term_memory>`;

          // Rebuild system message (replace the short-term memory section)
          const currentSystemContent = conversationMessages[0]?.content || '';
          const updatedSystemContent = currentSystemContent.replace(
            /<short_term_memory[^>]*>[\s\S]*?<\/short_term_memory>/,
            freshShortTermMemoryBlock.trim()
          ) || currentSystemContent + freshShortTermMemoryBlock;

          // Reset conversation messages: system + keepMessages (last 5)
          conversationMessages.length = 0;
          conversationMessages.push({ role: 'system', content: updatedSystemContent });
          for (const msg of keepMessages) {
            conversationMessages.push(msg);
          }

          console.log(`Distillation complete. Conversation reset to ${conversationMessages.length} messages (system + ${keepMessages.length} kept).`);
        } else {
          console.warn('Distillation failed, falling back to emergency trim');
        }
      }

      // No trimming needed — we already selected only recent messages in the sliding window
      let trimmedMessages = conversationMessages;

      // Ensure tool call/result integrity before sending to API
      trimmedMessages = ensureToolCallIntegrity(trimmedMessages);

      // Sanitize all messages to prevent broken JSON serialization
      trimmedMessages = trimmedMessages.map(sanitizeMessage);

      // CRITICAL: Ensure all tool_calls have valid names and valid JSON arguments.
      // The API gateway REQUIRES:
      //   - function.name matches [a-zA-Z0-9_-]+
      //   - function.arguments is valid JSON
      // LLM streaming can produce broken values (truncated, malformed, XML artifacts).
      trimmedMessages = trimmedMessages.map(msg => {
        if (msg.role === 'assistant' && msg.tool_calls) {
          let needsFix = false;
          const fixedToolCalls = msg.tool_calls.map((tc: any) => {
            if (tc.function) {
              let fixedTc = tc;

              // Sanitize tool name — must match [a-zA-Z0-9_-]+
              const name = tc.function.name || '';
              const safeName = sanitizeToolName(name);
              if (safeName !== name) {
                needsFix = true;
                console.warn(`Fixing invalid tool name: "${name}" → "${safeName}"`);
                fixedTc = {
                  ...fixedTc,
                  function: { ...fixedTc.function, name: safeName },
                };
              }

              // Fix arguments — must be valid JSON
              const args = fixedTc.function.arguments;
              if (!args || args.trim() === '') {
                needsFix = true;
                console.warn(`Fixing empty arguments for ${safeName}`);
                fixedTc = {
                  ...fixedTc,
                  function: { ...fixedTc.function, arguments: '{}' },
                };
              } else {
                try {
                  JSON.parse(args);
                } catch {
                  needsFix = true;
                  console.warn(`Fixing invalid JSON in tool_calls arguments for ${safeName} (${args.length} chars)`);
                  fixedTc = {
                    ...fixedTc,
                    function: { ...fixedTc.function, arguments: '{}' },
                  };
                }
              }
              return fixedTc;
            }
            return tc;
          });
          return needsFix ? { ...msg, tool_calls: fixedToolCalls } : msg;
        }
        return msg;
      });

      // Validate JSON before sending — catch serialization issues early
      const jsonError = validateMessagesJSON(trimmedMessages);
      if (jsonError) {
        console.error(`JSON validation failed before API call: ${jsonError}`);
        console.log('Attempting minimal context recovery...');
        trimmedMessages = emergencyTrimMessages(trimmedMessages, 10);
        const retryError = validateMessagesJSON(trimmedMessages);
        if (retryError) {
          console.error(`JSON validation still failing after recovery: ${retryError}`);
          onError(`Request could not be serialized to JSON. Try starting a new chat. (${retryError})`);
          onDone();
          return;
        }
      }

      // Log payload size and emit context usage (AFTER trimming — matches what the API actually receives)
      const payloadSize = estimatePayloadSize(trimmedMessages);
      const totalPayloadWithTools = payloadSize + toolDefsChars;
      const cpt = lastKnownCharsPerToken > 0 ? lastKnownCharsPerToken : CHARS_PER_TOKEN;
      const contextTokens = Math.floor(totalPayloadWithTools / cpt);
      const contextPercent = Math.min(100, Math.round((contextTokens / MODEL_CONTEXT_WINDOW) * 100));
      console.log(`API request payload: ~${(payloadSize / 1024).toFixed(0)}KB + tools ${(toolDefsChars / 1024).toFixed(0)}KB = ${(totalPayloadWithTools / 1024).toFixed(0)}KB, ${trimmedMessages.length} messages, ~${contextTokens} tokens (${contextPercent}%)`);
      mainWindow?.webContents.send('context-usage', { percent: contextPercent, tokens: contextTokens, maxTokens: MODEL_CONTEXT_WINDOW, conversationId });

      // Cache breakdown so get-context-breakdown returns the EXACT same data as the indicator
      {
        const toTokens = (chars: number) => Math.floor(chars / cpt);
        const nonSysMsgs = trimmedMessages.filter((m: any) => m.role !== 'system');
        const messagesChars = nonSysMsgs.length > 0 ? JSON.stringify(nonSysMsgs).length : 0;
        const settingsChars = settingsBlock.length;
        const hardcodedChars = HARDCODED_SYSTEM_PROMPT.length;
        const userPromptChars = systemPromptFromFile ? systemPromptFromFile.length + 40 : 0; // +40 for XML tags
        const ltmChars = longTermMemoryBlock.length;
        const stmChars = shortTermMemoryBlock.length;
        const taskChars = taskContextBlock.length;
        const toolsInPromptChars = (tools.length > 0 ? TOOL_USAGE_INSTRUCTIONS : '').length;
        const skillsCatalogChars = skillsBlock.length;
        const voiceChars = voiceBlock.length;
        const componentSum = settingsChars + hardcodedChars + userPromptChars + ltmChars + stmChars + taskChars + toolsInPromptChars + toolDefsChars + skillsCatalogChars + voiceChars + messagesChars;
        const overheadChars = Math.max(0, totalPayloadWithTools - componentSum);

        setCachedBreakdown(conversationId, {
          messageCount: nonSysMsgs.length,
          total: { chars: totalPayloadWithTools, tokens: contextTokens, maxTokens: MODEL_CONTEXT_WINDOW },
          breakdown: {
            settings: { chars: settingsChars, tokens: toTokens(settingsChars), label: 'Settings (settings.json)' },
            hardcodedPrompt: { chars: hardcodedChars, tokens: toTokens(hardcodedChars), label: 'Hardcoded System Prompt' },
            userPrompt: { chars: userPromptChars, tokens: toTokens(userPromptChars), label: 'User System Prompt (system-prompt.md)' },
            longTermMemory: { chars: ltmChars, tokens: toTokens(ltmChars), label: 'Long-term Memory' },
            shortTermMemory: { chars: stmChars, tokens: toTokens(stmChars), label: 'Short-term Memory (distilled)' },
            taskContext: { chars: taskChars, tokens: toTokens(taskChars), label: 'Task Context' },
            toolsInPrompt: { chars: toolsInPromptChars, tokens: toTokens(toolsInPromptChars), label: 'Tool Instructions (in system prompt)' },
            toolDefinitions: { chars: toolDefsChars, tokens: toTokens(toolDefsChars), label: 'Tool Schemas (JSON definitions)' },
            skillsCatalog: { chars: skillsCatalogChars, tokens: toTokens(skillsCatalogChars), label: 'Skills Catalog' },
            voiceMode: { chars: voiceChars, tokens: toTokens(voiceChars), label: 'Voice Mode' },
            messages: { chars: messagesChars, tokens: toTokens(messagesChars), label: `Conversation Messages (${nonSysMsgs.length} msgs)` },
            misc: { chars: overheadChars, tokens: toTokens(overheadChars), label: 'JSON/structural overhead' },
          },
        });
      }

      // Proactive size guard: if payload is still too large, reduce progressively
      // Instead of emergency-trimming to 10 messages (which loses almost everything),
      // progressively remove oldest messages and re-apply trimContextBloat.
      // Derived from model constants: 65% of total char budget (below Layer 2's 75%)
      // For 200K token model at 3.5 chars/token: 700KB * 0.65 = 455KB
      const MAX_PAYLOAD_SIZE = Math.floor(MODEL_CONTEXT_WINDOW * CHARS_PER_TOKEN * 0.65);
      if (payloadSize > MAX_PAYLOAD_SIZE) {
        const payloadTokens = Math.floor(payloadSize / cpt);
        const thresholdTokens = Math.floor(MAX_PAYLOAD_SIZE / cpt);
        console.warn(`Payload too large (${(payloadSize / 1024).toFixed(0)}KB / ~${payloadTokens} tokens > ${(MAX_PAYLOAD_SIZE / 1024).toFixed(0)}KB / ~${thresholdTokens} tokens = 65% of ${MODEL_CONTEXT_WINDOW} window) — progressive reduction`);
        
        // Step 1: Re-apply trimContextBloat (aggressive Layer 2)
        const sysMessages = trimmedMessages.filter((m: any) => m.role === 'system');
        let nonSysMessages = trimmedMessages.filter((m: any) => m.role !== 'system');
        nonSysMessages = trimContextBloat(nonSysMessages);
        trimmedMessages = [...sysMessages, ...nonSysMessages];
        let newSize = estimatePayloadSize(trimmedMessages);
        console.log(`After re-trim: ~${(newSize / 1024).toFixed(0)}KB, ${trimmedMessages.length} messages`);

        // Step 2: If still too large, progressively drop oldest non-system messages
        if (newSize > MAX_PAYLOAD_SIZE) {
          nonSysMessages = trimmedMessages.filter((m: any) => m.role !== 'system');
          while (newSize > MAX_PAYLOAD_SIZE && nonSysMessages.length > 4) {
            nonSysMessages.shift(); // drop oldest
            // Fix orphaned tool results at start
            while (nonSysMessages.length > 0 && nonSysMessages[0].role === 'tool') {
              nonSysMessages.shift();
            }
            nonSysMessages = ensureToolCallIntegrity(nonSysMessages);
            trimmedMessages = [...sysMessages, ...nonSysMessages];
            newSize = estimatePayloadSize(trimmedMessages);
          }
          // Ensure starts with user message (Anthropic requirement)
          while (nonSysMessages.length > 0 && nonSysMessages[0].role !== 'user') {
            nonSysMessages.shift();
          }
          if (nonSysMessages.length === 0) {
            nonSysMessages = [{ role: 'user', content: 'Please continue.' }];
          }
          trimmedMessages = [...sysMessages, ...nonSysMessages];
          newSize = estimatePayloadSize(trimmedMessages);
          console.log(`After progressive drop: ~${(newSize / 1024).toFixed(0)}KB, ${trimmedMessages.length} messages`);
        }
      }

      // CRITICAL: Sync conversationMessages with trimmedMessages after payload guard.
      // Without this, conversationMessages keeps growing across agentic loop iterations
      // even though trimmedMessages was reduced, because new tool calls/results are
      // pushed to conversationMessages (not trimmedMessages).
      if (trimmedMessages.length < conversationMessages.length) {
        conversationMessages.length = 0;
        conversationMessages.push(...trimmedMessages);
      }

      // Make the API call with retry on JSON/request errors
      let response;
      try {
        response = await openai.chat.completions.create({
          model: AZ_AVATAR_AI_MODEL,
          messages: trimmedMessages,
          ...(toolDefinitions.length > 0 ? { tools: toolDefinitions, tool_choice: 'auto' as const } : {}),
          ...getMaxTokensParam(16384),
          stream: true,
          ...getStreamOptions(),
        });
      } catch (apiError) {
        const apiErrMsg = apiError instanceof Error ? apiError.message : String(apiError);
        console.error(`API call failed (iteration ${iteration}): ${apiErrMsg}`);

        // --- 401 / JWT expired detection: refresh token and retry ---
        if (tokenManager && tokenManager.isAuthError(apiError)) {
          console.log('[chatStreamWithTools] Auth error detected — attempting token refresh...');
          const refreshed = await tokenManager.refreshAfterAuthError();
          if (refreshed) {
            console.log('[chatStreamWithTools] Token refreshed — retrying API call...');
            try {
              response = await openai!.chat.completions.create({
                model: AZ_AVATAR_AI_MODEL,
                messages: trimmedMessages,
                ...(toolDefinitions.length > 0 ? { tools: toolDefinitions, tool_choice: 'auto' as const } : {}),
                ...getMaxTokensParam(16384),
                stream: true,
                ...getStreamOptions(),
              });
              console.log('[chatStreamWithTools] Retry after token refresh succeeded');
            } catch (retryAfterRefreshErr) {
              const retryMsg = retryAfterRefreshErr instanceof Error ? retryAfterRefreshErr.message : String(retryAfterRefreshErr);
              console.error(`[chatStreamWithTools] Retry after token refresh also failed: ${retryMsg}`);
              onError(`API request failed (token was refreshed but retry failed): ${retryMsg}`);
              onDone();
              return;
            }
          } else {
            onError(`API request failed: ${apiErrMsg}. Token refresh was attempted but failed — you may need to restart the app to re-authenticate.`);
            onDone();
            return;
          }
        } else {

        console.log(`DEBUG: Inner catch reached. Will attempt payload dump...`);

        // Dump the payload to a file for debugging
        // Use multiple fallback strategies since JSON.stringify itself may fail
        const dumpPath = path.join(DEBUG_DIR, `debug-payload-${Date.now()}.json`);
        try {
          const fullPayload = {
            model: AZ_AVATAR_AI_MODEL,
            messages: trimmedMessages,
            tools: toolDefinitions,
          };
          fs.writeFileSync(dumpPath, JSON.stringify(fullPayload, null, 2));
          console.log(`DEBUG: Payload dumped to ${dumpPath}`);
        } catch (dumpErr) {
          console.error('Failed to dump full payload as JSON:', dumpErr);
          // Fallback: dump messages individually to find the problematic one
          try {
            const diagnostics: string[] = [];
            diagnostics.push(`=== DEBUG DUMP (JSON.stringify failed) ===`);
            diagnostics.push(`Error: ${dumpErr instanceof Error ? dumpErr.message : String(dumpErr)}`);
            diagnostics.push(`Total messages: ${trimmedMessages.length}`);
            diagnostics.push('');
            for (let i = 0; i < trimmedMessages.length; i++) {
              const msg = trimmedMessages[i];
              try {
                const msgJson = JSON.stringify(msg);
                diagnostics.push(`[${i}] role=${msg.role} OK (${msgJson.length} chars)`);
                // Check tool_calls arguments individually
                if (msg.tool_calls) {
                  for (let j = 0; j < msg.tool_calls.length; j++) {
                    const tc = msg.tool_calls[j];
                    const args = tc.function?.arguments || '';
                    try {
                      JSON.parse(args);
                      diagnostics.push(`  tool_call[${j}] ${tc.function?.name}: args valid JSON (${args.length} chars)`);
                    } catch (e) {
                      diagnostics.push(`  tool_call[${j}] ${tc.function?.name}: *** INVALID JSON *** (${args.length} chars)`);
                      diagnostics.push(`    First 500 chars: ${args.substring(0, 500)}`);
                      diagnostics.push(`    Last 200 chars: ${args.substring(args.length - 200)}`);
                    }
                  }
                }
              } catch (msgErr) {
                diagnostics.push(`[${i}] role=${msg.role} *** FAILS JSON.stringify *** : ${msgErr instanceof Error ? msgErr.message : String(msgErr)}`);
                // Try to identify the problematic field
                if (msg.content) {
                  try { JSON.stringify(msg.content); diagnostics.push(`  content: OK`); }
                  catch { diagnostics.push(`  content: *** FAILS ***`); }
                }
                if (msg.tool_calls) {
                  for (let j = 0; j < msg.tool_calls.length; j++) {
                    try { JSON.stringify(msg.tool_calls[j]); diagnostics.push(`  tool_calls[${j}]: OK`); }
                    catch { diagnostics.push(`  tool_calls[${j}]: *** FAILS ***`); }
                  }
                }
              }
            }
            fs.writeFileSync(dumpPath.replace('.json', '-diagnostics.txt'), diagnostics.join('\n'));
            console.log(`DEBUG: Diagnostics dumped to ${dumpPath.replace('.json', '-diagnostics.txt')}`);
          } catch (diagErr) {
            console.error('Failed to dump diagnostics too:', diagErr);
          }
        }

        // Check if it's a recoverable error (JSON/size issues OR network drops)
        const isRecoverable = /invalid.*json|json.*invalid|request.*too.*large|payload.*too.*large|bad.*request|400|terminated|ECONNRESET|EPIPE|socket hang up|ETIMEDOUT/i.test(apiErrMsg);
        if (isRecoverable) {
          console.log('Recoverable API error detected — reducing context and retrying...');
          trimmedMessages = emergencyTrimMessages(conversationMessages, 10);
          const retryPayloadSize = estimatePayloadSize(trimmedMessages);
          console.log(`Retry payload: ~${(retryPayloadSize / 1024).toFixed(0)}KB, ${trimmedMessages.length} messages`);
          try {
            response = await openai.chat.completions.create({
              model: AZ_AVATAR_AI_MODEL,
              messages: trimmedMessages,
              ...(toolDefinitions.length > 0 ? { tools: toolDefinitions, tool_choice: 'auto' as const } : {}),
              ...getMaxTokensParam(16384),
              stream: true,
            });
            console.log('Retry succeeded after emergency trim');
          } catch (retryError) {
            const retryErrMsg = retryError instanceof Error ? retryError.message : String(retryError);
            console.error(`Retry also failed: ${retryErrMsg}`);
            // Dump the retry payload for debugging
            const retryDumpPath = path.join(DEBUG_DIR, `debug-payload-retry-${Date.now()}.json`);
            try {
              fs.writeFileSync(retryDumpPath, JSON.stringify({ model: AZ_AVATAR_AI_MODEL, messages: trimmedMessages }, null, 2));
              console.log(`DEBUG: Retry payload dumped to ${retryDumpPath}`);
            } catch (dumpErr) {
              console.error('Failed to dump retry payload:', dumpErr);
              // Last resort: dump message roles and sizes
              try {
                const info = trimmedMessages.map((m: any, i: number) => {
                  const size = JSON.stringify(m).length;
                  const tcInfo = m.tool_calls ? m.tool_calls.map((tc: any) => `${tc.function?.name}(${tc.function?.arguments?.length || 0})`).join(',') : '';
                  return `[${i}] ${m.role} ${size}b ${tcInfo}`;
                }).join('\n');
                fs.writeFileSync(retryDumpPath.replace('.json', '-info.txt'), info);
                console.log(`DEBUG: Retry info dumped to ${retryDumpPath.replace('.json', '-info.txt')}`);
              } catch {}
            }
            onError(`API request failed after retry: ${retryErrMsg}`);
            onDone();
            return;
          }
        } else {
          onError(`API request failed: ${apiErrMsg}`);
          onDone();
          return;
        }
        } // end: else (not an auth error)
      }

      // === Stream with retry on network disconnection ===
      // The AI Gateway or corporate proxy can kill TLS connections mid-stream,
      // causing "TypeError: terminated". We retry the API call up to 3 times.
      // Each retry progressively reduces max_tokens to increase chance of completing
      // before the gateway timeout kills the connection.
      const MAX_STREAM_RETRIES = 3;
      const RETRY_MAX_TOKENS = [16384, 12288, 8192, 4096]; // Progressive reduction
      let streamRetry = 0;
      let streamSuccess = false;
      let assistantMessage = '';
      let toolCallsMap = new Map<string, { name: string; arguments: string; id: string }>();

      while (!streamSuccess && streamRetry <= MAX_STREAM_RETRIES) {
        if (streamRetry > 0) {
          const retryTokenLimit = RETRY_MAX_TOKENS[streamRetry] || 4096;
          console.log(`Stream retry ${streamRetry}/${MAX_STREAM_RETRIES} — token limit: ${retryTokenLimit} (progressive reduction)`);
          // Reset accumulators for the retry (LLM will regenerate from scratch)
          assistantMessage = '';
          toolCallsMap = new Map();
          try {
            // Small delay before retry to avoid hammering the gateway
            await new Promise(resolve => setTimeout(resolve, 1000 * streamRetry));
            response = await openai!.chat.completions.create({
              model: AZ_AVATAR_AI_MODEL,
              messages: trimmedMessages,
              ...(toolDefinitions.length > 0 ? { tools: toolDefinitions, tool_choice: 'auto' as const } : {}),
              ...getMaxTokensParam(retryTokenLimit),
              stream: true,
            });
          } catch (retryCreateErr) {
            const msg = retryCreateErr instanceof Error ? retryCreateErr.message : String(retryCreateErr);
            console.error(`Stream retry ${streamRetry} — API call failed: ${msg}`);

            // Check if it's an auth error — refresh and retry immediately
            if (tokenManager && tokenManager.isAuthError(retryCreateErr)) {
              console.log(`[Stream retry] Auth error — refreshing token...`);
              const refreshed = await tokenManager.refreshAfterAuthError();
              if (refreshed) {
                console.log(`[Stream retry] Token refreshed — will retry with fresh token`);
                continue; // Re-enter the while loop with the fresh client
              }
            }

            if (streamRetry >= MAX_STREAM_RETRIES) {
              onError(`API request failed after ${MAX_STREAM_RETRIES} retries: ${msg}`);
              onDone();
              return;
            }
            streamRetry++;
            continue;
          }
        }

        console.log('Streaming response...');

        try {
      // Process the streaming response
      for await (const chunk of response) {
        // Check for abort during streaming
        if (abortSignal?.aborted) {
          console.log('Stream aborted by user during iteration');
          response.controller.abort();
          onDone();
          return;
        }

        const choice = chunk.choices[0];
        const delta = choice?.delta;

        // Accumulate assistant text
        if (delta?.content) {
          assistantMessage += delta.content;
          onText(delta.content);
        }

        // Accumulate tool calls
        if (delta?.tool_calls) {
          for (const toolCall of delta.tool_calls) {
            // IMPORTANT: Use index as the key, not id
            // OpenAI streaming sends index consistently across chunks for the same tool call
            const index = toolCall.index !== undefined ? toolCall.index : 0;
            const key = index.toString();

            if (!toolCallsMap.has(key)) {
              toolCallsMap.set(key, { name: '', arguments: '', id: toolCall.id || 'unknown' });
              console.log(`  New tool call started: index=${index}, id=${toolCall.id}`);
            }

            const accumulated = toolCallsMap.get(key)!;

            // Store the id from the first chunk that has it
            if (toolCall.id && !accumulated.id) {
              accumulated.id = toolCall.id;
            }

            if (toolCall.function?.name) {
              accumulated.name = sanitizeToolName(toolCall.function.name);
              console.log(`  Tool name set: ${accumulated.name}${accumulated.name !== toolCall.function.name ? ` (sanitized from: ${toolCall.function.name})` : ''}`);
            }
            if (toolCall.function?.arguments) {
              accumulated.arguments += toolCall.function.arguments;
              console.log(`  Arguments chunk: ${toolCall.function.arguments.substring(0, 50)}...`);
            }
          }
        }

        // Capture real token usage from the API (last chunk when stream_options.include_usage is set — Claude and GPT only)
        if ((chunk as any).usage) {
          const usage = (chunk as any).usage;
          const inputTokens = usage.prompt_tokens || usage.input_tokens || 0;
          const outputTokens = usage.completion_tokens || usage.output_tokens || 0;
          const totalTokens = inputTokens + outputTokens;
          console.log(`API usage: input=${inputTokens}, output=${outputTokens}, total=${totalTokens}`);
          // Update context indicator with REAL token count from the API
          if (inputTokens > 0) {
            lastKnownInputTokens = inputTokens;
            // Calibrate chars-per-token using real API data
            // IMPORTANT: use trimmedMessages (what the API actually received), NOT conversationMessages (full untrimmed history)
            const estimatedChars = estimatePayloadSize(trimmedMessages) + (toolDefinitions.length > 0 ? JSON.stringify(toolDefinitions).length : 0);
            if (estimatedChars > 0 && inputTokens > 0) {
              lastKnownCharsPerToken = estimatedChars / inputTokens;
              console.log(`Calibrated chars/token: ${lastKnownCharsPerToken.toFixed(2)} (${(estimatedChars/1024).toFixed(1)}KB / ${inputTokens} tokens)`);
            }
            const realPercent = Math.min(100, Math.round((inputTokens / MODEL_CONTEXT_WINDOW) * 100));
            mainWindow?.webContents.send('context-usage', { percent: realPercent, tokens: inputTokens, maxTokens: MODEL_CONTEXT_WINDOW, conversationId });

            // Update cached breakdown with REAL token counts (recalculate component tokens with calibrated cpt)
            const cachedBd = getCachedBreakdown(conversationId);
            if (cachedBd) {
              const realCpt = lastKnownCharsPerToken;
              const toRealTokens = (chars: number) => Math.floor(chars / realCpt);
              for (const comp of Object.values(cachedBd.breakdown)) {
                comp.tokens = toRealTokens(comp.chars);
              }
              cachedBd.total.tokens = inputTokens;
            }
          }
        }

        // Check for completion
        const finishReason = choice?.finish_reason;
        if (finishReason) {
          console.log(`Finished with reason: ${finishReason}`);

          // If we got tool calls, execute them and continue.
          // Claude returns finish_reason='tool_calls', but GPT and Gemini return
          // 'stop' even when tool_calls are present — so we check toolCallsMap
          // regardless of the finish_reason value.
          if (toolCallsMap.size > 0) {
            console.log(`Executing ${toolCallsMap.size} tool(s)...`);

            // Add assistant message with tool calls to history
            const toolCalls: any[] = [];
            for (const [_, toolData] of toolCallsMap.entries()) {
              // Sanitize the arguments string — it comes raw from the LLM stream
              // and may contain characters that break the API gateway's JSON parser
              // when re-sent in subsequent iterations.
              let safeArgs = sanitizeString(toolData.arguments);
              // Ensure arguments is valid JSON — empty or whitespace-only becomes '{}'
              if (!safeArgs || safeArgs.trim() === '') {
                safeArgs = '{}';
              } else {
                try {
                  JSON.parse(safeArgs);
                } catch {
                  // Invalid JSON from the LLM stream — replace with placeholder
                  console.warn(`Invalid JSON in tool arguments for ${toolData.name}, replacing with {}`);
                  safeArgs = '{}';
                }
              }
              toolCalls.push({
                id: toolData.id,
                type: 'function',
                function: {
                  name: toolData.name,
                  arguments: safeArgs,
                },
              });
            }

            conversationMessages.push({
              role: 'assistant',
              content: assistantMessage || null,
              tool_calls: toolCalls,
            });

            // Execute each tool and collect results
            for (const [_, toolData] of toolCallsMap.entries()) {
              // Check for abort before each tool execution
              if (abortSignal?.aborted) {
                console.log('Agentic loop aborted by user before tool execution');
                onDone();
                return;
              }

              // Always notify UI of the tool call first (even before JSON parsing)
              // so the user can see which tool was called even if arguments are malformed
              const toolUse: ToolUseBlock = {
                type: 'tool_use',
                id: toolData.id,
                name: toolData.name,
                input: {}, // Will be updated if parsing succeeds
              };
              onToolUse(toolUse);

              try {
                console.log(`\n=== Executing tool ${toolData.id} ===`);
                console.log(`Tool name: "${toolData.name}"`);
                console.log(`Tool arguments string: ${toolData.arguments}`);

                // Parse JSON arguments — catch parse errors separately with clear context
                let toolArgs: Record<string, unknown> = {};
                if (toolData.arguments) {
                  try {
                    toolArgs = JSON.parse(toolData.arguments);
                  } catch (parseError) {
                    const parseErrMsg = parseError instanceof Error ? parseError.message : String(parseError);
                    // IMPORTANT: Do NOT include the raw broken JSON in the error message
                    // that gets fed back into the conversation. Including it causes the
                    // broken JSON to be re-sent on the next API call, which can trigger
                    // "400 Invalid JSON" errors from the API gateway.
                    const errorForLLM = `Invalid JSON in arguments for tool "${toolData.name}": ${parseErrMsg}. The arguments were ${toolData.arguments.length} characters long. Please simplify the tool call — use smaller payloads, avoid special characters in strings, and ensure proper JSON escaping. Common issues: unescaped quotes, trailing commas, missing closing braces.`;
                    const errorForUI = `Invalid JSON in arguments for tool "${toolData.name}": ${parseErrMsg}\n\nRaw arguments (first 500 chars):\n${toolData.arguments.substring(0, 500)}`;
                    console.error(`JSON parse error for tool ${toolData.name}:`, parseErrMsg);
                    console.error(`Raw arguments (first 1000 chars):`, toolData.arguments.substring(0, 1000));

                    // Notify UI of the JSON parse error (UI can show raw snippet safely)
                    const toolResultBlock: ToolResultBlock = {
                      type: 'tool_result',
                      tool_use_id: toolData.id,
                      content: errorForUI,
                      is_error: true,
                    };
                    onToolResult(toolResultBlock);

                    // Feed a CLEAN error back to the LLM (no raw broken JSON!)
                    conversationMessages.push({
                      role: 'tool',
                      tool_call_id: toolData.id,
                      content: sanitizeString(errorForLLM),
                    });

                    // Skip to next tool (don't execute with broken args)
                    continue;
                  }
                }
                console.log(`Parsed arguments:`, toolArgs);

                // --- File lock check for write operations ---
                if (conversationId && WRITE_TOOLS.has(toolData.name)) {
                  const targetPath = extractFilePath(toolData.name, toolArgs);
                  if (targetPath) {
                    const lockResult = fileLockManager.acquireLock(targetPath, conversationId);
                    if (!lockResult.ok) {
                      const lockMsg = `🔒 File is locked by another conversation${lockResult.title ? ` ("${lockResult.title}")` : ''}. That conversation is currently editing this file. Ask the user to finish or release it in the other conversation first.`;
                      const toolResultBlock: ToolResultBlock = {
                        type: 'tool_result',
                        tool_use_id: toolData.id,
                        content: lockMsg,
                        is_error: true,
                      };
                      onToolResult(toolResultBlock);
                      conversationMessages.push({
                        role: 'tool',
                        tool_call_id: toolData.id,
                        content: lockMsg,
                      });
                      continue; // Skip to next tool
                    }
                  }
                }

                // Auto-inject worktree cwd for task-linked conversations
                if (taskWorktreePath) {
                  toolArgs = applyWorktreeDefaults(toolData.name, toolArgs, taskWorktreePath);
                }

                // Execute the tool (local or MCP)
                const result = await executeTool(toolData.name, toolArgs);

                // Check if result contains image(s) (tools returning __image/__images)
                const hasSingleImage = result && typeof result === 'object' && result.__image && result.imageDataUrl;
                const hasMultipleImages = result && typeof result === 'object' && result.__images && result.imageDataUrls;
                const hasImage = hasSingleImage || hasMultipleImages;

                // Format result as string for UI display, truncate if too large
                const rawResultText = hasImage
                  ? result.text || 'Image captured.'
                  : (typeof result === 'string' ? result : JSON.stringify(result));
                const resultText = truncateToolResult(rawResultText);

                // Sanitize result text to prevent JSON serialization issues in future API calls
                const safeResultText = sanitizeString(resultText);

                console.log(`Result: ${safeResultText.substring(0, 200)}...`);

                // Notify UI
                const toolResultBlock: ToolResultBlock = {
                  type: 'tool_result',
                  tool_use_id: toolData.id,
                  content: safeResultText,
                  is_error: false,
                };
                onToolResult(toolResultBlock);

                // Add tool result to conversation
                // For image results, use multimodal content array so the LLM can "see" the image(s)
                if (hasMultipleImages) {
                  const contentParts: any[] = [];
                  for (const imageUrl of result.imageDataUrls) {
                    contentParts.push({ type: 'image_url', image_url: { url: imageUrl, detail: 'high' } });
                  }
                  contentParts.push({ type: 'text', text: safeResultText });
                  conversationMessages.push({
                    role: 'tool',
                    tool_call_id: toolData.id,
                    content: contentParts,
                  });
                } else if (hasSingleImage) {
                  conversationMessages.push({
                    role: 'tool',
                    tool_call_id: toolData.id,
                    content: [
                      { type: 'image_url', image_url: { url: result.imageDataUrl, detail: 'high' } },
                      { type: 'text', text: safeResultText },
                    ],
                  });
                } else {
                  conversationMessages.push({
                    role: 'tool',
                    tool_call_id: toolData.id,
                    content: safeResultText,
                  });
                }

              } catch (error) {
                console.error(`Tool "${toolData.name}" execution failed:`, error);
                const errorMsg = error instanceof Error ? error.message : String(error);

                // Notify UI of error (includes tool name for clarity)
                const toolResultBlock: ToolResultBlock = {
                  type: 'tool_result',
                  tool_use_id: toolData.id,
                  content: `Error executing tool "${toolData.name}": ${errorMsg}`,
                  is_error: true,
                };
                onToolResult(toolResultBlock);

                // Add error to conversation so LLM can react/retry
                conversationMessages.push({
                  role: 'tool',
                  tool_call_id: toolData.id,
                  content: `Error executing tool "${toolData.name}": ${errorMsg}`,
                });
              }
            }

            // Continue the loop to get the next response
            break;
          }

          // If response was cut off due to max_tokens, auto-continue
          if (finishReason === 'length') {
            continuationCount++;
            console.log(`=== Response truncated (max_tokens reached) — auto-continuing (${continuationCount}/${maxContinuations}) ===`);
            
            if (continuationCount > maxContinuations) {
              console.warn('Max auto-continuations reached, stopping.');
              onText('\n\n_[Response was truncated. Max auto-continuations reached.]_');
              onDone();
              return;
            }

            // If there were partial tool calls being accumulated, discard them
            // (they're incomplete and can't be executed)
            if (toolCallsMap.size > 0) {
              console.log(`Discarding ${toolCallsMap.size} incomplete tool call(s) from truncated response`);
              toolCallsMap.clear();
            }
            
            // Add the partial assistant message to conversation history (text only, no tool_calls)
            if (assistantMessage.trim()) {
              conversationMessages.push({
                role: 'assistant',
                content: assistantMessage,
              });
            }
            
            // Add a user message to prompt continuation
            conversationMessages.push({
              role: 'user',
              content: '[System: Your previous response was cut off because it exceeded the maximum token limit. Continue exactly from where you stopped. Do not repeat what you already said. Do not apologize or explain the interruption — just seamlessly continue your response.]',
            });

            // Ensure conversation integrity before continuing
            const cleaned = ensureToolCallIntegrity(conversationMessages);
            conversationMessages.length = 0;
            conversationMessages.push(...cleaned);
            
            // Notify UI that we're auto-continuing
            onText('\n\n> *[Auto-continuing...]*\n\n');
            
            // Reset for next iteration
            assistantMessage = '';
            toolCallsMap.clear();
            
            // Continue the agentic loop
            break;
          }

          // If we got a normal stop, we're done
          if (finishReason === 'stop') {
            console.log('=== Agentic chat completed ===\n');

            // Auto-TTS: if voice mode is on, speak the assistant's response
            if (options?.voiceMode && assistantMessage.trim()) {
              try {
                const localServer = getToolDiscovery().getLocalMcpServer();
                // Clean markdown for TTS: strip code blocks, links, images, bold/italic markers
                let ttsText = assistantMessage.trim();
                // Remove code blocks (```...```)
                ttsText = ttsText.replace(/```[\s\S]*?```/g, '');
                // Remove inline code (`...`)
                ttsText = ttsText.replace(/`[^`]+`/g, '');
                // Remove markdown images ![alt](url)
                ttsText = ttsText.replace(/!\[.*?\]\(.*?\)/g, '');
                // Remove markdown links but keep text [text](url) → text
                ttsText = ttsText.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
                // Remove bold/italic markers
                ttsText = ttsText.replace(/[*_]{1,3}/g, '');
                // Remove heading markers
                ttsText = ttsText.replace(/^#{1,6}\s+/gm, '');
                // Remove HTML tags
                ttsText = ttsText.replace(/<[^>]+>/g, '');
                // Collapse multiple newlines
                ttsText = ttsText.replace(/\n{3,}/g, '\n\n');
                ttsText = ttsText.trim();

                if (ttsText) {
                  // Notify renderer to mute mic during TTS (prevent feedback loop)
                  mainWindow?.webContents.send('tts-start');
                  // Fire-and-forget: don't block onDone on speech finishing
                  localServer.speak(ttsText).then(() => {
                    mainWindow?.webContents.send('tts-stop');
                  }).catch((err: Error) => {
                    mainWindow?.webContents.send('tts-stop');
                    console.warn('Auto-TTS failed:', err.message);
                  });
                }
              } catch (err) {
                console.warn('Auto-TTS error:', err);
              }
            }

            onDone();
            return;
          }

          break;
        }
      }
        // Stream completed successfully — exit the retry loop
        streamSuccess = true;
        } catch (streamError) {
          // Check if it's a network disconnection (TypeError: terminated)
          const streamErrMsg = streamError instanceof Error ? streamError.message : String(streamError);
          const isNetworkDrop = /terminated|ECONNRESET|EPIPE|socket hang up|network|aborted/i.test(streamErrMsg);

          if (abortSignal?.aborted) {
            // User-initiated abort — don't retry
            console.log('Stream aborted by user');
            onDone();
            return;
          }

          if (isNetworkDrop && streamRetry < MAX_STREAM_RETRIES) {
            streamRetry++;
            console.warn(`Stream disconnected (${streamErrMsg}) — will retry (${streamRetry}/${MAX_STREAM_RETRIES})`);
            // Notify the user that we're retrying
            const retryTokens = RETRY_MAX_TOKENS[streamRetry] || 4096;
            onText(`\n\n_⚡ Connection lost mid-stream — retrying (${streamRetry}/${MAX_STREAM_RETRIES}) with shorter response limit (${retryTokens} tokens)..._\n\n`);
            continue; // Retry the while (!streamSuccess) loop
          }

          // === FALLBACK STRATEGIES after retries exhausted ===
          // Instead of dying, try progressively more aggressive recovery.
          console.error(`Stream error (retries exhausted): ${streamErrMsg}`);

          // Strategy 1: If we captured partial content, preserve it and finish gracefully
          if (assistantMessage.trim().length > 0) {
            console.log(`Fallback: preserving ${assistantMessage.length} chars of partial response`);
            onText(`\n\n_⚠️ Connection lost after ${MAX_STREAM_RETRIES} retries. Partial response preserved above. Type "continue" or "retry" to resume._`);
            // Add the partial assistant message to the conversation so context is preserved
            conversationMessages.push({ role: 'assistant', content: assistantMessage });
            onDone();
            return;
          }

          // Strategy 2: Emergency reduce context and retry ONE more time
          // The gateway may be killing the connection because the response is too large
          // (caused by a huge context that leads to a huge response)
          console.log('Fallback: emergency context reduction + final retry attempt...');
          onText(`\n\n_⚡ Retries exhausted — reducing context for one final attempt..._\n\n`);
          try {
            const reducedMessages = emergencyTrimMessages(trimmedMessages, 6);
            const reducedSize = estimatePayloadSize(reducedMessages);
            console.log(`Emergency reduced payload: ~${(reducedSize / 1024).toFixed(0)}KB, ${reducedMessages.length} messages`);

            const emergencyResponse = await openai!.chat.completions.create({
              model: AZ_AVATAR_AI_MODEL,
              messages: reducedMessages,
              ...(toolDefinitions.length > 0 ? { tools: toolDefinitions, tool_choice: 'auto' as const } : {}),
              ...getMaxTokensParam(8192), // Shorter max to reduce response time and disconnection risk
              stream: true,
            });

            // Process emergency stream (simplified — just collect text, no tool calls)
            let emergencyText = '';
            for await (const chunk of emergencyResponse) {
              if (abortSignal?.aborted) { onDone(); return; }
              const delta = chunk.choices?.[0]?.delta;
              if (delta?.content) {
                emergencyText += delta.content;
                onText(delta.content);
              }
            }
            if (emergencyText) {
              conversationMessages.push({ role: 'assistant', content: emergencyText });
            }
            onDone();
            return;
          } catch (emergencyErr) {
            const emergencyMsg = emergencyErr instanceof Error ? emergencyErr.message : String(emergencyErr);
            console.error(`Emergency fallback also failed: ${emergencyMsg}`);
          }

          // Strategy 3: Everything failed — give user actionable guidance instead of a raw error
          onText(`\n\n_❌ Connection repeatedly lost (${MAX_STREAM_RETRIES}+ attempts). The AI Gateway may be overloaded or the response too large. Try:_\n_• Type your message again (context has been trimmed)_\n_• Start a new conversation if the problem persists_\n_• Check if the AI Gateway is accessible_`);
          onDone();
          return;
        }
      } // end while (!streamSuccess) retry loop
    }

    // If we hit max iterations, warn and complete
    console.warn(`Max iterations (${maxIterations}) reached`);
    onText('\n\n_[Max tool execution iterations reached]_');
    onDone();
  } catch (error) {
    // If aborted, just finish cleanly
    if (abortSignal?.aborted) {
      console.log('Chat stream with tools aborted (outer catch)');
      onDone();
      return;
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    const errorStr = error instanceof Error ? error.stack || error.message : String(error);
    console.error('Chat stream error (OUTER CATCH):', errorStr);

    // === OUTER CATCH RECOVERY ===
    // The "terminated" error from TLS socket closures can escape the inner retry loop
    // (e.g. when it occurs between create() returning and for-await starting).
    // Instead of dying, attempt an emergency recovery.
    const isNetworkError = /terminated|ECONNRESET|EPIPE|socket hang up|network|ETIMEDOUT/i.test(message);

    if (isNetworkError) {
      console.log('OUTER CATCH: Network error detected — attempting emergency recovery...');
      onText('\n\n_⚡ Connection lost — attempting emergency recovery..._\n\n');

      try {
        // Discover tools fresh (the previous discovery result is out of scope)
        const recoveryTools = await getToolDiscovery().discoverTools();
        const recoveryToolDefs = recoveryTools.map((t: any) => ({
          type: 'function' as const,
          function: {
            name: t.name,
            description: t.description || '',
            parameters: t.inputSchema || { type: 'object', properties: {} },
          },
        }));

        // Emergency trim: keep only system + last 4 messages
        const recoveryMessages = emergencyTrimMessages(messages, 4);
        const recoverySize = estimatePayloadSize(recoveryMessages);
        console.log(`OUTER CATCH recovery: ${recoveryMessages.length} messages, ~${(recoverySize / 1024).toFixed(0)}KB`);

        const recoveryResponse = await openai!.chat.completions.create({
          model: AZ_AVATAR_AI_MODEL,
          messages: recoveryMessages,
          ...(recoveryToolDefs.length > 0 ? { tools: recoveryToolDefs, tool_choice: 'auto' as const } : {}),
          ...getMaxTokensParam(4096), // Short to minimize disconnection risk
          stream: true,
        });

        // Process recovery stream (simplified — text only, no tool calls)
        let recoveryText = '';
        for await (const chunk of recoveryResponse) {
          if (abortSignal?.aborted) { onDone(); return; }
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content) {
            recoveryText += delta.content;
            onText(delta.content);
          }
        }
        if (recoveryText) {
          console.log(`OUTER CATCH recovery succeeded: ${recoveryText.length} chars`);
        }
        onDone();
        return;
      } catch (recoveryErr) {
        const recoveryMsg = recoveryErr instanceof Error ? recoveryErr.message : String(recoveryErr);
        console.error(`OUTER CATCH recovery also failed: ${recoveryMsg}`);
        // Fall through to error display below
      }
    }

    // Dump conversation state for debugging
    try {
      const outerDumpPath = path.join(DEBUG_DIR, `debug-outer-catch-${Date.now()}.json`);
      const dumpData = {
        error: message,
        stack: errorStr,
        recoveryAttempted: isNetworkError,
        note: 'Error escaped to outer catch — inner retry loop did not catch it.',
      };
      fs.writeFileSync(outerDumpPath, JSON.stringify(dumpData, null, 2));
      console.log(`DEBUG: Outer catch dump saved to ${outerDumpPath}`);
    } catch (dumpErr) {
      console.error('Failed to dump outer catch state:', dumpErr);
    }

    // Final error message to user
    if (isNetworkError) {
      onText('\n\n_❌ Connection repeatedly lost. The AI Gateway may be overloaded. Try:_\n_• Send your message again (context has been trimmed)_\n_• Start a new conversation if the problem persists_');
      onDone();
    } else if (/invalid.*json|json.*invalid/i.test(message)) {
      onError(`Invalid JSON in API request. The conversation may contain data that breaks serialization. Try starting a new chat. (${message})`);
    } else {
      onError(message);
    }
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#12111C',
    icon: path.join(__dirname, '../../assets/icon.png'),
  });

  // Load the app
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    // Uncomment to auto-open dev tools:
    // mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  // Strip X-Frame-Options and frame-ancestors from responses so external sites can be embedded in iframes
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };
    // Remove headers that prevent iframe embedding (case-insensitive key matching)
    for (const key of Object.keys(responseHeaders)) {
      const lower = key.toLowerCase();
      if (lower === 'x-frame-options') {
        delete responseHeaders[key];
      }
      // Remove frame-ancestors from CSP (but keep the rest of the CSP)
      if (lower === 'content-security-policy' || lower === 'content-security-policy-report-only') {
        const values = responseHeaders[key];
        if (values) {
          responseHeaders[key] = values.map((v: string) =>
            v.replace(/frame-ancestors\s+[^;]+;?/gi, '').trim()
          );
        }
      }
    }
    callback({ cancel: false, responseHeaders });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Prevent external/unknown links from opening new empty Electron windows
  // avatar:// links are handled in the renderer via CustomEvent dispatch
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    console.log('[setWindowOpenHandler] URL:', url);
    // Check for avatar:// URLs (may be wrapped by Vite in dev: http://localhost:5173/avatar://...)
    if (url.includes('avatar://')) {
      // Forward to renderer as internal navigation — don't open externally
      const avatarMatch = url.match(/avatar:\/\/.+/);
      if (avatarMatch) {
        mainWindow?.webContents.executeJavaScript(
          `window.dispatchEvent(new CustomEvent('avatar-navigate', { detail: { url: '${avatarMatch[0]}' } }))`
        );
      }
      return { action: 'deny' };
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    } else if (url.startsWith('file://')) {
      // Open local files with system default app (e.g. Word, Excel)
      const filePath = decodeURIComponent(new URL(url).pathname);
      shell.openPath(filePath);
    }
    return { action: 'deny' };
  });

  // Prevent the main window from navigating away from the app
  mainWindow.webContents.on('will-navigate', (event, url) => {
    console.log('[will-navigate] URL:', url);
    // file:// links clicked in app content — open with system default app, don't navigate
    if (url.startsWith('file://')) {
      event.preventDefault();
      const filePath = decodeURIComponent(new URL(url).pathname);
      shell.openPath(filePath);
      return;
    }
    // In dev mode, allow localhost navigations (HMR) UNLESS they contain avatar://
    if (url.startsWith('http://localhost') && !url.includes('avatar://')) return;
    // Block ALL other navigation
    event.preventDefault();
    console.log('[will-navigate] blocked:', url);
    // Extract avatar:// URL (may be embedded in dev URL)
    const avatarMatch = url.match(/avatar:\/\/.+/);
    if (avatarMatch) {
      mainWindow?.webContents.executeJavaScript(
        `window.dispatchEvent(new CustomEvent('avatar-navigate', { detail: { url: '${avatarMatch[0]}' } }))`
      );
      return;
    }
    // Open external http/https URLs in the default browser
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
  });


  // Notify renderer of fullscreen changes so it can adjust header padding
  // (macOS traffic lights disappear in fullscreen, so left padding should shrink)
  mainWindow.on('enter-full-screen', () => {
    mainWindow?.webContents.send('fullscreen-change', true);
  });
  mainWindow.on('leave-full-screen', () => {
    mainWindow?.webContents.send('fullscreen-change', false);
  });

  // Set main window reference for local MCP server (editor operations)
  if (toolDiscovery) {
    toolDiscovery.setMainWindow(mainWindow);
  }
  // Set main window on token manager (needed for interactive re-auth if refresh token expires)
  if (tokenManager) {
    tokenManager.setMainWindow(mainWindow!);
  }
}

function setupIpcHandlers() {
  // Handle chat messages from renderer (non-streaming)
  ipcMain.handle('chat', async (_event, messages: ChatMessage[]) => {
    return chat(messages);
  });

  // Handle streaming chat messages with tool support
  ipcMain.on('chat-stream', async (event, messages: ChatMessage[], options?: { voiceMode?: boolean; conversationId?: string }) => {
    const convId = options?.conversationId;
    // Create a new AbortController for this stream session
    const abortController = new AbortController();
    const { signal } = abortController;
    if (convId) {
      // Abort any existing stream for this conversation before starting a new one
      const existing = abortControllers.get(convId);
      if (existing) existing.abort();
      abortControllers.set(convId, abortController);
    }
    currentAbortController = abortController;

    await chatStreamWithTools(
      messages,
      (text) => event.sender.send('chat-stream-chunk', { type: 'text', content: text, conversationId: convId }),
      (tool) => event.sender.send('chat-stream-chunk', {
        type: 'tool_use',
        tool: { id: tool.id, name: tool.name, input: tool.input, status: 'executing' },
        conversationId: convId
      }),
      (result) => event.sender.send('chat-stream-chunk', { type: 'tool_result', tool_result: result, conversationId: convId }),
      (error) => event.sender.send('chat-stream-chunk', { type: 'error', error, conversationId: convId }),
      () => {
        if (convId) abortControllers.delete(convId);
        if (currentAbortController === abortController) currentAbortController = null;
        event.sender.send('chat-stream-chunk', { type: 'done', conversationId: convId });
      },
      signal,
      options
    );
  });

  // Abort streaming generation — supports per-conversation abort
  ipcMain.on('chat-stream-abort', (_event, conversationId?: string) => {
    if (conversationId && abortControllers.has(conversationId)) {
      console.log(`Aborting stream for conversation ${conversationId}...`);
      abortControllers.get(conversationId)!.abort();
      abortControllers.delete(conversationId);
    } else if (currentAbortController) {
      console.log('Aborting current stream (fallback)...');
      currentAbortController.abort();
      currentAbortController = null;
    }
  });

  // Generate a short title for a conversation based on its first messages
  ipcMain.handle('generate-conversation-title', async (_event, conversationId: string, userMessage: string, assistantMessage: string) => {
    try {
      if (!openai) return { success: false, error: 'AI Gateway not configured' };
      const response = await openai.chat.completions.create({
        model: AZ_AVATAR_AI_MODEL,
        ...getMaxTokensParam(30),
        messages: [
          {
            role: 'user',
            content: `Generate a very short title (max 6 words, no quotes) for this conversation:\n\nUser: ${userMessage.substring(0, 300)}\nAssistant: ${assistantMessage.substring(0, 300)}`
          }
        ],
      });
      const title = response.choices?.[0]?.message?.content?.trim();
      if (title && conversationId) {
        // Auto-save the title to the conversation index
        const index = loadConversationsIndex();
        const conv = index.conversations.find(c => c.id === conversationId);
        if (conv) {
          conv.title = title;
          conv.updatedAt = new Date().toISOString();
          saveConversationsIndex(index);
        }
        return { success: true, title };
      }
      return { success: false, error: 'No title generated' };
    } catch (error) {
      console.error('Failed to generate conversation title:', error);
      return { success: false, error: String(error) };
    }
  });



  // --- Setup / first-run IPC ---
  const DISCLAIMER_FLAG_PATH = path.join(AZ_AVATAR_DIR, '.disclaimer-accepted');
  const TUTORIAL_SHOWN_FLAG_PATH = path.join(AZ_AVATAR_DIR, '.tutorial-shown');

  ipcMain.handle('get-setup-status', () => {
    // Check flags live each time — they can change during the session
    const disclaimerAccepted = fs.existsSync(DISCLAIMER_FLAG_PATH);
    const tutorialShown = fs.existsSync(TUTORIAL_SHOWN_FLAG_PATH);
    return { needsSetup, settingsPath: SETTINGS_PATH, disclaimerAccepted, tutorialShown };
  });

  ipcMain.handle('accept-disclaimer', () => {
    try {
      fs.writeFileSync(DISCLAIMER_FLAG_PATH, new Date().toISOString(), 'utf-8');
      return { success: true };
    } catch (err) {
      console.error('Failed to save disclaimer acceptance:', err);
      return { success: false };
    }
  });

  ipcMain.handle('mark-tutorial-shown', () => {
    try {
      fs.writeFileSync(TUTORIAL_SHOWN_FLAG_PATH, new Date().toISOString(), 'utf-8');
      return { success: true };
    } catch (err) {
      console.error('Failed to save tutorial-shown flag:', err);
      return { success: false };
    }
  });

  // Get configuration info
  ipcMain.handle('get-config', () => {
    return {
      model: AZ_AVATAR_AI_MODEL,
      gatewayUrl: TRUEFOUNDRY_GATEWAY,
      gatewayType: 'truefoundry',
    };
  });

  // List available models from the AI Gateway
  ipcMain.handle('list-models', async () => {
    try {
      if (!TRUEFOUNDRY_GATEWAY || !TRUEFOUNDRY_API_KEY) {
        console.log('[list-models] Gateway not configured');
        return { success: false, error: 'AI Gateway not configured' };
      }
      console.log('[list-models] Fetching from:', `${TRUEFOUNDRY_GATEWAY}/models`);
      const response = await fetch(`${TRUEFOUNDRY_GATEWAY}/models`, {
        headers: {
          'Authorization': `JWT ${TRUEFOUNDRY_API_KEY}`,
          'Content-Type': 'application/json',
        },
      });
      if (!response.ok) {
        // 401: attempt token refresh and retry
        if (response.status === 401 && tokenManager) {
          console.log('[list-models] 401 — attempting token refresh...');
          const refreshed = await tokenManager.refreshAfterAuthError();
          if (refreshed) {
            const retryResponse = await fetch(`${TRUEFOUNDRY_GATEWAY}/models`, {
              headers: {
                'Authorization': `JWT ${TRUEFOUNDRY_API_KEY}`,
                'Content-Type': 'application/json',
              },
            });
            if (retryResponse.ok) {
              const data = await retryResponse.json() as any;
              const excludePatterns = /embed|rerank|image|imagen|transcribe|tts|whisper|sonic|audio|chirp/i;
              const models = (data.data || [])
                .filter((m: any) => !excludePatterns.test(m.id))
                .map((m: any) => ({ id: m.id, owned_by: m.owned_by }));
              return { success: true, models, currentModel: AZ_AVATAR_AI_MODEL };
            }
            console.log('[list-models] Retry after refresh also failed:', retryResponse.status);
          }
        }
        console.log('[list-models] Gateway error:', response.status);
        return { success: false, error: `Gateway returned ${response.status}` };
      }
      const data = await response.json() as any;
      console.log('[list-models] Raw model count:', (data.data || []).length);
      const excludePatterns = /embed|rerank|image|imagen|transcribe|tts|whisper|sonic|audio|chirp/i;
      const models = (data.data || [])
        .filter((m: any) => !excludePatterns.test(m.id))
        .map((m: any) => ({ id: m.id, owned_by: m.owned_by }));
      console.log('[list-models] Filtered model count:', models.length);
      return { success: true, models, currentModel: AZ_AVATAR_AI_MODEL };
    } catch (error) {
      console.error('[list-models] Failed:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Switch to a different AI model at runtime + persist to settings.json
  ipcMain.handle('switch-model', async (_event, modelId: string) => {
    try {
      if (!modelId || typeof modelId !== 'string') {
        return { success: false, error: 'Invalid model ID' };
      }
      AZ_AVATAR_AI_MODEL = modelId;
      if (fs.existsSync(SETTINGS_PATH)) {
        const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
        const settings = JSON.parse(raw);
        if (!settings['AI Gateway']) settings['AI Gateway'] = {};
        settings['AI Gateway']['AI Model'] = modelId;
        fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2), 'utf-8');
      }
      console.log('Switched AI model to:', modelId);
      return { success: true, model: modelId };
    } catch (error) {
      console.error('Failed to switch model:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });



  // Copy SVG to clipboard as PNG using offscreen rendering
  ipcMain.handle('copy-svg-to-clipboard', async (_event, svgString: string, _scale: number = 3) => {
    console.log('copy-svg-to-clipboard: handler called, svg length:', svgString?.length);
    try {
      const tmpDir = path.join(os.tmpdir(), 'az-avatar-clipboard');
      if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

      // Parse SVG dimensions
      const widthMatch = svgString.match(/\bwidth="([\d.]+)(?:px)?"/);
      const heightMatch = svgString.match(/\bheight="([\d.]+)(?:px)?"/);
      const vbMatch = svgString.match(/viewBox="[\d.]+\s+[\d.]+\s+([\d.]+)\s+([\d.]+)"/);
      
      let svgWidth = widthMatch ? parseFloat(widthMatch[1]) : (vbMatch ? parseFloat(vbMatch[1]) : 800);
      let svgHeight = heightMatch ? parseFloat(heightMatch[1]) : (vbMatch ? parseFloat(vbMatch[2]) : 600);
      if (svgWidth < 50) svgWidth = vbMatch ? parseFloat(vbMatch[1]) : 800;
      if (svgHeight < 50) svgHeight = vbMatch ? parseFloat(vbMatch[2]) : 600;

      const scale = 3;
      const padding = 40;
      const canvasWidth = Math.ceil((svgWidth + padding * 2) * scale);
      const canvasHeight = Math.ceil((svgHeight + padding * 2) * scale);

      console.log(`copy-svg-to-clipboard: svgSize=${svgWidth}x${svgHeight}, canvas=${canvasWidth}x${canvasHeight}`);

      // Re-theme SVG for export (light on white)
      const svgIdMatch = svgString.match(/id="([^"]+)"/);
      const svgId = svgIdMatch ? `#${svgIdMatch[1]}` : 'svg';

      const exportCss = `
        ${svgId} .node rect, ${svgId} .node circle, ${svgId} .node ellipse,
        ${svgId} .node polygon, ${svgId} .node path {
          fill: #f0f4ff !important;
          stroke: #4361ee !important;
          stroke-width: 1.5px !important;
        }
        ${svgId} .label, ${svgId} .nodeLabel, ${svgId} .nodeLabel p,
        ${svgId} .edgeLabel, ${svgId} .label text, ${svgId} span,
        ${svgId} .cluster-label text, ${svgId} .label foreignObject div,
        ${svgId} .label foreignObject div span,
        ${svgId} .label foreignObject div span p {
          color: #1a1a2e !important;
          fill: #1a1a2e !important;
        }
        ${svgId} .edgePath .path, ${svgId} .flowchart-link {
          stroke: #4361ee !important;
          stroke-width: 1.5px !important;
        }
        ${svgId} .marker, ${svgId} .marker path, ${svgId} .arrowMarkerPath {
          fill: #4361ee !important;
          stroke: #4361ee !important;
        }
        ${svgId} .edgeLabel rect {
          fill: white !important;
          opacity: 1 !important;
        }
        ${svgId} .cluster rect {
          fill: #f5f7ff !important;
          stroke: #4361ee !important;
          stroke-width: 1px !important;
        }
        ${svgId} {
          fill: #1a1a2e !important;
        }
      `;

      // Build an HTML page that:
      // 1. Renders the SVG in the DOM (so foreignObject labels render correctly)
      // 2. Uses html2canvas-style approach: captures the rendered SVG via a canvas
      // 3. Returns the PNG data URL via a script that runs after rendering
      //
      // KEY INSIGHT: We can't use canvas drawImage(svgBlob) because foreignObject
      // taints the canvas. Instead we use capturePage() BUT we need to handle
      // the Retina scaling correctly.
      //
      // APPROACH: Use webContents.printToPDF() — it doesn't have Retina issues.
      // Actually no — let's try capturePage without a rect, which should capture
      // the full visible area at device pixel ratio.
      
      const windowWidth = Math.ceil(svgWidth + padding * 2);
      const windowHeight = Math.ceil(svgHeight + padding * 2);

      const html = `<!DOCTYPE html>
<html><head><style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${windowWidth}px; height: ${windowHeight}px; overflow: hidden; background: white; }
  body { display: flex; align-items: center; justify-content: center; }
  svg { display: block; }
</style></head><body>${svgString}<style>${exportCss}</style></body></html>`;

      const tmpFile = path.join(tmpDir, 'svg-capture.html');
      fs.writeFileSync(tmpFile, html, 'utf-8');

      // Use a visible off-screen window with deviceScaleFactor: 1 to avoid Retina issues
      const captureWin = new BrowserWindow({
        width: windowWidth,
        height: windowHeight,
        x: -10000,
        y: -10000,
        show: true,
        frame: false,
        transparent: false,
        backgroundColor: '#ffffff',
        enableLargerThanScreen: true,
        webPreferences: {
          offscreen: false,
          zoomFactor: 1,
        },
      });

      try {
        await captureWin.loadFile(tmpFile);

        // Wait for full render (foreignObject labels need this)
        await new Promise(resolve => setTimeout(resolve, 800));

        // Force the content size and capture WITHOUT a rect.
        // capturePage() without rect captures the full visible area.
        // On Retina it returns a 2x image, which is fine — more resolution.
        const image = await captureWin.webContents.capturePage();

        if (image.isEmpty()) {
          console.error('copy-svg-to-clipboard: captured image is empty');
          throw new Error('Captured image is empty');
        }

        const size = image.getSize();
        console.log(`copy-svg-to-clipboard: captured ${size.width}x${size.height}`);

        // Save debug copy
        const debugPath = path.join(tmpDir, 'debug-capture.png');
        fs.writeFileSync(debugPath, image.toPNG());

        clipboard.writeImage(image);
        console.log(`copy-svg-to-clipboard: SUCCESS — copied ${size.width}x${size.height} image`);
        return { success: true, width: size.width, height: size.height };
      } finally {
        captureWin.destroy();
      }
    } catch (err) {
      console.error('copy-svg-to-clipboard: ERROR —', err);
      throw err;
    }
  });


  ipcMain.handle('open-settings-file', async () => {
    const { shell } = require('electron');
    await shell.openPath(SETTINGS_PATH);
    return true;
  });


  // Open a local file with the system default application
  ipcMain.handle('open-file-path', async (_event, filePath: string) => {
    try {
      const result = await shell.openPath(filePath);
      // shell.openPath returns empty string on success, error message on failure
      return { success: !result, error: result || undefined };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });


  ipcMain.handle('reload-settings', () => {
    const ok = initializeSettings();
    if (ok && toolDiscovery && mainWindow) {
      toolDiscovery.setMainWindow(mainWindow);
    }
    return { success: ok, needsSetup };
  });

  // --- Automated setup: single sign-in for profile + gateway token ---
  ipcMain.handle('setup-azure-profile', async () => {
    try {
      const tfAuth = new TrueFoundryAuth();
      if (mainWindow) tfAuth.setMainWindow(mainWindow);

      const { idToken, profile } = await tfAuth.authenticate();
      console.log('[Setup] Authenticated:', profile.name);

      // Read current settings (or start from template)
      let settings: Record<string, any> = {};
      try {
        if (fs.existsSync(SETTINGS_PATH)) {
          settings = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8'));
        }
      } catch { /* start fresh */ }

      // Populate user fields from ID token claims
      settings.user = { name: profile.name, id: profile.id };
      settings.role = 'Your Role';
      settings.organisation = 'AstraZeneca';
      if (!settings.avatar) settings.avatar = { name: 'George' };

      // Populate AI Gateway fields with the ID token
      settings['AI Gateway'] = {
        'AI Gateway URL': 'https://v1.ai-gw.astrazeneca.net/api/llm',
        'AI Gateway Key': idToken,
        'AI Model': settings['AI Gateway']?.['AI Model'] || 'anthropic/claude-sonnet-4-20250514',
      };

      fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2), 'utf-8');
      console.log('[Setup] Settings updated with profile and gateway token');

      // Re-initialize to validate and set up the OpenAI client
      const ok = initializeSettings();
      if (ok && toolDiscovery && mainWindow) {
        toolDiscovery.setMainWindow(mainWindow);
      }

      // Start token manager after successful setup
      if (ok && !tokenManager) {
        tokenManager = new TokenManager(onTokenRefreshed);
        if (mainWindow) tokenManager.setMainWindow(mainWindow);
        tokenManager.start();
      }

      return {
        success: ok,
        needsSetup,
        profile: { name: profile.name, id: profile.id, role: 'Your Role', organisation: 'AstraZeneca' },
      };
    } catch (error) {
      console.error('[Setup] Authentication error:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Return avatar/user info from settings.json for UI display
  ipcMain.handle('get-settings-info', () => {
    try {
      if (fs.existsSync(SETTINGS_PATH)) {
        const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
        const settings = JSON.parse(raw);
        return {
          avatarName: settings?.avatar?.name || 'AZ-Avatar',
          userName: settings?.user?.name || 'You',
          aiModel: settings?.['AI Gateway']?.['AI Model'] || '',
        };
      }
    } catch (err) {
      console.warn('Failed to read settings info:', err);
    }
    return { avatarName: 'AZ-Avatar', userName: 'You', aiModel: '' };
  });

  // Discover available tools
  ipcMain.handle('discover-tools', async () => {
    return getToolDiscovery().discoverTools();
  });

  // Refresh tool cache
  ipcMain.handle('refresh-tools', async () => {
    getToolDiscovery().clearCache();
    return getToolDiscovery().discoverTools();
  });

  // === Multi-conversation persistence ===
  // Each conversation is stored as ~/.az-avatar/conversations/<id>.json
  // A metadata file ~/.az-avatar/conversations/_index.json tracks the list and active conversation.
  const conversationsDir = path.join(AZ_AVATAR_DIR, 'conversations');
  const conversationsIndexPath = path.join(conversationsDir, '_index.json');

  interface ConversationMeta {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
  }

  interface ConversationsIndex {
    activeId: string;
    conversations: ConversationMeta[];
  }

  function ensureConversationsDir(): void {
    if (!fs.existsSync(conversationsDir)) {
      fs.mkdirSync(conversationsDir, { recursive: true });
    }
  }

  function loadConversationsIndex(): ConversationsIndex {
    ensureConversationsDir();
    if (fs.existsSync(conversationsIndexPath)) {
      try {
        return JSON.parse(fs.readFileSync(conversationsIndexPath, 'utf-8'));
      } catch {
        // Corrupted index — reset
      }
    }
    // Default: no conversations yet
    return { activeId: '', conversations: [] };
  }

  function saveConversationsIndex(index: ConversationsIndex): void {
    ensureConversationsDir();
    fs.writeFileSync(conversationsIndexPath, JSON.stringify(index, null, 2), 'utf-8');
  }

  function getConversationPath(id: string): string {
    return path.join(conversationsDir, `${id}.json`);
  }

  function generateConversationId(): string {
    return `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Migrate from old single-file conversation-history.json to multi-conversation format.
   */
  function migrateOldConversation(): void {
    const oldPath = path.join(AZ_AVATAR_DIR, 'conversation-history.json');
    if (fs.existsSync(oldPath)) {
      try {
        const raw = fs.readFileSync(oldPath, 'utf-8');
        const data = JSON.parse(raw);
        if (data.messages && data.messages.length > 0) {
          const id = generateConversationId();
          ensureConversationsDir();
          // Derive a title from the first user message
          const firstUserMsg = data.messages.find((m: any) => m.role === 'user');
          const title = firstUserMsg
            ? String(firstUserMsg.content).substring(0, 60).replace(/\n/g, ' ').trim() || 'Migrated Chat'
            : 'Migrated Chat';
          const now = data.timestamp || new Date().toISOString();
          fs.writeFileSync(getConversationPath(id), JSON.stringify(data, null, 2), 'utf-8');
          const index: ConversationsIndex = {
            activeId: id,
            conversations: [{ id, title, createdAt: now, updatedAt: now }],
          };
          saveConversationsIndex(index);
          console.log(`Migrated old conversation to multi-conversation format (id: ${id})`);
        }
        // Remove old file after successful migration
        fs.unlinkSync(oldPath);
      } catch (err) {
        console.warn('Failed to migrate old conversation:', err);
      }
    }
  }

  // Run migration on startup
  migrateOldConversation();

  // List all conversations
  ipcMain.handle('list-conversations', async () => {
    try {
      const index = loadConversationsIndex();
      return { success: true, data: index };
    } catch (error) {
      console.error('Failed to list conversations:', error);
      return { success: false, error: String(error) };
    }
  });

  // Create a new conversation and make it active
  ipcMain.handle('create-conversation', async (_event, title?: string) => {
    try {
      const id = generateConversationId();
      const now = new Date().toISOString();
      const meta: ConversationMeta = {
        id,
        title: title || 'New Chat',
        createdAt: now,
        updatedAt: now,
      };
      ensureConversationsDir();
      // Write empty conversation file
      fs.writeFileSync(getConversationPath(id), JSON.stringify({ messages: [], timestamp: now }, null, 2), 'utf-8');
      // Update index
      const index = loadConversationsIndex();
      index.conversations.unshift(meta);
      index.activeId = id;
      saveConversationsIndex(index);
      return { success: true, data: { id, meta, index }, contextUsage: computeContextUsage([], id) };
    } catch (error) {
      console.error('Failed to create conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Switch active conversation
  ipcMain.handle('switch-conversation', async (_event, id: string) => {
    try {
      const index = loadConversationsIndex();
      const exists = index.conversations.some(c => c.id === id);
      if (!exists) return { success: false, error: `Conversation ${id} not found` };
      index.activeId = id;
      saveConversationsIndex(index);
      // Load and return the conversation messages + context usage (including system prompt baseline)
      const convPath = getConversationPath(id);
      if (fs.existsSync(convPath)) {
        const raw = fs.readFileSync(convPath, 'utf-8');
        const data = JSON.parse(raw);
        return { success: true, data, contextUsage: computeContextUsage(data.messages || [], id) };
      }
      return { success: true, data: { messages: [], timestamp: '' }, contextUsage: computeContextUsage([], id) };
    } catch (error) {
      console.error('Failed to switch conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Rename a conversation
  ipcMain.handle('rename-conversation', async (_event, id: string, newTitle: string) => {
    try {
      const index = loadConversationsIndex();
      const conv = index.conversations.find(c => c.id === id);
      if (!conv) return { success: false, error: `Conversation ${id} not found` };
      conv.title = newTitle;
      conv.updatedAt = new Date().toISOString();
      saveConversationsIndex(index);
      return { success: true };
    } catch (error) {
      console.error('Failed to rename conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Delete a conversation
  ipcMain.handle('delete-conversation', async (_event, id: string) => {
    try {
      const index = loadConversationsIndex();
      index.conversations = index.conversations.filter(c => c.id !== id);
      // Remove file
      const convPath = getConversationPath(id);
      if (fs.existsSync(convPath)) fs.unlinkSync(convPath);
      // If the deleted conversation was active, switch to the most recent one (or empty)
      if (index.activeId === id) {
        index.activeId = index.conversations.length > 0 ? index.conversations[0].id : '';
      }
      saveConversationsIndex(index);
      return { success: true, data: index };
    } catch (error) {
      console.error('Failed to delete conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Save conversation (by ID)
  ipcMain.handle('save-conversation', async (_event, data: { id: string; messages: any[]; timestamp: string }) => {
    try {
      ensureConversationsDir();

      // Keep full conversation log on disk (never trim — only strip old images to save space)
      let messagesToSave = data.messages;

      // Strip base64 images from older messages to reduce file size
      // Keep images only in the last 10 messages
      const imageKeepThreshold = messagesToSave.length - 10;
      messagesToSave = messagesToSave.map((msg: any, idx: number) => {
        if (idx < imageKeepThreshold && msg.images && msg.images.length > 0) {
          return {
            ...msg,
            images: msg.images.map((img: any) => ({
              ...img,
              dataUrl: '[image data stripped to save space]',
            })),
          };
        }
        return msg;
      });

      const dataToSave = { messages: messagesToSave, timestamp: data.timestamp };
      fs.writeFileSync(getConversationPath(data.id), JSON.stringify(dataToSave, null, 2), 'utf-8');

      // Update title from first user message if it's still "New Chat"
      const index = loadConversationsIndex();
      const conv = index.conversations.find(c => c.id === data.id);
      if (conv) {
        conv.updatedAt = data.timestamp;
        if (conv.title === 'New Chat' && data.messages.length > 0) {
          const firstUserMsg = data.messages.find((m: any) => m.role === 'user');
          if (firstUserMsg) {
            conv.title = String(firstUserMsg.content).substring(0, 60).replace(/\n/g, ' ').trim() || 'New Chat';
          }
        }
        saveConversationsIndex(index);
      }

      return { success: true };
    } catch (error) {
      console.error('Failed to save conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Load conversation (by ID, or active if no ID given)
  ipcMain.handle('load-conversation', async (_event, id?: string) => {
    try {
      const index = loadConversationsIndex();
      const targetId = id || index.activeId;
      if (!targetId) return { success: true, data: null, index, contextUsage: computeContextUsage([], undefined) };
      const convPath = getConversationPath(targetId);
      if (fs.existsSync(convPath)) {
        const raw = fs.readFileSync(convPath, 'utf-8');
        const data = JSON.parse(raw);
        return { success: true, data, activeId: targetId, index, contextUsage: computeContextUsage(data.messages || [], targetId) };
      }
      return { success: true, data: null, activeId: targetId, index, contextUsage: computeContextUsage([], targetId) };
    } catch (error) {
      console.error('Failed to load conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Clear conversation (delete messages but keep the entry)
  ipcMain.handle('clear-conversation', async (_event, id?: string) => {
    try {
      const index = loadConversationsIndex();
      const targetId = id || index.activeId;
      if (targetId) {
        const convPath = getConversationPath(targetId);
        if (fs.existsSync(convPath)) {
          fs.writeFileSync(convPath, JSON.stringify({ messages: [], timestamp: new Date().toISOString() }, null, 2), 'utf-8');
        }
      }
      return { success: true };
    } catch (error) {
      console.error('Failed to clear conversation:', error);
      return { success: false, error: String(error) };
    }
  });

  // Reset context (clear short-term memory for a conversation)
  ipcMain.handle('reset-context', async (_event, id?: string) => {
    try {
      const index = loadConversationsIndex();
      const targetId = id || index.activeId;
      if (targetId) {
        const memoryPath = getConversationMemoryPath(targetId);
        if (fs.existsSync(memoryPath)) {
          fs.writeFileSync(memoryPath, '', 'utf-8');
          console.log(`[reset-context] Cleared memory: ${memoryPath}`);
        }
      }
      return { success: true };
    } catch (error) {
      console.error('Failed to reset context:', error);
      return { success: false, error: String(error) };
    }
  });


  // Get detailed context window breakdown — per-component token counts (real measurements, no estimates)
  ipcMain.handle('get-context-breakdown', async (_event, conversationId?: string) => {
    try {
      // Return the cached breakdown for this specific conversation — matches the indicator circle exactly.
      // The cache is keyed by conversationId, populated at every context-usage emit and conversation switch.
      // Only fall back to recalculation if no cache exists (e.g., app just started, no messages sent yet).
      const targetConvId = conversationId || loadConversationsIndex().activeId;
      const cached = getCachedBreakdown(targetConvId);
      if (cached) {
        return {
          success: true,
          breakdown: cached.breakdown,
          total: cached.total,
        };
      }

      // Fallback: recalculate from disk (less accurate but better than nothing)
      const index = loadConversationsIndex();
      const targetId = conversationId || index.activeId;

      // Use calibrated chars-per-token for consistency with indicator
      const cpt = lastKnownCharsPerToken > 0 ? lastKnownCharsPerToken : CHARS_PER_TOKEN;
      const toTokens = (chars: number) => Math.floor(chars / cpt);

      // Build system prompt components
      const settings = loadSettings();
      const settingsStr = settings ? `\n<user_settings>\n${settings}\n</user_settings>` : '';

      const userPrompt = loadSystemPrompt();
      const userPromptStr = userPrompt ? `\n<user_system_prompt>\n${userPrompt}\n</user_system_prompt>` : '';

      const ltm = loadLongTermMemory();
      const ltmStr = ltm ? `\n<long_term_memory file="~/.az-avatar/long-term-memory/long-term-memory.md">\n${ltm}\n</long_term_memory>` : '';

      let stmStr = '';
      if (targetId) {
        const stm = loadShortTermMemory(targetId);
        const memPath = getConversationMemoryPath(targetId);
        stmStr = stm
          ? `\n<short_term_memory file="${memPath}">\n${stm}\n</short_term_memory>`
          : `\n<short_term_memory file="${memPath}">\n(empty)\n</short_term_memory>`;
      }

      let skillsStr = '';
      try {
        const localMcpServer = getToolDiscovery().getLocalMcpServer();
        const compactCatalog = localMcpServer.getSkillsManager().getCompactCatalog();
        if (compactCatalog) {
          skillsStr = `\n\n${compactCatalog}\n\n<skill_usage_instructions>\nTo use a skill when the user's request matches one, call skill_activate with the skill name to load full instructions.\nSkills have three sources: "personal" (user-created, editable), "built-in" (shipped with app, read-only), and "enterprise" (from org, read-only).\nEnterprise skills take precedence over built-in/personal skills with the same name.\n</skill_usage_instructions>`;
        }
      } catch { /* skills not ready yet */ }

      let toolsInPromptStr = '';
      let toolDefinitions: any[] = [];
      try {
        const tools = getToolDiscovery().getLastDiscoveredTools?.() || [];
        if (tools.length > 0) {
          toolsInPromptStr = TOOL_USAGE_INSTRUCTIONS;
          toolDefinitions = tools.map((t: any) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: stripParamDescriptions(t.input_schema) },
          }));
        }
      } catch { /* tools not ready yet */ }

      const systemMessage = {
        role: 'system',
        content: [settingsStr, HARDCODED_SYSTEM_PROMPT, userPromptStr, ltmStr, stmStr, toolsInPromptStr, skillsStr].filter(Boolean).join('\n'),
      };

      let recentMessages: any[] = [];
      let messageCount = 0;
      if (targetId) {
        const convPath = path.join(AZ_AVATAR_DIR, 'conversations', `${targetId}.json`);
        if (fs.existsSync(convPath)) {
          try {
            const data = JSON.parse(fs.readFileSync(convPath, 'utf-8'));
            const msgs = data.messages || [];
            const allUserMessages = msgs.map(toOpenAIMessage);
            recentMessages = selectRecentMessages(allUserMessages, CONTEXT_WINDOW_MESSAGES);
            messageCount = recentMessages.length;
          } catch { /* ignore parse errors */ }
        }
      }

      const fullPayload = [systemMessage, ...recentMessages];
      const payloadJsonSize = JSON.stringify(fullPayload).length;
      const toolDefsJsonSize = toolDefinitions.length > 0 ? JSON.stringify(toolDefinitions).length : 0;
      const totalChars = payloadJsonSize + toolDefsJsonSize;
      const totalTokens = Math.floor(totalChars / cpt);

      // 5. Component sizes for the breakdown display
      // These are raw content sizes — they won't sum to totalChars exactly because
      // JSON serialization adds overhead (brackets, quotes, escaping).
      // We attribute the JSON overhead to a separate "overhead" row.
      const settingsChars = settingsStr.length;
      const hardcodedChars = HARDCODED_SYSTEM_PROMPT.length;
      const userPromptChars = userPromptStr.length;
      const ltmChars = ltmStr.length;
      const stmChars = stmStr.length;
      const toolsInPromptChars = toolsInPromptStr.length;
      const skillsChars = skillsStr.length;
      const messagesChars = recentMessages.length > 0 ? JSON.stringify(recentMessages).length : 0;

      // JSON/structural overhead = total - sum of components
      // This covers: {"role":"system","content":"..."} wrapper, array brackets, commas,
      // JSON escaping of newlines/quotes, message role/content fields, etc.
      const componentSum = settingsChars + hardcodedChars + userPromptChars + ltmChars + stmChars + toolsInPromptChars + toolDefsJsonSize + skillsChars + messagesChars;
      const overheadChars = Math.max(0, totalChars - componentSum);

      return {
        success: true,
        breakdown: {
          settings: { chars: settingsChars, tokens: toTokens(settingsChars), label: 'Settings (settings.json)' },
          hardcodedPrompt: { chars: hardcodedChars, tokens: toTokens(hardcodedChars), label: 'Hardcoded System Prompt' },
          userPrompt: { chars: userPromptChars, tokens: toTokens(userPromptChars), label: 'User System Prompt (system-prompt.md)' },
          longTermMemory: { chars: ltmChars, tokens: toTokens(ltmChars), label: 'Long-term Memory' },
          shortTermMemory: { chars: stmChars, tokens: toTokens(stmChars), label: 'Short-term Memory (distilled)' },
          toolsInPrompt: { chars: toolsInPromptChars, tokens: toTokens(toolsInPromptChars), label: 'Tool Instructions (in system prompt)' },
          toolDefinitions: { chars: toolDefsJsonSize, tokens: toTokens(toolDefsJsonSize), label: 'Tool Schemas (JSON definitions)' },
          skillsCatalog: { chars: skillsChars, tokens: toTokens(skillsChars), label: 'Skills Catalog' },
          messages: { chars: messagesChars, tokens: toTokens(messagesChars), label: `Conversation Messages (${messageCount} msgs)` },
          misc: { chars: overheadChars, tokens: toTokens(overheadChars), label: 'JSON/structural overhead' },
        },
        total: { chars: totalChars, tokens: totalTokens, maxTokens: MODEL_CONTEXT_WINDOW },
      };
    } catch (error) {
      console.error('Failed to get context breakdown:', error);
      return { success: false, error: String(error) };
    }
  });



  // =========================================================================
  // Workspace IPC handlers (Tasks & Projects)
  // =========================================================================

  // --- Tasks ---

  ipcMain.handle('workspace:list-tasks', async () => {
    try {
      return { success: true, tasks: workspace.listTasks() };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:get-task', async (_event, id: string) => {
    try {
      const task = workspace.getTask(id);
      if (!task) return { success: false, error: `Task ${id} not found` };
      return { success: true, task };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:create-task', async (_event, params: { title: string; body?: string; projectId?: string }) => {
    try {
      // Create a conversation for this task
      const convId = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const convMeta = {
        id: convId,
        title: `Task: ${params.title}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      // Add conversation to the conversations index
      const convIndex = loadConversationsIndex();
      convIndex.conversations.push(convMeta);
      saveConversationsIndex(convIndex);
      // Create empty conversation file
      const convPath = getConversationPath(convId);
      fs.writeFileSync(convPath, JSON.stringify({ messages: [], timestamp: convMeta.createdAt }, null, 2), 'utf-8');

      const task = workspace.createTask(params, convId);
      return { success: true, task };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:update-task', async (_event, params: { id: string; title?: string; status?: string; body?: string }) => {
    try {
      const task = workspace.updateTask(params as any);
      if (!task) return { success: false, error: `Task ${params.id} not found` };
      // Push update to renderer so open editor tabs refresh immediately
      mainWindow?.webContents.send('workspace:task-updated', task);
      return { success: true, task };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:delete-task', async (_event, id: string) => {
    try {
      const success = workspace.deleteTask(id);
      if (!success) return { success: false, error: `Task ${id} not found` };
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  // --- Projects ---

  ipcMain.handle('workspace:list-projects', async () => {
    try {
      return { success: true, projects: workspace.listProjects() };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:get-project', async (_event, id: string) => {
    try {
      const project = workspace.getProjectWithTasks(id);
      if (!project) return { success: false, error: `Project ${id} not found` };
      return { success: true, project };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:create-project', async (_event, params: { title: string; body?: string }) => {
    try {
      // Create a conversation for this project
      const convId = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const convMeta = {
        id: convId,
        title: `Project: ${params.title}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const convIndex = loadConversationsIndex();
      convIndex.conversations.push(convMeta);
      saveConversationsIndex(convIndex);
      const convPath = getConversationPath(convId);
      fs.writeFileSync(convPath, JSON.stringify({ messages: [], timestamp: convMeta.createdAt }, null, 2), 'utf-8');

      const project = workspace.createProject(params, convId);
      return { success: true, project };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:update-project', async (_event, params: { id: string; title?: string; status?: string; body?: string }) => {
    try {
      const project = workspace.updateProject(params as any);
      if (!project) return { success: false, error: `Project ${params.id} not found` };
      // Push update to renderer so open editor tabs refresh immediately
      mainWindow?.webContents.send('workspace:project-updated', project);
      return { success: true, project };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:delete-project', async (_event, id: string) => {
    try {
      const success = workspace.deleteProject(id);
      if (!success) return { success: false, error: `Project ${id} not found` };
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:move-task-to-project', async (_event, taskId: string, projectId: string) => {
    try {
      const success = workspace.addExistingTaskToProject(projectId, taskId);
      if (!success) return { success: false, error: 'Failed to move task to project' };
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  ipcMain.handle('workspace:detach-task-from-project', async (_event, taskId: string) => {
    try {
      const success = workspace.detachTaskFromProject(taskId);
      if (!success) return { success: false, error: 'Task not found or not in a project' };
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  // Save editor tabs to task folder on disk
  ipcMain.handle('workspace:save-task-tabs', async (_event, taskId: string, tabs: any[], activeTabId: string) => {
    try {
      const success = workspace.saveTaskTabs(taskId, tabs, activeTabId);
      if (!success) return { success: false, error: 'Task not found' };
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });

  // Load editor tabs from task folder on disk
  ipcMain.handle('workspace:load-task-tabs', async (_event, taskId: string) => {
    try {
      const result = workspace.loadTaskTabs(taskId);
      if (!result) return { success: true, data: null }; // no saved tabs — not an error
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  });





  // Wire workspace tools into the AI tool system
  // Guard: toolDiscovery may not be initialized yet if setup is pending
  if (toolDiscovery) {
  const localMcp = toolDiscovery.getLocalMcpServer();
  localMcp.setCreateConversation((title: string): string => {
    const convId = generateConversationId();
    const convMeta = {
      id: convId,
      title,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const convIndex = loadConversationsIndex();
    convIndex.conversations.push(convMeta);
    saveConversationsIndex(convIndex);
    const convPath = getConversationPath(convId);
    fs.writeFileSync(convPath, JSON.stringify({ messages: [], timestamp: convMeta.createdAt }, null, 2), 'utf-8');
    return convId;
  }, (type, data) => {
    // Push workspace updates to the renderer for live editor tab refresh
    if (type === 'task') {
      mainWindow?.webContents.send('workspace:task-updated', data);
    } else if (type === 'project') {
      mainWindow?.webContents.send('workspace:project-updated', data);
    }
  });
  } // end if (toolDiscovery)


  // Skills IPC handlers
  ipcMain.handle('skills-list', async () => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const skillsManager = localMcpServer.getSkillsManager();
      const catalog = skillsManager.getCatalog();
      const activeSkills = skillsManager.getActiveSkills();
      return {
        success: true,
        skills: catalog.map(s => ({
          ...s,
          active: activeSkills.includes(s.name),
        })),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  // ─── Plugin Marketplace IPC ──────────────────────────────────────────
  ipcMain.handle('plugin-browse', async (_event, options?: { category?: string; group?: string; limit?: number }) => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const pluginManager = localMcpServer.getPluginManager();
      const result = await pluginManager.browse(options || { limit: 100 });
      return {
        success: true,
        stats: result.stats,
        plugins: result.plugins.map(p => ({
          name: p.name,
          displayName: p.displayName,
          description: p.description,
          version: p.version,
          governanceGroup: p.governanceGroup,
          category: p.category,
          author: p.author.name,
          stars: p.source.stars,
          repo: p.source.repo,
          keywords: p.keywords,
          installed: pluginManager.isInstalled(p.name),
          components: {
            skills: p.components.skills.map(s => ({ name: s.name, description: s.description })),
            commands: p.components.commands.map(c => ({ name: c.name, description: c.description })),
            mcpServers: p.components.mcpServers.map(m => ({ name: m.name, description: m.description })),
            hooks: p.components.hooks.map(h => ({ trigger: h.trigger, description: h.description })),
          },
        })),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });



  ipcMain.handle('skills-get', async (_event, name: string) => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const skillsManager = localMcpServer.getSkillsManager();
      const skill = skillsManager.getSkill(name);
      if (!skill) {
        return { success: false, error: `Skill "${name}" not found` };
      }
      return { success: true, skill };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('skills-get-raw', async (_event, name: string) => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const skillsManager = localMcpServer.getSkillsManager();
      const raw = skillsManager.getRawSkillContent(name);
      if (raw === null) {
        return { success: false, error: `Skill "${name}" not found` };
      }
      return { success: true, content: raw };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('skills-save-raw', async (_event, name: string, content: string) => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const skillsManager = localMcpServer.getSkillsManager();
      const filePath = skillsManager.saveRawSkillContent(name, content);
      return { success: true, filePath };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('skills-delete', async (_event, name: string) => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const skillsManager = localMcpServer.getSkillsManager();
      const deleted = skillsManager.deleteSkill(name);
      if (!deleted) {
        return { success: false, error: `Skill "${name}" not found` };
      }
      return { success: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('skills-open-dir', async () => {
    try {
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      const skillsManager = localMcpServer.getSkillsManager();
      const dir = skillsManager.getSkillsDir();
      const { shell } = require('electron');
      await shell.openPath(dir);
      return { success: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

// Pop-out editor window (multi-tab)
  ipcMain.handle('editor-pop-out', async (_event, data: { tabs: any[]; activeTabId: string }) => {
    try {
      if (editorWindow && !editorWindow.isDestroyed()) {
        editorWindow.focus();
        return { success: true };
      }

      const mainBounds = mainWindow?.getBounds();
      editorWindow = new BrowserWindow({
        width: 800,
        height: 700,
        x: mainBounds ? mainBounds.x + mainBounds.width + 10 : undefined,
        y: mainBounds ? mainBounds.y : undefined,
        title: 'Editor',
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
        },
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        backgroundColor: '#0d1117',
      });

      // Load the same renderer but with a query param to indicate editor-only mode
      if (process.env.NODE_ENV === 'development') {
        editorWindow.loadURL('http://localhost:5173?mode=editor');
      } else {
        editorWindow.loadFile(path.join(__dirname, '../renderer/index.html'), {
          query: { mode: 'editor' },
        });
      }

      // Once loaded, send all tabs to the editor window
      editorWindow.webContents.once('did-finish-load', () => {
        editorWindow?.webContents.send('editor-tabs-sync', {
          tabs: data.tabs || [],
          activeTabId: data.activeTabId || '',
        });
      });

      // Register this editor window with the local MCP server
      const localMcpServer = getToolDiscovery().getLocalMcpServer();
      localMcpServer.setEditorWindow(editorWindow);

      // Prevent external/unknown links from opening new empty Electron windows
      editorWindow.webContents.setWindowOpenHandler(({ url }) => {
        console.log('[editor setWindowOpenHandler] URL:', url);
        // Check for avatar:// URLs (may be wrapped by Vite in dev: http://localhost:5173/avatar://...)
        if (url.includes('avatar://')) {
          // Forward to main window renderer as internal navigation
          const avatarMatch = url.match(/avatar:\/\/.+/);
          if (avatarMatch) {
            mainWindow?.webContents.executeJavaScript(
              `window.dispatchEvent(new CustomEvent('avatar-navigate', { detail: { url: '${avatarMatch[0]}' } }))`
            );
          }
          return { action: 'deny' };
        }
        if (url.startsWith('http://') || url.startsWith('https://')) {
          shell.openExternal(url);
        } else if (url.startsWith('file://')) {
          // Open local files with system default app
          const filePath = decodeURIComponent(new URL(url).pathname);
          shell.openPath(filePath);
        }
        return { action: 'deny' };
      });

      // Prevent the editor window from navigating away
      editorWindow.webContents.on('will-navigate', (event, url) => {
        console.log('[editor will-navigate] URL:', url);
        // file:// links clicked in editor content — open with system default app
        if (url.startsWith('file://')) {
          event.preventDefault();
          const filePath = decodeURIComponent(new URL(url).pathname);
          shell.openPath(filePath);
          return;
        }
        if (url.startsWith('http://localhost') && !url.includes('avatar://')) return;
        event.preventDefault();
        console.log('[editor will-navigate] blocked:', url);
        // Extract avatar:// URL (may be embedded in dev URL)
        const avatarMatch = url.match(/avatar:\/\/.+/);
        if (avatarMatch) {
          mainWindow?.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('avatar-navigate', { detail: { url: '${avatarMatch[0]}' } }))`
          );
          return;
        }
        if (url.startsWith('http://') || url.startsWith('https://')) {
          shell.openExternal(url);
        }
      });


      // Sync tabs back to main window before the editor window closes
      editorWindow.on('close', (event) => {
        if (editorWindow && !editorWindow.isDestroyed()) {
          event.preventDefault();
          
          editorWindow.webContents.executeJavaScript(`
            (() => {
              if (window.__editorGetTabs) {
                return window.__editorGetTabs();
              }
              const textarea = document.querySelector('.editor-textarea');
              const titleInput = document.querySelector('.editor-title-input');
              return {
                tabs: [{
                  id: 'fallback',
                  title: titleInput ? titleInput.value : 'Untitled',
                  content: textarea ? textarea.value : '',
                  viewMode: 'edit'
                }],
                activeTabId: 'fallback'
              };
            })()
          `).then((tabData: any) => {
            if (tabData && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('editor-popped-in', {
                tabs: tabData.tabs,
                activeTabId: tabData.activeTabId,
              });
            }
          }).catch(() => {
            mainWindow?.webContents.send('editor-popped-in');
          }).finally(() => {
            if (editorWindow && !editorWindow.isDestroyed()) {
              editorWindow.removeAllListeners('close');
              editorWindow.close();
            }
          });
        }
      });

      editorWindow.on('closed', () => {
        const localMcpServer = getToolDiscovery().getLocalMcpServer();
        localMcpServer.setEditorWindow(null);
        editorWindow = null;
      });

      return { success: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle('editor-pop-in', async () => {
    try {
      // Get current content from editor window before closing it
      let content = '';
      let title = 'Untitled';

      if (editorWindow && !editorWindow.isDestroyed()) {
        // Request content from editor window
        const contentPromise = new Promise<{ content: string; title: string }>((resolve) => {
          const timeout = setTimeout(() => {
            resolve({ content: '', title: 'Untitled' });
          }, 3000);

          ipcMain.once('editor-content-response', (_event, data: { content: string; title: string }) => {
            clearTimeout(timeout);
            resolve(data);
          });

          editorWindow?.webContents.send('editor-get-content');
        });

        const data = await contentPromise;
        content = data.content;
        title = data.title;

        // Unregister before closing
        const localMcpServer = getToolDiscovery().getLocalMcpServer();
        localMcpServer.setEditorWindow(null);

        // Close the editor window (remove listener first to prevent double-notification)
        editorWindow.removeAllListeners('closed');
        editorWindow.removeAllListeners('close');
        editorWindow.close();
        editorWindow = null;
      }

      return { success: true, content, title };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });

  // Voice transcription via local whisper-cli
  const whisperService = new WhisperService();
  
  ipcMain.handle('voice:check-available', async () => {
    return whisperService.isAvailable();
  });

  ipcMain.handle('voice:transcribe', async (_event, audioData: ArrayBuffer | Uint8Array | Buffer, format: string) => {
    // Electron IPC may deliver ArrayBuffer as various types — ensure we have a proper Buffer
    let buffer: Buffer;
    if (Buffer.isBuffer(audioData)) {
      buffer = audioData;
    } else if (audioData instanceof Uint8Array) {
      buffer = Buffer.from(audioData.buffer, audioData.byteOffset, audioData.byteLength);
    } else {
      buffer = Buffer.from(audioData);
    }
    log.info(`[voice:transcribe] Received ${buffer.length} bytes, format: ${format}`);
    return whisperService.transcribe(buffer, format);
  });

  // -----------------------------------------------------------------------
  // TTS Voice Selection — list, preview, and select Chirp voices
  // -----------------------------------------------------------------------

  /** List all available TTS voices + the currently selected voice */
  ipcMain.handle('tts:list-voices', async () => {
    return {
      voices: CHIRP_VOICES,
      currentVoice: ttsService.getVoice(),
      previewText: PREVIEW_TEXT,
    };
  });

  /** Preview a specific voice — plays sample audio */
  ipcMain.handle('tts:preview-voice', async (_event, voiceId: string, text?: string) => {
    try {
      await ttsService.previewVoice(voiceId, text || PREVIEW_TEXT);
      return { success: true };
    } catch (err: any) {
      log.error(`[TTS] Preview failed for ${voiceId}: ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  /** Stop any currently playing TTS audio */
  ipcMain.handle('tts:stop', async () => {
    await ttsService.stop();
    return { success: true };
  });

  /** Set the active TTS voice and persist to settings.json */
  ipcMain.handle('tts:set-voice', async (_event, voiceId: string) => {
    try {
      // Update in-memory
      ttsService.setVoice(voiceId);

      // Persist to settings.json
      const settingsPath = path.join(AZ_AVATAR_DIR, 'settings.json');
      const raw = fs.readFileSync(settingsPath, 'utf-8');
      const settings = JSON.parse(raw);
      if (!settings['AI Gateway']) settings['AI Gateway'] = {};
      settings['AI Gateway']['TTS Voice'] = voiceId;
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');

      log.info(`[TTS] Voice set to ${voiceId} and saved to settings.json`);
      return { success: true, voice: voiceId };
    } catch (err: any) {
      log.error(`[TTS] Failed to set voice: ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  /** Strip markdown formatting from text for TTS fallback (when LLM summary is unavailable). */
  function stripMarkdownForTTS(text: string): string {
    let t = text;
    t = t.replace(/```[\s\S]*?```/g, '');
    t = t.replace(/`[^`]+`/g, '');
    t = t.replace(/!\[.*?\]\(.*?\)/g, '');
    t = t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    t = t.replace(/[*_]{1,3}/g, '');
    t = t.replace(/^#{1,6}\s+/gm, '');
    t = t.replace(/<[^>]+>/g, '');
    t = t.replace(/^[-*_]{3,}\s*$/gm, '');
    t = t.replace(/^\|.*\|$/gm, '');
    t = t.replace(/^[\s]*[-*+]\s+/gm, '');
    t = t.replace(/^[\s]*\d+\.\s+/gm, '');
    t = t.replace(/\n{3,}/g, '\n\n');
    t = t.trim();
    // Truncate to 2000 chars
    if (t.length > 2000) {
      const truncated = t.substring(0, 2000);
      const lastSentence = truncated.lastIndexOf('. ');
      t = lastSentence > 1000 ? truncated.substring(0, lastSentence + 1) : truncated + '...';
    }
    return t;
  }


  /**
   * Split text into blocks at paragraph/sentence boundaries for pipelined TTS.
   * Targets ~400 chars per block so each block summarises + generates quickly.
   */
  function splitIntoTtsBlocks(text: string, maxBlockChars = 400): string[] {
    const paragraphs = text.split(/\n\n+/);
    const blocks: string[] = [];
    let current = '';

    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) continue;

      if (current.length + trimmed.length + 2 <= maxBlockChars) {
        current = current ? current + '\n\n' + trimmed : trimmed;
      } else {
        if (current) blocks.push(current);
        // If a single paragraph is too long, split at sentence boundaries
        if (trimmed.length > maxBlockChars) {
          const sentences = trimmed.match(/[^.!?]+[.!?]+\s*/g) || [trimmed];
          let sentBuf = '';
          for (const sent of sentences) {
            if (sentBuf.length + sent.length <= maxBlockChars) {
              sentBuf += sent;
            } else {
              if (sentBuf) blocks.push(sentBuf.trim());
              sentBuf = sent;
            }
          }
          current = sentBuf;
        } else {
          current = trimmed;
        }
      }
    }
    if (current.trim()) blocks.push(current.trim());
    return blocks;
  }

  /**
   * Summarise a text block using the LLM (main model).
   * Returns a concise, natural spoken summary.
   * Falls back to stripped markdown if the LLM call fails.
   */
  async function summariseBlock(block: string, blockIndex?: number): Promise<string> {
    const label = blockIndex !== undefined ? `block ${blockIndex}` : 'block';
    log.info(`[TTS] summariseBlock(${label}): ${block.length} chars`);
    if (!openai || block.length < 200) {
      const stripped = stripMarkdownForTTS(block);
      log.info(`[TTS] summariseBlock(${label}): short/no-LLM, stripped to ${stripped.length} chars`);
      return stripped;
    }
    try {
      log.info(`[TTS] summariseBlock(${label}): calling LLM...`);
      const summary = await openai.chat.completions.create({
        model: AZ_AVATAR_AI_MODEL,
        ...getMaxTokensParam(200),
        messages: [
          {
            role: 'system',
            content:
              'You are a voice assistant. Summarise the following text into a short, ' +
              'natural spoken response (1-3 sentences). Do NOT read out code, file paths, tool names, ' +
              'JSON, or technical details — just explain what was done or said in plain English. ' +
              'Be conversational and concise, as if telling a colleague what happened.',
          },
          { role: 'user', content: block.substring(0, 4000) },
        ],
      });
      const result = summary.choices?.[0]?.message?.content?.trim();
      const finalText = (result && result.length > 5) ? result : stripMarkdownForTTS(block);
      log.info(`[TTS] summariseBlock(${label}): LLM returned ${finalText.length} chars`);
      return finalText;
    } catch (err: any) {
      log.warn(`[TTS] summariseBlock(${label}) failed: ${err.message}`);
      return stripMarkdownForTTS(block);
    }
  }

  /**
   * Speak arbitrary text via TTS (used by per-message speak buttons).
   *
   * Pipelined approach for long messages:
   * 1. Split message into blocks (~400 chars at paragraph boundaries)
   * 2. Summarise block 1, generate audio, start playing
   * 3. While block 1 plays, summarise + generate audio for block 2
   * 4. When block 1 finishes, block 2 audio is ready — play immediately
   * 5. Continue until all blocks are spoken
   *
   * This minimises perceived latency: user only waits for the first block.
   */
  ipcMain.handle('tts:speak-text', async (_event, text: string) => {
    try {
      const rawText = text.trim();
      if (!rawText) return { success: false, error: 'No text to speak' };

      // Notify renderer that TTS is starting (mutes mic)
      mainWindow?.webContents.send('tts-start');

      // Start a new pipeline session (cancels any previous TTS)
      const gen = await ttsService.startPipeline();

      // Short messages: just strip markdown, generate audio, play
      if (rawText.length <= 500) {
        const ttsText = stripMarkdownForTTS(rawText);
        if (!ttsText) {
          mainWindow?.webContents.send('tts-stop');
          return { success: false, error: 'No speakable text' };
        }
        log.info(`[TTS] Short message (${ttsText.length} chars), direct speak`);
        await ttsService.speak(ttsText);
        mainWindow?.webContents.send('tts-stop');
        return { success: true };
      }

      // Long messages: split into blocks and pipeline
      const blocks = splitIntoTtsBlocks(rawText);
      log.info(`[TTS] Pipelined speak: ${blocks.length} blocks from ${rawText.length} chars`);

      if (blocks.length === 0) {
        mainWindow?.webContents.send('tts-stop');
        return { success: false, error: 'No speakable text after splitting' };
      }

      // Summarise + generate audio for first block
      const firstSummary = await summariseBlock(blocks[0], 0);
      if (gen !== ttsService.getGeneration()) {
        mainWindow?.webContents.send('tts-stop');
        return { success: true, cancelled: true };
      }

      const firstAudio = await ttsService.generateAudio(firstSummary, gen);
      if (!firstAudio || gen !== ttsService.getGeneration()) {
        mainWindow?.webContents.send('tts-stop');
        return { success: true, cancelled: true };
      }

      // Pipeline: play block N while generating block N+1
      let currentAudio: Buffer = firstAudio;
      for (let i = 0; i < blocks.length; i++) {
        if (gen !== ttsService.getGeneration()) {
          log.info(`[TTS] Pipeline cancelled at block ${i + 1} (gen ${gen} vs ${ttsService.getGeneration()})`);
          break;
        }

        // Start generating next block's audio in parallel with playback
        let nextAudioPromise: Promise<Buffer | null> | null = null;
        if (i + 1 < blocks.length) {
          const nextIdx = i + 1;
          log.info(`[TTS] Starting parallel prep for block ${nextIdx + 1}/${blocks.length}`);
          nextAudioPromise = (async () => {
            try {
              const nextSummary = await summariseBlock(blocks[nextIdx], nextIdx);
              if (gen !== ttsService.getGeneration()) {
                log.info(`[TTS] Block ${nextIdx + 1} prep cancelled after summarise`);
                return null;
              }
              const audio = await ttsService.generateAudio(nextSummary, gen);
              log.info(`[TTS] Block ${nextIdx + 1} audio ready: ${audio ? audio.length + ' bytes' : 'null'}`);
              return audio;
            } catch (err: any) {
              log.error(`[TTS] Block ${nextIdx + 1} prep failed: ${err.message}`);
              return null;
            }
          })();
        }

        // Play current block
        log.info(`[TTS] Playing block ${i + 1}/${blocks.length}`);
        await ttsService.playBuffer(currentAudio, gen);
        log.info(`[TTS] Block ${i + 1}/${blocks.length} playback finished`);

        // Get the next block's audio (should already be ready or nearly ready)
        if (nextAudioPromise) {
          log.info(`[TTS] Awaiting block ${i + 2}/${blocks.length} audio...`);
          const nextAudio = await nextAudioPromise;
          if (!nextAudio || gen !== ttsService.getGeneration()) {
            log.info(`[TTS] Pipeline stopping: nextAudio=${!!nextAudio}, gen=${gen} vs ${ttsService.getGeneration()}`);
            break;
          }
          currentAudio = nextAudio;
        }
      }
      log.info(`[TTS] Pipeline complete`);

      mainWindow?.webContents.send('tts-stop');
      return { success: true };
    } catch (err: any) {
      mainWindow?.webContents.send('tts-stop');
      log.error(`[TTS] speak-text error: ${err.message}`);
      return { success: false, error: err.message };
    }
  });


}

// Register custom protocol for serving local files (PDFs, images) in the editor
protocol.registerSchemesAsPrivileged([
  { scheme: 'local-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

app.whenReady().then(async () => {
  // Initialize settings now that app.getAppPath() is available
  initializeSettings();

  // If settings are loaded, start the token manager for automatic JWT renewal
  if (!needsSetup) {
    tokenManager = new TokenManager(onTokenRefreshed);
    tokenManager.start();
  }

  // Register the local-file:// protocol handler — serves files from the filesystem
  protocol.handle('local-file', (request) => {
    // URL format: local-file:///absolute/path/to/file
    const filePath = decodeURIComponent(new URL(request.url).pathname);
    return net.fetch(`file://${filePath}`);
  });

  setupIpcHandlers();
  workspace.migrateWorkspaceLayout();
  createWindow();

  // Watch workspace index files for external changes (e.g. agent creates tasks via write_file)
  // Debounced to avoid rapid-fire events from multiple writes
  let workspaceWatchDebounce: ReturnType<typeof setTimeout> | null = null;
  const notifyWorkspaceChanged = () => {
    if (workspaceWatchDebounce) clearTimeout(workspaceWatchDebounce);
    workspaceWatchDebounce = setTimeout(() => {
      mainWindow?.webContents.send('workspace:changed');
    }, 500);
  };
  for (const indexPath of [TASKS_INDEX, PROJECTS_INDEX]) {
    if (fs.existsSync(indexPath)) {
      fs.watch(indexPath, { persistent: false }, (eventType) => {
        if (eventType === 'change') notifyWorkspaceChanged();
      });
    }
    // Also watch the parent directory to catch file creation (index may not exist yet)
    const dir = path.dirname(indexPath);
    if (fs.existsSync(dir)) {
      fs.watch(dir, { persistent: false }, (eventType, filename) => {
        if (filename === '_index.json') notifyWorkspaceChanged();
      });
    }
  }

  // Start A2A server for agent-to-agent communication
  const settingsJson = loadSettings();
  let userName = 'AZ-Avatar';
  let avatarName = 'AZ-Avatar';
  let a2aPort = 7860;
  try {
    const parsed = JSON.parse(settingsJson);
    userName = parsed?.user?.name || userName;
    avatarName = parsed?.avatar?.name || avatarName;
    a2aPort = parsed?.a2a?.port || a2aPort;
  } catch { /* ignore parse errors */ }
  a2aServer = new A2AServer({
    name: userName,
    description: `AZ-Avatar agent for ${userName}`,
    port: a2aPort,
    onMessage: async (message, taskId, server) => {
      // Extract text and sender name from message
      const incomingText = message.parts
        .filter(p => p.type === 'text')
        .map(p => (p as any).text)
        .join('\n');
      const senderName = (message.metadata?.senderName as string) || 'Remote Agent';

      if (!incomingText.trim()) return 'Error: No text content in message.';

      // Notify the renderer — include taskId so the UI can reply
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('a2a-message', {
          senderName,
          text: incomingText,
          type: 'incoming',
          taskId,
        });
        // Bring window to front to alert the user
        mainWindow.show();
        if (process.platform === 'darwin') {
          const { app: electronApp } = require('electron');
          electronApp.dock?.bounce?.('critical');
        }
      }

      // Wait for the user to reply (or timeout after 5 minutes)
      const replyText = await server.waitForHumanReply(taskId);

      // Notify the renderer that we sent the reply
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('a2a-message', {
          senderName,
          text: replyText,
          type: 'response',
          taskId,
        });
      }

      return replyText;
    },
  });
  a2aServer.start().then(port => {
    log.info(`A2A server started on port ${port}`);
  }).catch(err => {
    log.error('Failed to start A2A server:', err);
  });

  // IPC handler: user replies to an incoming A2A message
  ipcMain.handle('a2a-reply', async (_event, taskId: string, replyText: string) => {
    const resolved = a2aServer?.resolvePendingReply(taskId, replyText) ?? false;
    return { success: resolved };
  });

  // A2A: send a new message to a remote agent (for continuing conversations from the UI)
  ipcMain.handle('a2a-send-new', async (_event, url: string, message: string) => {
    try {
      const localMcp = getToolDiscovery().getLocalMcpServer();
      const a2aClient = (localMcp as any).a2aClient;
      if (!a2aClient) {
        return { success: false, error: 'A2A client not available' };
      }

      const task = await a2aClient.sendMessage(url, message);
      const responseText = A2AClient.extractResponseText(task);

      // Get the remote agent's name
      let senderName = 'Remote Agent';
      const cached = a2aClient.getCachedAgent(url);
      if (cached) {
        senderName = cached.card.name;
      }

      // Emit the response as an incoming A2A message with senderUrl for continued conversation
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('a2a-message', {
          senderName,
          text: responseText,
          type: 'incoming',
          senderUrl: url,
        });
      }

      return { success: true, response: responseText, senderName };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { success: false, error: msg };
    }
  });


  // ---------------------------------------------------------------------------
  // Jupyter notebook execution IPC handlers
  // ---------------------------------------------------------------------------

  ipcMain.handle('jupyter:ensure-server', async () => {
    try {
      const url = await jupyterService.ensureServer();
      return { success: true, url };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:stop-server', async () => {
    try {
      await jupyterService.stopServer();
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:list-kernelspecs', async () => {
    try {
      const specs = await jupyterService.listKernelSpecs();
      return { success: true, specs };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:start-kernel', async (_event, specName?: string) => {
    try {
      const kernel = await jupyterService.startKernel(specName);
      return { success: true, kernel };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:stop-kernel', async (_event, kernelId: string) => {
    try {
      await jupyterService.stopKernel(kernelId);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:restart-kernel', async (_event, kernelId: string) => {
    try {
      await jupyterService.restartKernel(kernelId);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:interrupt-kernel', async (_event, kernelId: string) => {
    try {
      await jupyterService.interruptKernel(kernelId);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:list-kernels', async () => {
    try {
      const kernels = await jupyterService.listKernels();
      return { success: true, kernels };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('jupyter:execute', async (event, kernelId: string, code: string, cellId: string) => {
    try {
      await jupyterService.executeCode(kernelId, code, {
        onOutput: (output) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('jupyter:cell-output', { cellId, output });
          }
        },
        onStatus: (status) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('jupyter:cell-status', { cellId, status });
          }
        },
        onDone: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('jupyter:cell-done', { cellId });
          }
        },
        onError: (error) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('jupyter:cell-error', { cellId, error });
          }
        },
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Write file to disk (used for notebook save, etc.)
  ipcMain.handle('write-file', async (_event, filePath: string, content: string) => {
    try {
      fs.writeFileSync(filePath, content, 'utf-8');
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Set the agent name on the A2A client so outgoing messages identify the sender
  try {
    getToolDiscovery().getLocalMcpServer().setAgentName(userName);
  } catch { /* toolDiscovery may not be ready yet — will be set on first use */ }

  // Auto-updater: check for updates in packaged builds
  if (app.isPackaged && mainWindow) {
    autoUpdater.logger = log;
    autoUpdater.autoDownload = false;
    autoUpdater.allowPrerelease = false;

    autoUpdater.on('update-available', (info) => {
      log.info(`Auto-updater: update available — v${info.version}`);
      dialog.showMessageBox(mainWindow!, {
        type: 'info',
        title: 'Update Available',
        message: `A new version (v${info.version}) is available.`,
        detail: 'Would you like to download and install it now?',
        buttons: ['Download', 'Later'],
        defaultId: 0,
      }).then((result) => {
        if (result.response === 0) autoUpdater.downloadUpdate();
      });
    });

    autoUpdater.on('download-progress', (progress) => {
      log.info(`Download: ${Math.round(progress.percent)}%`);
      mainWindow!.setProgressBar(progress.percent / 100);
    });

    autoUpdater.on('update-downloaded', (info) => {
      log.info(`Auto-updater: update downloaded — v${info.version}`);
      mainWindow!.setProgressBar(-1);
      dialog.showMessageBox(mainWindow!, {
        type: 'info',
        title: 'Update Ready',
        message: `Version ${info.version} has been downloaded.`,
        detail: 'The app will restart to apply the update.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
      }).then((result) => {
        if (result.response === 0) autoUpdater.quitAndInstall();
      });
    });

    autoUpdater.on('error', (err) => log.error('Auto-updater error:', err));

    setTimeout(() => {
      autoUpdater.checkForUpdates().catch((err) => {
        log.error('Auto-updater: failed to check:', err);
      });
    }, 5000);
  }
});

app.on('window-all-closed', async () => {
  // Stop token refresh timer
  if (tokenManager) {
    tokenManager.stop();
    tokenManager = null;
  }
  // Stop all managed MCP server child processes to prevent orphans
  if (toolDiscovery) {
    await toolDiscovery.shutdown().catch(err =>
      console.error('Error shutting down MCP servers:', err)
    );
  }
  // Stop Jupyter server
  jupyterService.stopServer().catch(() => {});
  // Stop A2A server
  if (a2aServer) {
    a2aServer.stop();
    a2aServer = null;
  }
  // Quit app when all windows are closed (including macOS)
  app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
