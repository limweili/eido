import type { ModKind } from './model'

function glyph(kind: ModKind) {
  switch (kind) {
    case 'mixer':
      return <path d="M3.5 2.5V4M2 5.5h3M3.5 7v6.5 M8 2.5V9M6.5 10.5h3M8 12v1.5 M12.5 2.5V5M11 6.5h3M12.5 8v5.5" />
    case 'filter':
      return <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
    case 'slider':
      return (
        <>
          <path d="M2.5 8H7M11 8h2.5" />
          <circle cx="9" cy="8" r="2" />
        </>
      )
    case 'dial':
      return <path d="M4.29 11.71a5.25 5.25 0 1 1 7.42 0M8 8l2.5-2.5" />
    case 'count':
      return <path d="M2.5 8h3.5M9.5 8h4M11.5 6v4" />
    case 'switch':
      return (
        <>
          <rect x="2" y="4" width="12" height="8" rx="4" />
          <circle cx="10" cy="8" r="1.5" />
        </>
      )
    case 'pad':
      return (
        <>
          <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
          <circle cx="9.75" cy="6.25" r="1.5" />
        </>
      )
    case 'select':
      return (
        <>
          <path d="M2.5 5.25l1.25 1.25 2.5-2.75M8.5 5h5M8.5 11h4" />
          <circle cx="4.25" cy="11" r="1.5" />
        </>
      )
    case 'order':
      return <path d="M2.5 4h5M2.5 8h4.5M2.5 12h3.5M12 3.5v9M10.25 5.25L12 3.5l1.75 1.75M10.25 10.75L12 12.5l1.75-1.75" />
    case 'radar':
      return <polygon points="8,2.9 13.33,6.77 11.29,13.03 4.71,13.03 2.67,6.77" />
    case 'matrix':
      return (
        <>
          <rect x="2.25" y="2.25" width="4.25" height="4.25" rx="1" />
          <rect x="9.5" y="2.25" width="4.25" height="4.25" rx="1" />
          <rect x="2.25" y="9.5" width="4.25" height="4.25" rx="1" />
          <rect x="9.5" y="9.5" width="4.25" height="4.25" rx="1" />
        </>
      )
  }
  return kind satisfies never
}

export function ModKindIcon({ kind, className }: { kind: ModKind; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ? `mod-kind-icon ${className}` : 'mod-kind-icon'}
      data-mod-kind-icon={kind}
    >
      {glyph(kind)}
    </svg>
  )
}
