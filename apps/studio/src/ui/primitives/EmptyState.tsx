import { Icon, type IconName } from "../Icon";
import { Button, type ButtonVariant } from "./Button";

export function EmptyState({
  icon,
  message,
  actionLabel,
  onAction,
  actionVariant = "primary",
}: {
  icon: IconName;
  message: string;
  actionLabel: string;
  onAction: () => void;
  actionVariant?: ButtonVariant;
}) {
  return (
    <div className="ui-empty-state">
      <Icon name={icon} size={24} />
      <p>{message}</p>
      <Button variant={actionVariant} onClick={onAction}>{actionLabel}</Button>
    </div>
  );
}
