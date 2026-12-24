export function Header() {
  return (
    <header className="sticky top-0 z-10 border-b border-zinc-600 bg-black">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <a href="#top" className="font-bold tracking-tight text-white">
          MediaXport
        </a>
        <nav className="flex items-center gap-3 text-[11px] uppercase tracking-[0.18em] text-zinc-300 sm:gap-6">
          <a className="hover:text-white" href="#tools">Tools</a>
          <a className="hover:text-white" href="#convert">Convert</a>
          <a className="hidden hover:text-white sm:inline" href="#privacy">Privacy</a>
          <a
            href="mailto:hcrk.dev@gmail.com"
            className="border border-zinc-700 px-2.5 py-1.5 hover:border-white hover:text-white"
          >
            Need help
          </a>
        </nav>
      </div>
    </header>
  );
}
