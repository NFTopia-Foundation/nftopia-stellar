import NextImage, { type ImageProps } from "next/image";
import { canOptimizeImage } from "@/lib/images/remote-image-hosts";

export type RemoteImageProps = Omit<ImageProps, "src"> & { src: string };

/**
 * next/image for URLs that come from data (NFT metadata, user avatars,
 * uploads). Allowed hosts (see lib/images/remote-image-hosts.js) go through
 * the optimizer. Anything else is rendered `unoptimized` instead of crashing
 * in development or returning 400 from the optimizer in production.
 */
export default function RemoteImage({ src, unoptimized, ...rest }: RemoteImageProps) {
  return <NextImage src={src} unoptimized={unoptimized ?? !canOptimizeImage(src)} {...rest} />;
}
