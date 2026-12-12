/* A native <select> styled to match the vendored inputs; good enough for the
   few pickers the Question Library needs, without a radix dependency. */
import * as React from "react";

import { CONTROL_HOVER_TRANSITION } from "./motion.js";
import { cn } from "../../lib/utils";

const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  React.ComponentProps<"select">
>(({ className, children, ...props }, ref) => {
  return (
    <select
      ref={ref}
      className={cn(
        `h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm ${CONTROL_HOVER_TRANSITION} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50`,
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
});
NativeSelect.displayName = "NativeSelect";

export { NativeSelect };
