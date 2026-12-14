import { BackButton } from "./BackButton";

// Shared page heading for the redesign: optional back link, a serif title,
// an optional one-line subtitle, and room for actions on the right.

export function BackLink({ href, label = "Back" }: { href: string; label?: string }) {
  return (
    <BackButton
      fallback={href}
      label={label}
      className="-ml-2 inline-flex h-11 w-11 items-center justify-center rounded-full text-ink hover:bg-mist"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
    </BackButton>
  );
}

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  back,
  actions,
  wide = false,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  eyebrow?: React.ReactNode;
  back?: string;
  actions?: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <header className={`mx-auto w-full px-4 pt-6 pb-2 md:pt-8 ${wide ? "max-w-6xl" : "max-w-lg"}`}>
      {(back || actions) && (
        <div className="mb-2 flex min-h-11 items-center justify-between">
          {back ? (
            <BackLink href={back} />
          ) : eyebrow ? (
            <span className="font-serif text-2xl leading-none text-ink">{eyebrow}</span>
          ) : (
            <span />
          )}
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      {eyebrow && (back || !actions) && <div className="text-sm text-muted">{eyebrow}</div>}
      <h1 className="font-serif text-[40px] leading-[1.02] tracking-[-0.01em] text-ink break-words">{title}</h1>
      {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
    </header>
  );
}
