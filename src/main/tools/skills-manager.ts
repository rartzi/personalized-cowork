import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'yaml';
import { app } from 'electron';

import { AZ_AVATAR_DIR } from '../config';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SkillFrontmatter {
  name: string;
  version?: string;
  description: string;
  author?: string;
  tags?: string[];
  tools?: string[];
  resources?: string[];
}

export type SkillSource = 'built-in' | 'personal' | 'enterprise' | 'marketplace';

export interface SkillDefinition {
  frontmatter: SkillFrontmatter;
  body: string; // Markdown instructions
  filePath: string; // Absolute path to SKILL.md
  dirPath: string; // Absolute path to skill directory
  source: SkillSource;
}

export interface SkillCatalogEntry {
  name: string;
  description: string;
  source: SkillSource;
  tags?: string[];
}

// ─── SkillsManager ──────────────────────────────────────────────────────────

export class SkillsManager {
  private localSkillsDir: string;
  private builtinSkillsDir: string;
  private pluginsDir: string;
  private skillCache: Map<string, SkillDefinition> = new Map();
  private activeSkills: Set<string> = new Set();

  constructor() {
    // Personal skills live in ~/.az-avatar/skills/
    this.localSkillsDir = path.join(AZ_AVATAR_DIR, 'skills');
    
    // Marketplace plugins live in ~/.az-avatar/plugins/
    this.pluginsDir = path.join(AZ_AVATAR_DIR, 'plugins');
    
    // Built-in skills shipped with the app
    // In dev: <project>/skills/  |  In production: <app>/Contents/Resources/skills/
    if (app.isPackaged) {
      this.builtinSkillsDir = path.join(process.resourcesPath, 'skills');
    } else {
      this.builtinSkillsDir = path.join(app.getAppPath(), 'skills');
    }
    
    this.ensureSkillsDir();
  }

  private ensureSkillsDir(): void {
    if (!fs.existsSync(this.localSkillsDir)) {
      fs.mkdirSync(this.localSkillsDir, { recursive: true });
    }
  }

  // ─── SKILL.md Parser ────────────────────────────────────────────────────

  private parseSkillMd(content: string): { frontmatter: SkillFrontmatter; body: string } | null {
    const fmRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;
    const match = content.match(fmRegex);
    if (!match) {
      // Try without body
      const fmOnlyRegex = /^---\n([\s\S]*?)\n---\s*$/;
      const fmOnlyMatch = content.match(fmOnlyRegex);
      if (fmOnlyMatch) {
        try {
          const frontmatter = yaml.parse(fmOnlyMatch[1]) as SkillFrontmatter;
          if (!frontmatter.name || !frontmatter.description) return null;
          return { frontmatter, body: '' };
        } catch {
          return null;
        }
      }
      return null;
    }

    try {
      const frontmatter = yaml.parse(match[1]) as SkillFrontmatter;
      if (!frontmatter.name || !frontmatter.description) return null;
      return { frontmatter, body: match[2].trim() };
    } catch {
      return null;
    }
  }

  // ─── Discovery ──────────────────────────────────────────────────────────

  /**
   * Recursively find all SKILL.md files under a directory.
   * Supports organized subdirectories like personal/, external/, enterprise/.
   */
  private findSkillFiles(dir: string): { skillMdPath: string; dirPath: string }[] {
    const results: { skillMdPath: string; dirPath: string }[] = [];
    if (!fs.existsSync(dir)) return results;

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

      const entryPath = path.join(dir, entry.name);
      const skillMdPath = path.join(entryPath, 'SKILL.md');

      if (fs.existsSync(skillMdPath)) {
        // This directory IS a skill (contains SKILL.md)
        results.push({ skillMdPath, dirPath: entryPath });
      } else {
        // This directory might be an organizational folder (personal/, external/, etc.)
        // Recurse one more level
        results.push(...this.findSkillFiles(entryPath));
      }
    }
    return results;
  }

  discoverSkills(): SkillDefinition[] {
    this.skillCache.clear();
    const skills: SkillDefinition[] = [];

    // 1. Scan built-in skills shipped with the app
    const builtinFiles = this.findSkillFiles(this.builtinSkillsDir);
    for (const { skillMdPath, dirPath } of builtinFiles) {
      try {
        const content = fs.readFileSync(skillMdPath, 'utf-8');
        const parsed = this.parseSkillMd(content);
        if (parsed) {
          const skill: SkillDefinition = {
            frontmatter: parsed.frontmatter,
            body: parsed.body,
            filePath: skillMdPath,
            dirPath,
            source: 'built-in',
          };
          skills.push(skill);
          this.skillCache.set(parsed.frontmatter.name, skill);
        }
      } catch {
        // Skip unreadable files
      }
    }

    // 2. Scan personal skills (~/.az-avatar/skills/)
    //    Personal skills override built-in skills with the same name
    const personalFiles = this.findSkillFiles(this.localSkillsDir);
    for (const { skillMdPath, dirPath } of personalFiles) {
      try {
        const content = fs.readFileSync(skillMdPath, 'utf-8');
        const parsed = this.parseSkillMd(content);
        if (parsed) {
          const skill: SkillDefinition = {
            frontmatter: parsed.frontmatter,
            body: parsed.body,
            filePath: skillMdPath,
            dirPath,
            source: 'personal',
          };
          // If a built-in skill has the same name, personal overrides it
          const existingIndex = skills.findIndex(s => s.frontmatter.name === parsed.frontmatter.name);
          if (existingIndex >= 0) {
            skills[existingIndex] = skill;
          } else {
            skills.push(skill);
          }
          this.skillCache.set(parsed.frontmatter.name, skill);
        }
      } catch {
        // Skip unreadable files
      }
    }

    // TODO: Phase 3 — discover enterprise skills from AI Gateway

    // 3. Scan marketplace plugins (~/.az-avatar/plugins/<name>/skills/ and /commands/)
    //    Marketplace skills do NOT override built-in or personal skills
    const pluginFiles = this.findSkillFiles(this.pluginsDir);
    for (const { skillMdPath, dirPath } of pluginFiles) {
      try {
        const content = fs.readFileSync(skillMdPath, 'utf-8');
        const parsed = this.parseSkillMd(content);
        if (parsed) {
          // Only add if no built-in/personal skill has the same name
          if (!this.skillCache.has(parsed.frontmatter.name)) {
            const skill: SkillDefinition = {
              frontmatter: parsed.frontmatter,
              body: parsed.body,
              filePath: skillMdPath,
              dirPath,
              source: 'marketplace',
            };
            skills.push(skill);
            this.skillCache.set(parsed.frontmatter.name, skill);
          }
        }
      } catch {
        // Skip unreadable files
      }
    }

    // TODO: Phase 4 — discover enterprise skills from AI Gateway

    return skills;
  }

  // ─── Catalog (names + descriptions only, for system prompt) ─────────────

  getCatalog(): SkillCatalogEntry[] {
    const skills = this.discoverSkills();
    return skills.map(s => ({
      name: s.frontmatter.name,
      description: s.frontmatter.description,
      source: s.source,
      tags: s.frontmatter.tags,
    }));
  }

  // ─── Get catalog as XML for system prompt injection ─────────────────────

  getCatalogXml(): string {
    const catalog = this.getCatalog();
    if (catalog.length === 0) return '';

    let xml = '<available_skills>\n';
    for (const entry of catalog) {
      xml += `  <skill name="${this.escapeXml(entry.name)}" source="${entry.source}">\n`;
      xml += `    <description>${this.escapeXml(entry.description)}</description>\n`;
      if (entry.tags && entry.tags.length > 0) {
        xml += `    <tags>${entry.tags.join(', ')}</tags>\n`;
      }
      xml += `  </skill>\n`;
    }
    xml += '</available_skills>';
    return xml;
  }

  // ─── Compact catalog for system prompt (progressive disclosure) ──────────

  /**
   * Returns a compact skills catalog for the system prompt.
   * Includes name, source, and full description (needed for routing/triggering).
   * Uses a compact XML format — no tags (available via skill_list).
   * 
   * Progressive disclosure levels:
   *   Level 0 (system prompt): name + description (this method) — routing logic
   *   Level 1 (skill_list):    + tags, source details
   *   Level 2 (skill_activate): full body instructions + resources
   */
  getCompactCatalog(): string {
    const catalog = this.getCatalog();
    if (catalog.length === 0) return '';

    let xml = '<available_skills>\n';
    for (const entry of catalog) {
      xml += `  <skill name="${this.escapeXml(entry.name)}" source="${entry.source}">\n`;
      xml += `    <description>${this.escapeXml(entry.description)}</description>\n`;
      xml += `  </skill>\n`;
    }
    xml += '</available_skills>';
    return xml;
  }


  private escapeXml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ─── Activation (returns full instructions) ─────────────────────────────

  activateSkill(name: string): { instructions: string; resources: string[] } | null {
    // Re-discover to ensure fresh
    if (!this.skillCache.has(name)) {
      this.discoverSkills();
    }

    const skill = this.skillCache.get(name);
    if (!skill) return null;

    this.activeSkills.add(name);

    return {
      instructions: skill.body,
      resources: skill.frontmatter.resources || [],
    };
  }

  // ─── Deactivation ──────────────────────────────────────────────────────

  deactivateSkill(name: string): boolean {
    return this.activeSkills.delete(name);
  }

  getActiveSkills(): string[] {
    return Array.from(this.activeSkills);
  }

  // ─── Read a resource file from a skill's directory ──────────────────────

  readResource(skillName: string, resourcePath: string): string | null {
    if (!this.skillCache.has(skillName)) {
      this.discoverSkills();
    }

    const skill = this.skillCache.get(skillName);
    if (!skill) return null;

    // Security: prevent path traversal
    const resolved = path.resolve(skill.dirPath, resourcePath);
    if (!resolved.startsWith(skill.dirPath)) {
      return null; // Path traversal attempt
    }

    if (!fs.existsSync(resolved)) return null;

    try {
      return fs.readFileSync(resolved, 'utf-8');
    } catch {
      return null;
    }
  }

  // ─── CRUD: Create ──────────────────────────────────────────────────────

  createSkill(name: string, frontmatter: Partial<SkillFrontmatter>, body: string): string {
    const dirName = this.slugify(name);
    const dirPath = path.join(this.localSkillsDir, dirName);

    if (fs.existsSync(dirPath)) {
      throw new Error(`Skill directory "${dirName}" already exists`);
    }

    fs.mkdirSync(dirPath, { recursive: true });

    const fm: SkillFrontmatter = {
      name,
      description: frontmatter.description || '',
      version: frontmatter.version || '1.0.0',
      author: frontmatter.author || 'User',
      tags: frontmatter.tags || [],
      tools: frontmatter.tools || [],
      resources: frontmatter.resources || [],
    };

    const content = this.serializeSkillMd(fm, body);
    const filePath = path.join(dirPath, 'SKILL.md');
    fs.writeFileSync(filePath, content, 'utf-8');

    // Refresh cache
    this.discoverSkills();

    return filePath;
  }

  // ─── CRUD: Update ──────────────────────────────────────────────────────

  updateSkill(name: string, frontmatter: Partial<SkillFrontmatter>, body: string): string {
    if (!this.skillCache.has(name)) {
      this.discoverSkills();
    }

    const skill = this.skillCache.get(name);
    if (!skill) {
      throw new Error(`Skill "${name}" not found`);
    }

    if (skill.source !== 'personal') {
      throw new Error(`Cannot modify ${skill.source} skill "${name}"`);
    }

    const fm: SkillFrontmatter = {
      ...skill.frontmatter,
      ...frontmatter,
      name, // name can't change
    };

    const content = this.serializeSkillMd(fm, body);
    fs.writeFileSync(skill.filePath, content, 'utf-8');

    // Refresh cache
    this.discoverSkills();

    return skill.filePath;
  }

  // ─── CRUD: Delete ──────────────────────────────────────────────────────

  deleteSkill(name: string): boolean {
    if (!this.skillCache.has(name)) {
      this.discoverSkills();
    }

    const skill = this.skillCache.get(name);
    if (!skill) return false;

    if (skill.source !== 'personal') {
      throw new Error(`Cannot delete ${skill.source} skill "${name}"`);
    }

    // Remove directory recursively
    fs.rmSync(skill.dirPath, { recursive: true, force: true });
    this.skillCache.delete(name);
    this.activeSkills.delete(name);

    return true;
  }

  // ─── CRUD: Get single skill ────────────────────────────────────────────

  getSkill(name: string): SkillDefinition | null {
    if (!this.skillCache.has(name)) {
      this.discoverSkills();
    }
    return this.skillCache.get(name) || null;
  }

  // ─── Get all skills ────────────────────────────────────────────────────

  getAllSkills(): SkillDefinition[] {
    return this.discoverSkills();
  }

  // ─── Serialize SKILL.md ────────────────────────────────────────────────

  private serializeSkillMd(frontmatter: SkillFrontmatter, body: string): string {
    const fmObj: Record<string, unknown> = {
      name: frontmatter.name,
      version: frontmatter.version || '1.0.0',
      description: frontmatter.description,
    };
    if (frontmatter.author) fmObj.author = frontmatter.author;
    if (frontmatter.tags && frontmatter.tags.length > 0) fmObj.tags = frontmatter.tags;
    if (frontmatter.tools && frontmatter.tools.length > 0) fmObj.tools = frontmatter.tools;
    if (frontmatter.resources && frontmatter.resources.length > 0) fmObj.resources = frontmatter.resources;

    const fmStr = yaml.stringify(fmObj).trim();
    return `---\n${fmStr}\n---\n\n${body}\n`;
  }

  private slugify(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  // ─── Skills directory path (for UI) ────────────────────────────────────

  getSkillsDir(): string {
    return this.localSkillsDir;
  }

  // ─── Raw content access (for UI editing) ──────────────────────────────

  getRawSkillContent(name: string): string | null {
    if (!this.skillCache.has(name)) {
      this.discoverSkills();
    }

    const skill = this.skillCache.get(name);
    if (!skill) return null;

    try {
      return fs.readFileSync(skill.filePath, 'utf-8');
    } catch {
      return null;
    }
  }

  saveRawSkillContent(name: string, content: string): string {
    if (!this.skillCache.has(name)) {
      this.discoverSkills();
    }

    const skill = this.skillCache.get(name);
    if (!skill) {
      throw new Error(`Skill "${name}" not found`);
    }

    if (skill.source !== 'personal') {
      throw new Error(`Cannot modify ${skill.source} skill "${name}"`);
    }

    // Validate that the content is parseable
    const parsed = this.parseSkillMd(content);
    if (!parsed) {
      throw new Error('Invalid SKILL.md format: must have YAML frontmatter with name and description');
    }

    fs.writeFileSync(skill.filePath, content, 'utf-8');

    // Refresh cache
    this.discoverSkills();

    return skill.filePath;
  }
}
