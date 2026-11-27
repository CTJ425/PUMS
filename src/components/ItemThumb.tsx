import { useEffect, useState } from "react";
import { Package } from "lucide-react";

interface ItemThumbProps {
  src: string;
  alt: string;
  sizeClass?: string;
}

/** Bordered pixel-art item plate with clean fallback when upstream icons fail or throttle. */
export function ItemThumb({ src, alt, sizeClass = "h-12 w-12" }: ItemThumbProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div
      className={`flex ${sizeClass} shrink-0 items-center justify-center rounded-lg border p-1.5`}
      style={{
        borderColor: "var(--border)",
        backgroundColor: "var(--bg-canvas)",
      }}
    >
      {failed || !src ? (
        <Package
          size={18}
          aria-hidden="true"
          style={{ color: "var(--text-secondary)" }}
        />
      ) : (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      )}
    </div>
  );
}
