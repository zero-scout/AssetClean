import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "ai";
export type ControlSize = "sm" | "md" | "lg";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ControlSize;
  loading?: boolean;
};

function buttonClass(variant: ButtonVariant, size: ControlSize, className = "") {
  return ["ui-button", `ui-button--${variant}`, `ui-button--${size}`, className].filter(Boolean).join(" ");
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading = false, disabled, className, children, ...props },
  ref,
) {
  return (
    <button
      type="button"
      {...props}
      ref={ref}
      className={buttonClass(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading && <span className="ui-spinner" aria-hidden="true" />}
      {children}
    </button>
  );
});

export function IconButton({ children, className, ...props }: ButtonProps & { children: ReactNode; "aria-label": string }) {
  const { variant = "ghost", size = "md", ...buttonProps } = props;
  return (
    <Button {...buttonProps} variant={variant} size={size} className={`ui-icon-button ${className ?? ""}`}>
      {children}
    </Button>
  );
}
