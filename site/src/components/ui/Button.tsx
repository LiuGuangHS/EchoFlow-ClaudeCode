import type { ComponentPropsWithRef } from 'react'
import './button.css'

type Appearance = {
  variant?: 'solid' | 'soft'
  size?: 'regular' | 'small'
}

type ButtonProps = ComponentPropsWithRef<'button'>
type LinkProps = ComponentPropsWithRef<'a'>

export function Button({ variant = 'solid', size = 'regular', className = '', type = 'button', ...props }: ButtonProps & Appearance) {
  return <button type={type} className={`ui-button ${className}`} data-variant={variant} data-size={size} {...props} />
}

export function ButtonLink({ variant = 'solid', size = 'regular', className = '', ...props }: LinkProps & Appearance) {
  return <a className={`ui-button ${className}`} data-variant={variant} data-size={size} {...props} />
}

export function IconButton({ className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`ui-icon-button ${className}`} {...props} />
}
