import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const promptTemplateSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  owner: z.string().min(1),
  description: z.string(),
  modelDefaults: z.object({
    temperature: z.number().min(0).max(2),
    maxTokens: z.number().int().positive(),
  }),
  systemPrompt: z.string().min(1),
  userTemplate: z.string().min(1),
});

const registrySchema = z.object({
  schemaVersion: z.string(),
  owner: z.string(),
  prompts: z.record(
    z.object({
      activeVersion: z.string(),
      rollbackVersion: z.string(),
      file: z.string(),
    }),
  ),
});

export type PromptTemplate = z.infer<typeof promptTemplateSchema>;

function resolvePromptsDir(): string {
  if (process.env.PROMPTS_DIR && existsSync(join(process.env.PROMPTS_DIR, 'registry.json'))) {
    return resolve(process.env.PROMPTS_DIR);
  }
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(dir, 'prompts');
    if (existsSync(join(candidate, 'registry.json'))) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../prompts');
}

const DEFAULT_PROMPTS_DIR = resolvePromptsDir();

export class PromptLoader {
  private readonly cache = new Map<string, PromptTemplate>();

  constructor(private readonly promptsDir: string = DEFAULT_PROMPTS_DIR) {}

  public loadPrompt(promptId: string): PromptTemplate {
    const cached = this.cache.get(promptId);
    if (cached) return cached;

    const registryRaw = JSON.parse(
      readFileSync(join(this.promptsDir, 'registry.json'), 'utf8'),
    );
    const registry = registrySchema.parse(registryRaw);
    const entry = registry.prompts[promptId];
    if (!entry) {
      throw new Error(`Prompt template "${promptId}" not registered in prompts/registry.json`);
    }

    const templateRaw = JSON.parse(
      readFileSync(join(this.promptsDir, entry.file), 'utf8'),
    );
    const template = promptTemplateSchema.parse(templateRaw);
    this.cache.set(promptId, template);
    return template;
  }

  public renderUserPrompt(template: PromptTemplate, variables: Record<string, string>): string {
    return template.userTemplate.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
      return variables[key] ?? '';
    });
  }
}
