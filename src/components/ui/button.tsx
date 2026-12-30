import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { SwapLabel } from "@/components/ui/swap-label";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium ring-offset-background transition duration-fast active:scale-[var(--button-press)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 disabled:[--button-press:1] aria-disabled:[--button-press:1] aria-[haspopup=menu]:[--button-press:1] [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90 shadow-warm hover:shadow-elevated hover:translate-y-[var(--button-lift)]",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border-[length:var(--outline-width)] border-outline bg-outline-surface text-outline-foreground hover:bg-outline-hover hover:text-outline-hover-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80 shadow-soft",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "[--button-press:1] text-primary underline-offset-4 hover:underline",
        // Tabs and filters. Forest marks the current choice, so terracotta is
        // left for the one action on the screen.
        segment: "bg-transparent text-muted-foreground hover:bg-card hover:text-foreground",
        segmentActive: "bg-selected text-selected-foreground",
        // Hero variants
        hero: "bg-gradient-warm text-primary-foreground font-semibold shadow-warm hover:shadow-elevated hover:-translate-y-1",
        heroOutline: "border-2 border-cream-light bg-transparent text-cream-light hover:bg-cream-light/10 backdrop-blur-sm font-semibold",
        // Sage variant
        sage: "bg-sage text-charcoal hover:bg-sage-dark shadow-soft hover:shadow-warm hover:-translate-y-0.5",
      },
      size: {
        default: "h-11 px-5 py-2.5",
        sm: "h-[var(--control-h-sm)] rounded-md px-4",
        lg: "h-13 rounded-xl px-8 py-3 text-base",
        xl: "h-14 rounded-xl px-10 py-4 text-lg",
        icon: "h-[var(--control-h)] w-[var(--control-h)]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** The action is running. Turns the button off until it finishes. Ignored with `asChild`. */
  pending?: boolean;
  /** Replaces the label while `pending`, without changing the button's size. */
  pendingLabel?: string;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, pending = false, pendingLabel, disabled, children, ...props }, ref) => {
    const classes = cn(buttonVariants({ variant, size, className }));
    if (asChild) {
      return <Slot className={classes} ref={ref} {...{ disabled }} {...props}>{children}</Slot>;
    }
    return (
      <button className={classes} ref={ref} disabled={disabled || pending} aria-busy={pending || undefined} {...props}>
        {pendingLabel === undefined ? children : (
          <SwapLabel current={pending ? "pending" : "ready"} labels={{ ready: children, pending: pendingLabel }} />
        )}
      </button>
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
