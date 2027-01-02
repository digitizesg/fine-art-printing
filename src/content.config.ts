import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

const articles = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/articles" }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date(),
    slug: z.string().optional(),
    excerpt: z.string().optional(),
    hero: z.string().optional(),
    /** Drafts are not built: no page, not listed, not in the sitemap. */
    draft: z.boolean().optional(),
  }),
});

export const collections = { articles };
