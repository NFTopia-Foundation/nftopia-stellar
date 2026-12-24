import React from "react";
import { render, screen } from "@testing-library/react";
import RemoteImage from "../RemoteImage";
import { canOptimizeImage, getRemoteImagePatterns } from "@/lib/images/remote-image-hosts";

describe("canOptimizeImage", () => {
  it.each([
    ["https://ipfs.io/ipfs/bafybeigdyrzt/1.png", true],
    ["https://arweave.net/abc123", true],
    ["https://abc123.arweave.net/abc123", true],
    ["https://images.unsplash.com/photo-1", true],
    ["/images/fallbacks/nft-fallback.svg", true],
    ["https://ipfs.io/not-ipfs/1.png", false],
    ["https://evil.example/1.png", false],
    ["http://ipfs.io/ipfs/bafy/1.png", false],
    ["//evil.example/1.png", false],
    ["data:image/png;base64,AAAA", false],
    ["blob:http://localhost/123", false],
    ["not a url", false],
    ["", false],
  ])("%s -> %s", (src, expected) => {
    expect(canOptimizeImage(src)).toBe(expected);
  });
});

describe("getRemoteImagePatterns", () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it("uses configured gateways and extra hosts", () => {
    process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL = "https://gateway.pinata.cloud/ipfs/";
    process.env.NEXT_PUBLIC_IMAGE_REMOTE_HOSTS = "https://cdn.example.com, not-a-url";
    const patterns = getRemoteImagePatterns();
    expect(patterns).toContainEqual({
      protocol: "https",
      hostname: "gateway.pinata.cloud",
      pathname: "/ipfs/**",
    });
    expect(patterns).toContainEqual({ protocol: "https", hostname: "cdn.example.com", pathname: "/**" });
    expect(patterns).not.toContainEqual(expect.objectContaining({ hostname: "ipfs.io" }));
    expect(canOptimizeImage("https://gateway.pinata.cloud/ipfs/bafy")).toBe(true);
  });
});

describe("RemoteImage", () => {
  it("sends allowed hosts through the optimizer", () => {
    render(<RemoteImage src="https://ipfs.io/ipfs/bafy/1.png" alt="nft" width={40} height={40} />);
    expect(screen.getByAltText("nft").getAttribute("src")).toMatch(/^\/_next\/image\?url=/);
  });

  it("renders unknown hosts unoptimized instead of throwing", () => {
    render(<RemoteImage src="https://evil.example/1.png" alt="nft" width={40} height={40} />);
    expect(screen.getByAltText("nft")).toHaveAttribute("src", "https://evil.example/1.png");
  });
});
