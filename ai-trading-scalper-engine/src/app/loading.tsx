// Lightweight streaming shell: zero blur, zero animation libraries, pure CSS.
// Paints instantly while the desk bundle streams in, improving perceived LCP.
export default function Loading() {
  return (
    <div className="min-h-screen bg-[#05070a] text-zinc-200" aria-busy="true" aria-label="Loading TALON">
      <div className="mx-auto max-w-[1720px] px-5 sm:px-7">
        <div className="flex h-[56px] items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-white/10" />
          <div className="h-4 w-28 rounded bg-white/10" />
          <div className="mx-auto h-8 w-64 rounded-lg bg-white/5" />
          <div className="h-6 w-20 rounded-full bg-white/10" />
        </div>
      </div>
      <div className="mx-auto max-w-[1720px] px-5 pb-24 sm:px-7">
        <div className="mt-4 h-[420px] rounded-[18px] border border-white/10 bg-white/[.03]" />
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-[76px] rounded-lg border border-white/10 bg-white/[.03]" />
          ))}
        </div>
      </div>
    </div>
  );
}
