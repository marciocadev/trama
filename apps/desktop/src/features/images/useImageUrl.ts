import { useEffect, useState } from "react";

/** An address for `<img>`, for as long as the component is on screen. */
export function useImageUrl(image: Blob): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(image);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [image]);
  return url;
}
