"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { fetchVerifiedImage } from "@/lib/image";
import type { TokenImage } from "@/lib/links";

/**
 * A launch's image, shown only after its bytes are checked against the SHA-256 recorded in the launch transaction
 * (size, type and hash). Whatever the gateway serves, nothing unverified reaches the page.
 */
export function VerifiedImage({ image, alt, className }: { image: TokenImage; alt: string; className?: string }) {
  const q = useQuery({
    queryKey: ["ipfs-image", image.cid, image.sha256],
    staleTime: Infinity,
    retry: 1,
    queryFn: () => fetchVerifiedImage(image),
  });
  const url = useMemo(() => (q.data ? URL.createObjectURL(q.data) : undefined), [q.data]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (q.isError) {
    return (
      <span className="text-[12px] text-down" role="status">
        Image failed verification
      </span>
    );
  }
  if (!url) return <span className={`${className ?? ""} inline-block animate-pulse bg-white/[0.05]`} aria-hidden />;
  // eslint-disable-next-line @next/next/no-img-element -- a verified local blob, not optimisable
  return <img src={url} alt={alt} title="Verified against the hash recorded at launch" className={className} />;
}
