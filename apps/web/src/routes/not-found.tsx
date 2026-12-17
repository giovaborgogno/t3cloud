import { Link } from "@tanstack/react-router";

export function NotFound() {
  return (
    <div className="mx-auto grid max-w-sm gap-2 px-6 pt-32 text-center">
      <h1 className="text-[15px] font-semibold">Nothing here</h1>
      <p className="text-[13px] text-muted-foreground">That page does not exist.</p>
      <Link to="/environments" className="text-[13px] font-medium underline underline-offset-4">
        Go to environments
      </Link>
    </div>
  );
}
