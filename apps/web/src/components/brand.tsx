export const BRAND_PATH = "M24 86A23 23 0 0 1 20 40A31 31 0 0 1 81 43A22 22 0 0 1 77 86ZM23 44L38 57 23 69 32 77 55 57 32 36ZM55 66H77V76H55Z";

export function BrandMark({ className = "size-5" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden="true">
      <rect width="20" height="20" rx="5" className="fill-foreground" />
      <path
        transform="translate(2.5 2.2) scale(.15)"
        fillRule="evenodd"
        className="fill-background"
        d={BRAND_PATH}
      />
    </svg>
  );
}
