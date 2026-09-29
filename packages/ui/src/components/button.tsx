import * as React from 'react';

export function Button({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'gold' }) {
  return (
    <button
      className={`inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 h-10 px-4 py-2 bg-yellow-600 text-black hover:bg-yellow-500 ${className ?? ''}`}
      {...props}
    />
  );
}
Button.displayName = 'Button';