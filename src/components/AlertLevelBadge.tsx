import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { STATUS_LABEL, type Status } from "../../convex/lib/stationRules"

interface AlertLevelBadgeProps {
    /** The shown Status from `evaluateStation`, never the raw published `alert_level`. */
    status: Status;
    className?: string;
    showIcon?: boolean;
    size?: 'sm' | 'md' | 'lg';
}

const STYLE: Record<Status, { dotColor: string; className: string }> = {
    Unknown: {
        dotColor: "bg-muted-foreground/50",
        className: "bg-muted text-muted-foreground",
    },
    Normal: {
        dotColor: "bg-normal",
        className: "bg-normal text-normal-foreground hover:bg-normal/80",
    },
    Alert: {
        dotColor: "bg-alert",
        className: "bg-alert text-alert-foreground hover:bg-alert/80",
    },
    Warning: {
        dotColor: "bg-warning",
        className: "bg-warning text-warning-foreground hover:bg-warning/80",
    },
    Danger: {
        dotColor: "bg-danger",
        className: "bg-danger text-danger-foreground hover:bg-danger/80",
    },
};

const sizeClasses = {
    sm: "text-xs px-2 py-1 h-5",
    md: "text-sm px-2.5 py-1 h-6",
    lg: "text-base px-3 py-1.5 h-8"
};

const AlertLevelBadge: React.FC<AlertLevelBadgeProps> = ({
    status,
    className,
    showIcon = true,
    size = 'md'
}) => {
    const style = STYLE[status];

    return (
        <Badge
            className={cn(
                "font-medium transition-all duration-200 border-0",
                style.className,
                sizeClasses[size],
                className
            )}
        >
            {showIcon && (
                <span
                    className={cn("w-2 h-2 rounded-full mr-1.5 flex-shrink-0", style.dotColor)}
                    aria-hidden="true"
                />
            )}
            {STATUS_LABEL[status]}
        </Badge>
    );
}

export default AlertLevelBadge;
