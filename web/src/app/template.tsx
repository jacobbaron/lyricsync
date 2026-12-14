// Re-mounts on every navigation, so each page arrives with a short fade-up
// (mobile redesign, phase 6). The tab bar lives in the layout and stays put.
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="animate-page flex flex-1 flex-col">{children}</div>;
}
