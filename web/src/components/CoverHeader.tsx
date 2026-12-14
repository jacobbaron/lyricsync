import { BackButton } from "./BackButton";
import { Cover } from "./Cover";

// Full-bleed cover image at the top of a session or project page, with round
// back / action buttons floating over it.

export function CoverHeader({
  clipId,
  back,
  actions,
}: {
  clipId: string | null | undefined;
  back: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="relative h-[300px] w-full md:mx-auto md:mt-4 md:h-[360px] md:max-w-5xl md:overflow-hidden md:rounded-[22px]">
      <Cover clipId={clipId} className="absolute inset-0 h-full w-full" position="50% 30%" />
      <div className="absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] flex justify-between">
        <BackButton
          fallback={back}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-ink backdrop-blur"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </BackButton>
        {actions}
      </div>
    </div>
  );
}
