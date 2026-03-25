/**
 * Hooks Manager — Event-driven plugin hooks system
 *
 * Intercepts tool calls with pre/post hooks from installed plugins.
 * Compatible with Claude Code hook format:
 *
 * Hook events:
 *   - PreToolUse  — runs before a tool executes (can block with non-zero exit)
 *   - PostToolUse — runs after a tool executes (observational)
 *   - Notification — runs on agent notifications (e.g., task complete)
 *   - Stop         — runs when the agent session ends
 *
 * Hook types:
 *   - command — spawn a shell command (receives tool context via env vars)
 *   - prompt  — returns text to inject into AI context (future use)
 *   - http    — POST to a webhook URL (future use)
 *
 * Matcher patterns:
 *   - "*"           — matches all tools
 *   - "Write|Edit"  — regex match against tool name
 *   - "read_file"   — exact match
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import { HookComponent } from './plugin-manager';

const execAsync = promisify(exec);

// ─── Types ────────────────────────────────────────────────────────────────

/** Supported hook trigger events */
export type HookEvent = 'PreToolUse' | 'PostToolUse' | 'Notification' | 'Stop';

/** Result of running a single hook */
export interface HookResult {
  hookId: string;
  pluginName: string;
  event: HookEvent;
  type: string;
  success: boolean;
  blocked: boolean;     // true if PreToolUse hook returned non-zero (= block)
  output?: string;      // stdout from command hooks
  error?: string;       // error message if hook failed
  durationMs: number;
}

/** Context passed to hooks during execution */
export interface HookContext {
  toolName: string;
  toolArgs: Record<string, unknown>;
  toolResult?: unknown;       // Only for PostToolUse
  toolError?: string;         // Only for PostToolUse (if tool failed)
  sessionId?: string;
  message?: string;           // For Notification event
}

/** A registered hook with its plugin origin and enabled state */
export interface RegisteredHook {
  id: string;              // Unique ID: pluginName::trigger::index
  pluginName: string;
  config: HookComponent;
  enabled: boolean;
  matcherRegex: RegExp;    // Compiled matcher pattern
}

// ─── Constants ────────────────────────────────────────────────────────────

/** Maximum time a command hook can run before being killed */
const HOOK_TIMEOUT_MS = 30_000;

/** Maximum stdout/stderr captured from a hook command */
const MAX_OUTPUT_LENGTH = 10_000;

// ─── HooksManager ─────────────────────────────────────────────────────────

export class HooksManager {
  private hooks = new Map<string, RegisteredHook>();

  /**
   * Register hooks from an installed plugin.
   * Called after plugin installation.
   */
  registerPluginHooks(pluginName: string, hookConfigs: HookComponent[]): void {
    for (let i = 0; i < hookConfigs.length; i++) {
      const config = hookConfigs[i];
      const id = `${pluginName}::${config.trigger}::${i}`;

      // Compile matcher pattern to regex
      let matcherRegex: RegExp;
      try {
        if (config.matcher === '*') {
          matcherRegex = /.*/;
        } else {
          matcherRegex = new RegExp(config.matcher, 'i');
        }
      } catch {
        console.warn(`[Hooks] Invalid matcher pattern "${config.matcher}" in ${pluginName}, skipping`);
        continue;
      }

      this.hooks.set(id, {
        id,
        pluginName,
        config,
        enabled: true,
        matcherRegex,
      });

      console.log(`[Hooks] Registered: ${id} (${config.hook_type}: ${config.description})`);
    }
  }

  /**
   * Unregister all hooks for a plugin (on uninstall).
   */
  unregisterPluginHooks(pluginName: string): void {
    const toRemove: string[] = [];
    for (const [id, hook] of this.hooks) {
      if (hook.pluginName === pluginName) {
        toRemove.push(id);
      }
    }
    for (const id of toRemove) {
      this.hooks.delete(id);
    }
    if (toRemove.length > 0) {
      console.log(`[Hooks] Unregistered ${toRemove.length} hooks from plugin "${pluginName}"`);
    }
  }

  /**
   * Enable or disable a specific hook by ID.
   */
  setHookEnabled(hookId: string, enabled: boolean): boolean {
    const hook = this.hooks.get(hookId);
    if (!hook) return false;
    hook.enabled = enabled;
    return true;
  }

  /**
   * List all registered hooks with their status.
   */
  listHooks(): Array<{
    id: string;
    pluginName: string;
    trigger: string;
    matcher: string;
    type: string;
    description: string;
    enabled: boolean;
  }> {
    return Array.from(this.hooks.values()).map(h => ({
      id: h.id,
      pluginName: h.pluginName,
      trigger: h.config.trigger,
      matcher: h.config.matcher,
      type: h.config.hook_type,
      description: h.config.description,
      enabled: h.enabled,
    }));
  }

  /**
   * Run PreToolUse hooks for a given tool.
   * Returns { blocked: true } if any hook returned non-zero exit code.
   */
  async runPreToolUse(context: HookContext): Promise<{
    blocked: boolean;
    blockReason?: string;
    results: HookResult[];
  }> {
    const matching = this.getMatchingHooks('PreToolUse', context.toolName);
    if (matching.length === 0) {
      return { blocked: false, results: [] };
    }

    const results: HookResult[] = [];
    for (const hook of matching) {
      const result = await this.executeHook(hook, context);
      results.push(result);

      // Non-zero exit code = block tool execution
      if (result.blocked) {
        return {
          blocked: true,
          blockReason: result.output || result.error || `Hook "${hook.id}" blocked execution`,
          results,
        };
      }
    }

    return { blocked: false, results };
  }

  /**
   * Run PostToolUse hooks for a given tool.
   * Observational — does not block or modify the result.
   */
  async runPostToolUse(context: HookContext): Promise<HookResult[]> {
    const matching = this.getMatchingHooks('PostToolUse', context.toolName);
    if (matching.length === 0) return [];

    const results: HookResult[] = [];
    for (const hook of matching) {
      const result = await this.executeHook(hook, context);
      results.push(result);
    }
    return results;
  }

  /**
   * Run Notification hooks.
   */
  async runNotification(message: string): Promise<HookResult[]> {
    const matching = this.getMatchingHooks('Notification', '*');
    if (matching.length === 0) return [];

    const context: HookContext = { toolName: '*', toolArgs: {}, message };
    const results: HookResult[] = [];
    for (const hook of matching) {
      const result = await this.executeHook(hook, context);
      results.push(result);
    }
    return results;
  }

  /**
   * Run Stop hooks (on session/app shutdown).
   */
  async runStop(): Promise<HookResult[]> {
    const matching = this.getMatchingHooks('Stop', '*');
    if (matching.length === 0) return [];

    const context: HookContext = { toolName: '*', toolArgs: {} };
    const results: HookResult[] = [];
    for (const hook of matching) {
      const result = await this.executeHook(hook, context);
      results.push(result);
    }
    return results;
  }

  // ─── Internal: Matching ─────────────────────────────────────────────────

  private getMatchingHooks(event: HookEvent, toolName: string): RegisteredHook[] {
    const matching: RegisteredHook[] = [];
    for (const hook of this.hooks.values()) {
      if (!hook.enabled) continue;
      if (hook.config.trigger !== event) continue;

      // For Notification/Stop, all hooks of that trigger match
      if (event === 'Notification' || event === 'Stop') {
        matching.push(hook);
        continue;
      }

      // For PreToolUse/PostToolUse, test the matcher regex against tool name
      if (hook.matcherRegex.test(toolName)) {
        matching.push(hook);
      }
    }
    return matching;
  }

  // ─── Internal: Execution ────────────────────────────────────────────────

  private async executeHook(hook: RegisteredHook, context: HookContext): Promise<HookResult> {
    const start = Date.now();
    const hookType = hook.config.hook_type || 'command';

    try {
      switch (hookType) {
        case 'command':
          return await this.executeCommandHook(hook, context, start);
        case 'prompt':
          return this.executePromptHook(hook, context, start);
        case 'http':
          return await this.executeHttpHook(hook, context, start);
        default:
          return {
            hookId: hook.id,
            pluginName: hook.pluginName,
            event: hook.config.trigger as HookEvent,
            type: hookType,
            success: false,
            blocked: false,
            error: `Unsupported hook type: ${hookType}`,
            durationMs: Date.now() - start,
          };
      }
    } catch (err: any) {
      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: hookType,
        success: false,
        blocked: false,
        error: err.message,
        durationMs: Date.now() - start,
      };
    }
  }

  /**
   * Execute a command hook — spawns a shell command with tool context in env vars.
   *
   * Environment variables available to the command:
   *   HOOK_EVENT      — PreToolUse, PostToolUse, Notification, Stop
   *   HOOK_TOOL_NAME  — Name of the tool being called
   *   HOOK_TOOL_ARGS  — JSON-encoded tool arguments
   *   HOOK_TOOL_RESULT — JSON-encoded tool result (PostToolUse only)
   *   HOOK_TOOL_ERROR — Tool error message (PostToolUse only, if tool failed)
   *   HOOK_MESSAGE    — Notification message (Notification only)
   *   HOOK_PLUGIN     — Plugin name that owns this hook
   */
  private async executeCommandHook(
    hook: RegisteredHook,
    context: HookContext,
    startTime: number,
  ): Promise<HookResult> {
    const command = hook.config.command;
    if (!command) {
      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: 'command',
        success: false,
        blocked: false,
        error: 'No command specified',
        durationMs: Date.now() - startTime,
      };
    }

    // Build environment with hook context
    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      HOOK_EVENT: hook.config.trigger,
      HOOK_TOOL_NAME: context.toolName,
      HOOK_TOOL_ARGS: JSON.stringify(context.toolArgs),
      HOOK_PLUGIN: hook.pluginName,
    };

    if (context.toolResult !== undefined) {
      try {
        env.HOOK_TOOL_RESULT = JSON.stringify(context.toolResult).substring(0, MAX_OUTPUT_LENGTH);
      } catch {
        env.HOOK_TOOL_RESULT = String(context.toolResult).substring(0, MAX_OUTPUT_LENGTH);
      }
    }
    if (context.toolError) {
      env.HOOK_TOOL_ERROR = context.toolError;
    }
    if (context.message) {
      env.HOOK_MESSAGE = context.message;
    }

    try {
      const { stdout, stderr } = await execAsync(command, {
        env,
        timeout: HOOK_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_LENGTH * 2,
        shell: '/bin/sh',
      });

      const output = (stdout || '').trim().substring(0, MAX_OUTPUT_LENGTH);
      if (stderr) {
        console.log(`[Hooks:${hook.id}:stderr] ${stderr.trim().substring(0, 500)}`);
      }

      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: 'command',
        success: true,
        blocked: false,  // exit code 0 = don't block
        output: output || undefined,
        durationMs: Date.now() - startTime,
      };
    } catch (err: any) {
      // Non-zero exit code — for PreToolUse this means "block"
      const isExitCodeError = err.code !== undefined && typeof err.code === 'number';
      const isPreToolUse = hook.config.trigger === 'PreToolUse';
      const blocked = isPreToolUse && isExitCodeError && err.code !== 0;

      const output = (err.stdout || '').trim().substring(0, MAX_OUTPUT_LENGTH);
      const errorMsg = (err.stderr || err.message || '').trim().substring(0, MAX_OUTPUT_LENGTH);

      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: 'command',
        success: false,
        blocked,
        output: output || undefined,
        error: errorMsg || undefined,
        durationMs: Date.now() - startTime,
      };
    }
  }

  /**
   * Execute a prompt hook — returns the prompt text for AI context injection.
   * (Future use — currently just returns the prompt text as output)
   */
  private executePromptHook(
    hook: RegisteredHook,
    _context: HookContext,
    startTime: number,
  ): HookResult {
    const prompt = hook.config.prompt || '';
    return {
      hookId: hook.id,
      pluginName: hook.pluginName,
      event: hook.config.trigger as HookEvent,
      type: 'prompt',
      success: true,
      blocked: false,
      output: prompt,
      durationMs: Date.now() - startTime,
    };
  }

  /**
   * Execute an HTTP hook — POST to a webhook URL with the hook context.
   * (Future use — basic implementation)
   */
  private async executeHttpHook(
    hook: RegisteredHook,
    context: HookContext,
    startTime: number,
  ): Promise<HookResult> {
    const url = hook.config.command; // For http hooks, command field holds the URL
    if (!url) {
      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: 'http',
        success: false,
        blocked: false,
        error: 'No URL specified',
        durationMs: Date.now() - startTime,
      };
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: hook.config.trigger,
          toolName: context.toolName,
          toolArgs: context.toolArgs,
          toolResult: context.toolResult,
          toolError: context.toolError,
          message: context.message,
          plugin: hook.pluginName,
        }),
        signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
      });

      const body = await response.text();
      const blocked = hook.config.trigger === 'PreToolUse' && !response.ok;

      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: 'http',
        success: response.ok,
        blocked,
        output: body.substring(0, MAX_OUTPUT_LENGTH) || undefined,
        error: response.ok ? undefined : `HTTP ${response.status}`,
        durationMs: Date.now() - startTime,
      };
    } catch (err: any) {
      return {
        hookId: hook.id,
        pluginName: hook.pluginName,
        event: hook.config.trigger as HookEvent,
        type: 'http',
        success: false,
        blocked: false,
        error: err.message,
        durationMs: Date.now() - startTime,
      };
    }
  }
}
