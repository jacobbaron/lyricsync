// The clip player's dark frame, shown instantly while the clip loads.
export default function Loading() {
  return (
    <main className="dark flex min-h-[100svh] flex-col bg-[#0b0b0b]" aria-busy="true" aria-label="Loading clip">
      <div className="h-[62svh] min-h-[320px] w-full animate-pulse bg-white/5" />
      <div className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pt-5">
        <span className="h-1 w-full rounded-full bg-white/15" />
        <span className="h-4 w-2/3 rounded bg-white/10" />
        <span className="h-3 w-full rounded bg-white/10" />
        <span className="h-3 w-4/5 rounded bg-white/10" />
      </div>
    </main>
  );
}
