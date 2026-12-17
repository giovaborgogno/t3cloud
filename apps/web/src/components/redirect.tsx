import { useEffect } from "react";

export function RedirectTo({ href }: { readonly href: string }) {
  useEffect(() => {
    window.location.replace(href);
  }, [href]);
  return null;
}
