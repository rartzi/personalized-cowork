/**
 * Plugin Manager — Marketplace Client for Pluginfish
 *
 * Handles fetching the enriched registry, browsing/searching plugins,
 * and installing/uninstalling plugin skills and commands locally.
 *
 * Installed plugins live in ~/.az-avatar/plugins/<plugin-name>/
 * Their skills are discovered by SkillsManager with source: 'marketplace'
 */

import * as fs from 'fs';
import * as path from 'path';
import { AZ_AVATAR_DIR } from '../config';

// ─── Types (mirrors Pluginfish enriched-registry.json) ────────────────────

export interface PluginAuthor {
  name: string;
  email?: string;
  url?: string;
}

export interface PluginSource {
  repo: string;        // "org/repo"
  homepage: string;
  lastCommit: string;
  stars: number;
}

export interface SkillComponent {
  path: string;
  name: string;
  description: string | null;
  license?: string | null;
  argument_hint?: string | null;
  disable_model_invocation?: boolean | null;
  user_invocable?: boolean | null;
  allowed_tools?: string | null;
  model?: string | null;
  context?: string | null;
  agent?: string | null;
}

export interface CommandComponent {
  path: string;
  name: string;
  description: string | null;
  argument_hint?: string | null;
  disable_model_invocation?: boolean | null;
  user_invocable?: boolean | null;
  allowed_tools?: string | null;
  model?: string | null;
  context?: string | null;
  agent?: string | null;
}

export interface McpServerComponent {
  name: string;
  command: string;
  args: string[];
  requiredEnv: string[];
  optionalEnv: string[];
  cwd?: string | null;
  description: string;
}

export interface HookComponent {
  trigger: string;
  matcher: string;
  hook_type: string;
  command: string;
  prompt?: string | null;
  description: string;
}

export interface PluginComponents {
  skills: SkillComponent[];
  commands: CommandComponent[];
  mcpServers: McpServerComponent[];
  hooks: HookComponent[];
  agents: any[];       // Not used in Phase 1
  lspServers: any[];   // Not applicable
}

export interface EnrichedPlugin {
  name: string;
  displayName: string;
  description: string;
  version: string;
  governanceGroup: string;
  governanceGroups: string[];
  marketplace: string;
  source: PluginSource;
  author: PluginAuthor;
  license: string;
  keywords: string[];
  category: string;
  components: PluginComponents;
}

export interface EnrichedRegistry {
  version: string;
  generatedAt: string;
  stats: {
    totalPlugins: number;
    totalSkills: number;
    totalCommands: number;
    totalMcpServers: number;
    totalHooks: number;
    totalAgents: number;
    byGroup: Record<string, number>;
  };
  plugins: EnrichedPlugin[];
}

export interface InstalledPlugin {
  name: string;
  displayName: string;
  version: string;
  installedAt: string;
  source: PluginSource;
  author: PluginAuthor;
  governanceGroup: string;
  skills: string[];    // Installed skill names
  commands: string[];  // Installed command names
  mcpServers: McpServerComponent[];  // MCP server configs (Phase 2)
  hooks: HookComponent[];            // Hook configs (Phase 3)
}

export interface InstalledPluginsManifest {
  plugins: InstalledPlugin[];
}

// ─── Constants ────────────────────────────────────────────────────────────

const REGISTRY_URL = 'https://pluginfish.odsai.astrazeneca.net/enriched-registry.json';
const PLUGINS_DIR = path.join(AZ_AVATAR_DIR, 'plugins');
const MANIFEST_PATH = path.join(PLUGINS_DIR, 'installed.json');
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// ─── PluginManager ────────────────────────────────────────────────────────

export class PluginManager {
  private registryCache: EnrichedRegistry | null = null;
  private cacheTimestamp = 0;

  constructor() {
    this.ensurePluginsDir();
  }

  private ensurePluginsDir(): void {
    if (!fs.existsSync(PLUGINS_DIR)) {
      fs.mkdirSync(PLUGINS_DIR, { recursive: true });
    }
  }

  // ─── Registry Fetching ─────────────────────────────────────────────────

  /**
   * Fetch the enriched registry from Pluginfish.
   * Caches for CACHE_TTL_MS to avoid excessive network calls.
   */
  async fetchRegistry(force = false): Promise<EnrichedRegistry> {
    const now = Date.now();
    if (!force && this.registryCache && (now - this.cacheTimestamp) < CACHE_TTL_MS) {
      return this.registryCache;
    }

    try {
      const response = await fetch(REGISTRY_URL, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const registry = await response.json() as EnrichedRegistry;
      this.registryCache = registry;
      this.cacheTimestamp = now;
      return registry;
    } catch (err: any) {
      // If we have a stale cache, use it with a warning
      if (this.registryCache) {
        console.warn(`Registry fetch failed (using stale cache): ${err.message}`);
        return this.registryCache;
      }
      throw new Error(`Failed to fetch plugin registry: ${err.message}`);
    }
  }

  // ─── Browse & Search ───────────────────────────────────────────────────

  /**
   * Browse plugins with optional filtering.
   */
  async browse(options: {
    category?: string;
    group?: string;
    limit?: number;
  } = {}): Promise<{ plugins: EnrichedPlugin[]; stats: EnrichedRegistry['stats'] }> {
    const registry = await this.fetchRegistry();
    let plugins = registry.plugins;

    if (options.category) {
      plugins = plugins.filter(p => p.category === options.category);
    }
    if (options.group) {
      plugins = plugins.filter(p =>
        p.governanceGroups.includes(options.group!) || p.governanceGroup === options.group
      );
    }

    const limit = options.limit || 20;
    return {
      plugins: plugins.slice(0, limit),
      stats: registry.stats,
    };
  }

  /**
   * Search plugins by keyword across name, description, keywords, category.
   */
  async search(query: string, limit = 10): Promise<EnrichedPlugin[]> {
    const registry = await this.fetchRegistry();
    const q = query.toLowerCase();

    const scored = registry.plugins.map(p => {
      let score = 0;
      // Name exact match
      if (p.name.toLowerCase() === q) score += 100;
      // Name contains
      if (p.name.toLowerCase().includes(q)) score += 50;
      // Display name contains
      if (p.displayName.toLowerCase().includes(q)) score += 40;
      // Description contains
      if (p.description.toLowerCase().includes(q)) score += 20;
      // Keywords match
      if (p.keywords.some(k => k.toLowerCase().includes(q))) score += 30;
      // Category match
      if (p.category.toLowerCase().includes(q)) score += 25;
      // Component names
      const componentNames = [
        ...p.components.skills.map(s => s.name),
        ...p.components.commands.map(c => c.name),
        ...p.components.mcpServers.map(m => m.name),
      ].map(n => n.toLowerCase());
      if (componentNames.some(n => n.includes(q))) score += 15;
      return { plugin: p, score };
    });

    return scored
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(s => s.plugin);
  }

  // ─── Installation ──────────────────────────────────────────────────────

  /**
   * Install a plugin's skills and commands locally.
   * Downloads skill content from GitHub and saves to ~/.az-avatar/plugins/<name>/
   */
  async install(pluginName: string): Promise<InstalledPlugin> {
    const registry = await this.fetchRegistry();
    const plugin = registry.plugins.find(p => p.name === pluginName);
    if (!plugin) {
      throw new Error(`Plugin "${pluginName}" not found in the marketplace. Use plugin_search to find available plugins.`);
    }

    // Check if already installed
    const manifest = this.getInstalledManifest();
    if (manifest.plugins.some(p => p.name === pluginName)) {
      throw new Error(`Plugin "${pluginName}" is already installed. Use plugin_uninstall first to reinstall.`);
    }

    const pluginDir = path.join(PLUGINS_DIR, pluginName);
    if (fs.existsSync(pluginDir)) {
      fs.rmSync(pluginDir, { recursive: true, force: true });
    }
    fs.mkdirSync(pluginDir, { recursive: true });

    const installedSkills: string[] = [];
    const installedCommands: string[] = [];

    // Download skills from GitHub
    for (const skill of plugin.components.skills) {
      try {
        const content = await this.downloadComponentFromGitHub(plugin.source.repo, skill.path);
        if (content) {
          const skillDir = path.join(pluginDir, 'skills', this.slugify(skill.name));
          fs.mkdirSync(skillDir, { recursive: true });
          fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf-8');
          installedSkills.push(skill.name);
        }
      } catch (err: any) {
        console.warn(`Failed to download skill "${skill.name}": ${err.message}`);
      }
    }

    // Download commands (treat as skills)
    for (const command of plugin.components.commands) {
      try {
        const content = await this.downloadComponentFromGitHub(plugin.source.repo, command.path);
        if (content) {
          const cmdDir = path.join(pluginDir, 'commands', this.slugify(command.name));
          fs.mkdirSync(cmdDir, { recursive: true });
          // Commands are .md files — wrap as SKILL.md if they aren't already
          const wrappedContent = this.ensureSkillFormat(content, command);
          fs.writeFileSync(path.join(cmdDir, 'SKILL.md'), wrappedContent, 'utf-8');
          installedCommands.push(command.name);
        }
      } catch (err: any) {
        console.warn(`Failed to download command "${command.name}": ${err.message}`);
      }
    }

    // Save plugin metadata (including MCP server + hook configs for later spawning)
    const pluginMeta: InstalledPlugin = {
      name: plugin.name,
      displayName: plugin.displayName,
      version: plugin.version,
      installedAt: new Date().toISOString(),
      source: plugin.source,
      author: plugin.author,
      governanceGroup: plugin.governanceGroup,
      skills: installedSkills,
      commands: installedCommands,
      mcpServers: plugin.components.mcpServers,
      hooks: plugin.components.hooks,
    };

    // Write plugin.json metadata to the plugin dir
    fs.writeFileSync(
      path.join(pluginDir, 'plugin.json'),
      JSON.stringify(pluginMeta, null, 2),
      'utf-8'
    );

    // Update installed manifest
    manifest.plugins.push(pluginMeta);
    this.saveInstalledManifest(manifest);

    return pluginMeta;
  }

  /**
   * Uninstall a plugin — remove its directory and manifest entry.
   */
  uninstall(pluginName: string): boolean {
    const manifest = this.getInstalledManifest();
    const idx = manifest.plugins.findIndex(p => p.name === pluginName);
    if (idx === -1) {
      throw new Error(`Plugin "${pluginName}" is not installed.`);
    }

    // Remove directory
    const pluginDir = path.join(PLUGINS_DIR, pluginName);
    if (fs.existsSync(pluginDir)) {
      fs.rmSync(pluginDir, { recursive: true, force: true });
    }

    // Update manifest
    manifest.plugins.splice(idx, 1);
    this.saveInstalledManifest(manifest);
    return true;
  }

  // ─── Installed Plugins ─────────────────────────────────────────────────

  getInstalledManifest(): InstalledPluginsManifest {
    if (!fs.existsSync(MANIFEST_PATH)) {
      return { plugins: [] };
    }
    try {
      return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
    } catch {
      return { plugins: [] };
    }
  }

  private saveInstalledManifest(manifest: InstalledPluginsManifest): void {
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf-8');
  }

  getInstalledPlugins(): InstalledPlugin[] {
    return this.getInstalledManifest().plugins;
  }

  isInstalled(pluginName: string): boolean {
    return this.getInstalledManifest().plugins.some(p => p.name === pluginName);
  }

  // ─── MCP Server Configs (for McpClientManager) ─────────────────────────

  /**
   * Get all MCP server configs from installed plugins.
   * Returns tuples of [pluginName, serverConfig] for spawning.
   */
  getInstalledMcpServers(): Array<{ pluginName: string; server: McpServerComponent }> {
    const manifest = this.getInstalledManifest();
    const servers: Array<{ pluginName: string; server: McpServerComponent }> = [];
    for (const plugin of manifest.plugins) {
      if (plugin.mcpServers) {
        for (const server of plugin.mcpServers) {
          servers.push({ pluginName: plugin.name, server });
        }
      }
    }
    return servers;
  }

  /**
   * Get MCP server configs for a specific installed plugin.
   */
  getPluginMcpServers(pluginName: string): McpServerComponent[] {
    const manifest = this.getInstalledManifest();
    const plugin = manifest.plugins.find(p => p.name === pluginName);
    return plugin?.mcpServers || [];
  }

  // ─── Plugin Skills Directory (for SkillsManager integration) ───────────

  /**
   * Returns the base plugins directory where installed plugin skills live.
   * SkillsManager should scan this directory recursively.
   */
  getPluginsDir(): string {
    return PLUGINS_DIR;
  }

  // ─── GitHub Content Download ───────────────────────────────────────────

  /**
   * Download a file from GitHub using the raw content API.
   * repo: "org/repo", filePath: repo-relative path
   */
  private async downloadComponentFromGitHub(repo: string, filePath: string): Promise<string | null> {
    // Try GitHub raw content URL (works for public repos or with token)
    const url = `https://raw.githubusercontent.com/${repo}/HEAD/${filePath}`;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        console.warn(`GitHub download failed for ${repo}/${filePath}: HTTP ${response.status}`);
        return null;
      }
      return await response.text();
    } catch (err: any) {
      console.warn(`GitHub download error for ${repo}/${filePath}: ${err.message}`);
      return null;
    }
  }

  /**
   * Ensure content is in SKILL.md format with proper frontmatter.
   * If it already has frontmatter, return as-is. Otherwise, wrap it.
   */
  private ensureSkillFormat(content: string, component: CommandComponent): string {
    // Check if already has frontmatter
    if (content.trimStart().startsWith('---')) {
      return content;
    }

    // Wrap bare markdown as a SKILL.md
    const frontmatter = [
      '---',
      `name: "${component.name}"`,
      `description: "${(component.description || `Command: ${component.name}`).replace(/"/g, '\\"')}"`,
      'version: "1.0.0"',
    ];
    if (component.allowed_tools) {
      frontmatter.push(`allowed-tools: "${component.allowed_tools}"`);
    }
    frontmatter.push('---', '');

    return frontmatter.join('\n') + content;
  }

  // ─── Formatting helpers ────────────────────────────────────────────────

  /**
   * Format a plugin for display (compact summary).
   */
  formatPluginSummary(plugin: EnrichedPlugin): string {
    const components: string[] = [];
    if (plugin.components.skills.length > 0) {
      components.push(`${plugin.components.skills.length} skill(s)`);
    }
    if (plugin.components.commands.length > 0) {
      components.push(`${plugin.components.commands.length} command(s)`);
    }
    if (plugin.components.mcpServers.length > 0) {
      components.push(`${plugin.components.mcpServers.length} MCP server(s)`);
    }
    if (plugin.components.hooks.length > 0) {
      components.push(`${plugin.components.hooks.length} hook(s)`);
    }

    const installed = this.isInstalled(plugin.name) ? ' ✅ installed' : '';
    return `**${plugin.displayName}** (${plugin.name})${installed}\n` +
      `  ${plugin.description}\n` +
      `  📦 ${components.join(', ') || 'no components'} | ⭐ ${plugin.source.stars} | 🏷️ ${plugin.governanceGroup}\n` +
      `  🔗 ${plugin.source.repo}`;
  }

  private slugify(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
}
