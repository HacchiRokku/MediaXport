const SOURCE_URL = import.meta.env.VITE_SOURCE_URL as string | undefined;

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
          <a className="hover:text-white" href="#privacy">Privacy</a>
          <a className="hidden hover:text-white sm:inline" href={SOURCE_URL ? `${SOURCE_URL}/blob/master/LICENSES.md` : '#licenses'}>Licenses</a>
          <a
            className="hidden hover:text-white sm:inline"
            href={SOURCE_URL ?? '#source'}
            title="Site source code (AGPL-3.0)"
          >
            Source ↗
          </a>
        </nav>
      </div>
    </header>
  );
}
