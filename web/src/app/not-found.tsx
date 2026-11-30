import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-[80svh] flex-col justify-center pt-32">
      <p className="label">Not found</p>
      <h1 className="display mt-5 text-[clamp(56px,9vw,140px)]">
        Nothing is cast <em className="text-copper-hi">here.</em>
      </h1>
      <p className="mt-6 max-w-[48ch] text-text-2">The page you asked for does not exist.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/" className="btn btn-primary">
          Front page
        </Link>
        <Link href="/explore" className="btn btn-ghost">
          Explore launches
        </Link>
      </div>
    </div>
  );
}
