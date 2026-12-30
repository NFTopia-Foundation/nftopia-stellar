import {
  setAccessToken,
  getAccessToken,
  clearTokens,
  clearLegacyTokenStorage,
} from "../lib/auth/tokens";

describe("auth tokens (#824)", () => {
  beforeEach(() => {
    clearTokens();
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("access_token", "legacy");
      localStorage.setItem("auth_token", "legacy");
      localStorage.setItem("refresh_token", "legacy");
    }
  });

  it("keeps access token in memory only", () => {
    setAccessToken("abc");
    expect(getAccessToken()).toBe("abc");
    expect(localStorage.getItem("access_token")).toBeNull();
    expect(localStorage.getItem("auth_token")).toBeNull();
    expect(localStorage.getItem("refresh_token")).toBeNull();
  });

  it("clears legacy storage keys", () => {
    clearLegacyTokenStorage();
    expect(localStorage.getItem("access_token")).toBeNull();
  });
});
