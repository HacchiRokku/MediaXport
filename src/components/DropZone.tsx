import { useRef, useState } from 'react';

interface Props {
  accept: string;
  label: string;
  onFiles: (files: File[]) => void;
}

export function DropZone({ accept, label, onFiles }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const open = () => inputRef.current?.click();

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      }}
      className={`tech-corners cursor-pointer border border-dashed px-4 py-10 text-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#06A77D] ${
        dragOver ? 'border-[#06A77D] bg-zinc-900' : 'border-zinc-700 bg-zinc-950 hover:border-zinc-500'
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept || undefined}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <p className="flex items-center justify-center gap-2.5 text-lg text-white">
        <span className="h-2 w-2 shrink-0 bg-[#06A77D]" aria-hidden="true" />
        {label}
      </p>
      <p className="mt-2 text-sm text-zinc-300">
        Drag &amp; drop, click to browse, or paste (Ctrl/Cmd+V) — files stay on this device.
      </p>
    </div>
  );
}
