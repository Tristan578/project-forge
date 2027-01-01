import { z } from 'zod';

/**
 * Frontmatter schema for the docs content tree. It has to accept TWO shapes,
 * both machine-emitted, that share no required key:
 *
 *  - `content/index.mdx` and `content/api/index.mdx` carry only `title`.
 *  - generated `content/mcp/*.mdx` from `scripts/generate-mcp-docs.ts` carry
 *    `commandName` / `category` / `visibility` / `description` and NO `title`.
 *
 * fumadocs' built-in `frontmatterSchema` requires `title`, so it would reject
 * every command page. Derive a nonblank title from either explicit `title`
 * or `commandName` rather than demanding both, and reject missing title
 * identity instead of generating an empty label. This is the foundation for
 * the later sidebar and heading consumer (#9061), not a reachable route.
 */
export const docsSchema = z
  .object({
    title: z.string().optional(),
    commandName: z.string().optional(),
    category: z.string().optional(),
    visibility: z.string().optional(),
    description: z.string().optional(),
    lastUpdated: z.string().optional(),
    lastUpdatedBy: z.string().optional(),
  })
  .transform((data, ctx) => {
    const title = data.title?.trim() || data.commandName?.trim();
    if (!title) {
      ctx.addIssue({ code: 'custom', path: ['title'], message: 'Docs frontmatter needs a nonblank title or commandName' });
      return z.NEVER;
    }
    return { ...data, title };
  });
