import { useEffect, useRef } from 'react';

/** Hidden on screen; the print stylesheet shows only these pages. */
export function PrintSheets({ urls }: { urls: string[] }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const images = Array.from(ref.current?.querySelectorAll('img') ?? []);
    void Promise.all(images.map((img) => img.decode())).then(() => {
      if (!cancelled) window.print();
    });
    return () => {
      cancelled = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [urls]);

  return (
    <div ref={ref} className="print-sheets" aria-hidden="true">
      {urls.map((url) => (
        <img key={url} src={url} alt="" />
      ))}
    </div>
  );
}
