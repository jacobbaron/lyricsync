// Shown the moment you tap a link, while the next page renders on the server
// (and prefetched with the link, so it appears with no wait at all).
export default function Loading() {
  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-5 px-4 pt-6 md:max-w-5xl md:pt-8" aria-busy="true" aria-label="Loading">
      <span className="skeleton h-10 w-48 rounded-lg" />
      <span className="skeleton h-4 w-64 rounded" />
      <div className="grid grid-cols-2 gap-x-3 gap-y-5 pt-2 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <span className="skeleton aspect-[3/4] w-full rounded-[18px]" />
            <span className="skeleton h-3.5 w-3/4 rounded" />
            <span className="skeleton h-3 w-1/2 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}
