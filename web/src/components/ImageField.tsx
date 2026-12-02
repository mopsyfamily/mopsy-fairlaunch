"use client";

import { useEffect, useId, useState } from "react";
import { IMAGE_TYPES, type TokenImage } from "@/lib/links";
import { MAX_IMAGE_BYTES, sha256Hex } from "@/lib/image";

/**
 * Token image or GIF: pinned to IPFS through /api/upload; the launch records only its CID (content-addressed).
 * Optional. If uploads aren't set up on this site, it says so and the launch goes ahead without an image.
 */
export function ImageField({ value, onChange }: { value?: TokenImage; onChange: (v: TokenImage | undefined) => void }) {
  const id = useId();
  const [state, setState] = useState<{ busy?: boolean; error?: string; preview?: string }>({});
  useEffect(() => () => void (state.preview && URL.revokeObjectURL(state.preview)), [state.preview]);

  async function pick(file: File | undefined) {
    if (!file) return;
    if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return setState({ error: "Use a PNG, JPEG, GIF or WebP image." });
    if (file.size > MAX_IMAGE_BYTES) return setState({ error: "Images can be 1 MB at most." });
    const preview = URL.createObjectURL(file);
    setState({ busy: true, preview });
    try {
      // Hash here; the server hashes what it received and must agree, and the launch records it.
      const sha256 = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
      const body = new FormData();
      body.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body, headers: { "x-content-sha256": sha256 } });
      const j = (await r.json().catch(() => ({}))) as { cid?: string; mime?: string; sha256?: string; error?: string };
      if (!r.ok || !j.cid || !j.mime) return setState({ error: j.error ?? "Upload failed. Try again.", preview });
      if (j.sha256 !== sha256 || j.mime !== file.type) return setState({ error: "The pinned file doesn't match yours. Try again.", preview });
      onChange({ cid: j.cid, mime: j.mime, sha256 });
      setState({ preview });
    } catch {
      setState({ error: "Upload failed. Check your connection and try again.", preview });
    }
  }

  const src = state.preview;
  return (
    <div>
      <label htmlFor={id} className="label">
        Image or GIF <span className="font-normal normal-case tracking-normal text-text-3">optional</span>
      </label>
      <div className="mt-2 flex items-center gap-4">
        <div className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-2xl border border-line bg-white/[0.035]">
          {/* eslint-disable-next-line @next/next/no-img-element -- local preview or an IPFS gateway, not optimisable */}
          {src ? <img src={src} alt="Token image preview" className="h-full w-full object-cover" /> : <span className="text-[11px] text-text-3">None</span>}
        </div>
        <div className="min-w-0">
          <input
            id={id}
            type="file"
            accept={IMAGE_TYPES.join(",")}
            className="block w-full text-[13px] text-text-2 file:mr-3 file:h-11 file:rounded-full file:border file:border-line file:bg-white/[0.04] file:px-4 file:text-text sm:file:h-9"
            onChange={(e) => pick(e.target.files?.[0])}
            disabled={state.busy}
          />
          <p className={`mt-1.5 text-[12.5px] ${state.error ? "text-down" : "text-text-3"}`} role={state.error ? "alert" : undefined}>
            {state.busy
              ? "Pinning to IPFS…"
              : state.error
                ? state.error
                : value
                  ? `On IPFS: ${value.cid.slice(0, 10)}…${value.cid.slice(-6)}. Its CID and SHA-256 are recorded in the launch.`
                  : "PNG, JPEG, GIF or WebP, up to 1 MB. Pinned to IPFS; the launch records its CID and hash."}
          </p>
          {value && !state.busy && (
            <button type="button" className="mt-1 text-[12.5px] text-text-2 underline" onClick={() => (onChange(undefined), setState({}))}>
              Remove image
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
