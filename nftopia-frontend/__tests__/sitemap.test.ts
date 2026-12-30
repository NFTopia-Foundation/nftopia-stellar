/**
 * #828 — sitemap includes static routes and degrades without API.
 */
import sitemap from "../app/sitemap";

describe("sitemap (#828)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("always includes static locale routes", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("offline")) as typeof fetch;
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.endsWith("/en"))).toBe(true);
    expect(urls.some((u) => u.includes("/en/marketplace"))).toBe(true);
    expect(urls.some((u) => u.includes("/fr/marketplace/auctions"))).toBe(true);
  });

  it("adds dynamic NFT routes when API responds", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/nfts")) {
        return {
          ok: true,
          json: async () => [{ id: "nft-1", updatedAt: "2026-06-01T00:00:00Z" }],
        } as Response;
      }
      return { ok: true, json: async () => [] } as Response;
    }) as typeof fetch;

    const entries = await sitemap();
    expect(entries.some((e) => e.url.includes("/marketplace/nft-1"))).toBe(true);
    const nft = entries.find((e) => e.url.includes("/marketplace/nft-1"));
    expect(nft?.lastModified).toBeInstanceOf(Date);
    expect(nft?.alternates?.languages?.en).toMatch(/\/en\/marketplace\/nft-1/);
  });
});
