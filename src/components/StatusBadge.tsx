import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { STATUS_BADGE_CLASS, STATUS_DOT_CLASS } from "@/lib/statusStyles"
import { STATUS_LABEL, type Status } from "../../convex/lib/stationRules"

interface StatusBadgeProps {
    /** The shown Status from `evaluateStation`, never the raw published `alert_level`. */
    status: Status;
    className?: string;
    showIcon?: boolean;
    size?: 'sm' | 'md' | 'lg';
}

const sizeClasses = {
    sm: "text-xs px-2 py-1 h-5",
    md: "text-sm px-2.5 py-1 h-6",
    lg: "text-base px-3 py-1.5 h-8"
};

const StatusBadge: React.FC<StatusBadgeProps> = ({
    status,
    className,
    showIcon = true,
    size = 'md'
}) => {
    return (
        <Badge
            className={cn(
                "font-medium transition-all duration-200 border-0",
                STATUS_BADGE_CLASS[status],
                sizeClasses[size],
                className
            )}
        >
            {showIcon && (
                <span
                    className={cn("w-2 h-2 rounded-full mr-1.5 flex-shrink-0", STATUS_DOT_CLASS[status])}
                    aria-hidden="true"
                />
            )}
            {STATUS_LABEL[status]}
        </Badge>
    );
}

export default StatusBadge;
