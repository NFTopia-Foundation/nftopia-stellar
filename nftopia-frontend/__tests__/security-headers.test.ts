/**
 * #825 — assert next.config.js headers include an enforced CSP and companions.
 */
describe("security headers (#825)", () => {
  it("exports CSP and related headers from next.config.js", async () => {
    // next.config is CJS
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const configModule = require("../next.config.js");
    const config = configModule.default ?? configModule;
    const entries = await config.headers();
    const headers = entries[0].headers as Array<{ key: string; value: string }>;
    const map = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(map["X-Frame-Options"]).toBe("DENY");
    expect(map["X-Content-Type-Options"]).toBe("nosniff");
    expect(map["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(map["Permissions-Policy"]).toMatch(/camera=\(\)/);
    expect(map["Strict-Transport-Security"]).toMatch(/max-age=/);

    const csp =
      map["Content-Security-Policy"] ||
      map["Content-Security-Policy-Report-Only"];
    expect(csp).toBeTruthy();
    expect(csp).toMatch(/default-src 'self'/);
    expect(csp).toMatch(/frame-ancestors 'none'/);
    // No blanket unsafe-inline for scripts
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });
});
