import type { MetadataRoute } from "next";

const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000";
const apiBase =
  process.env.NEXT_PUBLIC_API_URL ||
  process.env.NEXT_PUBLIC_BACKEND_URL ||
  "";

const locales = ["en", "fr", "es", "de"] as const;

const staticRoutes: Array<{ path: string; priority: number; changeFrequency: MetadataRoute.Sitemap[0]["changeFrequency"] }> = [
  { path: "", priority: 1, changeFrequency: "daily" },
  { path: "/marketplace", priority: 0.9, changeFrequency: "weekly" },
  { path: "/marketplace/auctions", priority: 0.8, changeFrequency: "weekly" },
];

type DynamicEntry = {
  path: string;
  lastModified?: string | Date;
  priority?: number;
};

async function fetchJson(path: string): Promise<unknown[] | null> {
  if (!apiBase) return null;
  try {
    const res = await fetch(`${apiBase.replace(/\/$/, "")}${path}`, {
      next: { revalidate: 3600 },
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const body = await res.json();
    if (Array.isArray(body)) return body;
    if (Array.isArray(body?.data)) return body.data;
    if (Array.isArray(body?.items)) return body.items;
    return null;
  } catch {
    return null;
  }
}

/**
 * Public dynamic surfaces (#828). Falls back to static routes when the API is unreachable.
 */
async function loadDynamicEntries(): Promise<DynamicEntry[]> {
  const entries: DynamicEntry[] = [];

  const nfts = await fetchJson("/api/public/nfts?limit=500");
  if (nfts) {
    for (const item of nfts) {
      const id = (item as { id?: string; nftId?: string }).id || (item as { nftId?: string }).nftId;
      if (!id) continue;
      const updated =
        (item as { updatedAt?: string; lastModified?: string }).updatedAt ||
        (item as { lastModified?: string }).lastModified;
      entries.push({
        path: `/marketplace/${id}`,
        lastModified: updated,
        priority: 0.7,
      });
    }
  }

  const collections = await fetchJson("/api/public/collections?limit=500");
  if (collections) {
    for (const item of collections) {
      const id = (item as { id?: string }).id;
      if (!id) continue;
      const updated = (item as { updatedAt?: string }).updatedAt;
      entries.push({ path: `/collection/${id}`, lastModified: updated, priority: 0.6 });
    }
  }

  const auctions = await fetchJson("/api/public/auctions?limit=500");
  if (auctions) {
    for (const item of auctions) {
      const id = (item as { id?: string; auctionId?: string }).id || (item as { auctionId?: string }).auctionId;
      if (!id) continue;
      const updated = (item as { updatedAt?: string }).updatedAt;
      entries.push({
        path: `/marketplace/auction/${id}`,
        lastModified: updated,
        priority: 0.65,
      });
    }
  }

  const creators = await fetchJson("/api/public/creators?limit=500");
  if (creators) {
    for (const item of creators) {
      const id =
        (item as { username?: string; id?: string }).username ||
        (item as { id?: string }).id;
      if (!id) continue;
      const updated = (item as { updatedAt?: string }).updatedAt;
      entries.push({ path: `/creator/${id}`, lastModified: updated, priority: 0.5 });
    }
  }

  return entries;
}

function withAlternates(path: string, locale: string) {
  const languages: Record<string, string> = {};
  for (const l of locales) {
    languages[l] = `${baseUrl}/${l}${path}`;
  }
  languages["x-default"] = `${baseUrl}/en${path}`;
  return {
    languages,
  };
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const dynamic = await loadDynamicEntries();

  const staticEntries: MetadataRoute.Sitemap = locales.flatMap((locale) =>
    staticRoutes.map((route) => ({
      url: `${baseUrl}/${locale}${route.path}`,
      // Static shells change rarely — use a fixed build epoch rather than "now"
      lastModified: new Date(process.env.BUILD_TIME || "2026-01-01"),
      changeFrequency: route.changeFrequency,
      priority: route.priority,
      alternates: withAlternates(route.path, locale),
    })),
  );

  const dynamicEntries: MetadataRoute.Sitemap = locales.flatMap((locale) =>
    dynamic.map((entry) => ({
      url: `${baseUrl}/${locale}${entry.path}`,
      lastModified: entry.lastModified ? new Date(entry.lastModified) : new Date(process.env.BUILD_TIME || "2026-01-01"),
      changeFrequency: "weekly" as const,
      priority: entry.priority ?? 0.5,
      alternates: withAlternates(entry.path, locale),
    })),
  );

  return [...staticEntries, ...dynamicEntries];
}
