import { createElement, type SVGProps } from 'react'
import type { IconNode } from 'lucide'
import { MorphIcon } from 'morphicons/react'

export interface StaticLucideIconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  icon: IconNode
  size?: number
  strokeWidth?: number
  label?: string
}

export function StaticLucideIcon({
  icon,
  size = 18,
  strokeWidth = 1.85,
  label,
  className,
  ...rest
}: StaticLucideIconProps): React.JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      {...rest}
    >
      {label ? <title>{label}</title> : null}
      {icon.map(([tag, attrs], index) =>
        createElement(tag, {
          ...attrs,
          key: `${tag}-${index}`
        })
      )}
    </svg>
  )
}

export interface AppMorphIconProps {
  icon: IconNode
  size?: number
  strokeWidth?: number
  className?: string
  label?: string
}

export function AppMorphIcon({
  icon,
  size = 18,
  strokeWidth = 1.85,
  className,
  label
}: AppMorphIconProps): React.JSX.Element {
  return (
    <MorphIcon
      icon={icon}
      size={size}
      strokeWidth={strokeWidth}
      reducedMotion="user"
      className={className}
      label={label}
    />
  )
}
