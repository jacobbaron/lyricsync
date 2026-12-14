// A clip's frame as a cover image. Thumbnails are served by
// /api/clips/[id]/thumbnail (signed redirect, cached per clip).

export function Cover({
  clipId,
  className = "",
  alt = "",
  position,
}: {
  clipId: string | null | undefined;
  className?: string;
  alt?: string;
  position?: string;
}) {
  if (!clipId) return <span aria-hidden="true" className={`block bg-mist ${className}`} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/api/clips/${clipId}/thumbnail`}
      alt={alt}
      loading="lazy"
      className={`bg-mist object-cover ${className}`}
      style={position ? { objectPosition: position } : undefined}
    />
  );
}
