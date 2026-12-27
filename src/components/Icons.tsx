import type { ReactNode } from 'react';

interface IconProps {
  size?: number;
}

function Svg({ size = 15, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const IconOpen = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2 4.5V12.5H14V6H8.2L6.8 4.5H2Z" />
  </Svg>
);

export const IconSave = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 2.5H11.5L13.5 4.5V13.5H3V2.5Z" />
    <path d="M5.5 2.5V6H10.5V2.5" />
    <path d="M5.5 13.5V9.5H10.5V13.5" />
  </Svg>
);

export const IconPrint = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.5 6V2.5H11.5V6" />
    <path d="M4.5 11.5H2.5V6H13.5V11.5H11.5" />
    <path d="M4.5 9.5H11.5V13.5H4.5V9.5Z" />
  </Svg>
);

export const IconSelect = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 2.5L12.5 8.5L8.2 9.4L6.2 13.2L3.5 2.5Z" />
  </Svg>
);

export const IconText = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 3.5H13" />
    <path d="M8 3.5V13" />
    <path d="M5.5 13H10.5" />
  </Svg>
);

export const IconSquare = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="3.5" width="11" height="9" />
  </Svg>
);

export const IconLine = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 12.5L13 3.5" />
  </Svg>
);

export const IconArrow = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 12.5L12.5 3.5" />
    <path d="M7.5 3.5H12.5V8.5" />
  </Svg>
);

export const IconImage = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="3" width="11" height="10" rx="1" />
    <circle cx="6" cy="6.5" r="1" />
    <path d="M3.5 11.5L6.5 8.5L9 11L10.8 9.2L13 11.5" />
  </Svg>
);

export const IconInk = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 12.5C4.5 9.5 6 7 8 8.5C10 10 11.5 6 13.5 3.5" />
  </Svg>
);

export const IconHighlight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9.8 2.8L13.2 6.2L7 12.4H3.6V9L9.8 2.8Z" />
    <path d="M2.5 14H13.5" />
  </Svg>
);

export const IconEditText = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 4H10.5" />
    <path d="M2.5 7.5H8.5" />
    <path d="M2.5 11H6.5" />
    <path d="M12.5 6.8L14 8.3L9.8 12.5L8 13L8.5 11.2L12.5 6.8Z" />
  </Svg>
);

export const IconUndo = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 4.5L2.5 7.5L6 10.5" />
    <path d="M2.5 7.5H9.5C11.7 7.5 13.5 9 13.5 11C13.5 12 13 12.8 12 13.2" />
  </Svg>
);

export const IconRedo = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 4.5L13.5 7.5L10 10.5" />
    <path d="M13.5 7.5H6.5C4.3 7.5 2.5 9 2.5 11C2.5 12 3 12.8 4 13.2" />
  </Svg>
);

export const IconHelp = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.3 6.2C6.5 5.3 7.2 4.8 8.1 4.8C9 4.8 9.7 5.4 9.7 6.2C9.7 7 9.1 7.4 8.3 7.8C7.9 8 7.8 8.3 7.8 8.8" />
    <circle cx="8" cy="11.2" r="0.5" fill="currentColor" />
  </Svg>
);

export const IconSearch = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.4 10.4L14 14" />
  </Svg>
);

export const IconMore = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="3.5" cy="8" r="0.9" fill="currentColor" />
    <circle cx="8" cy="8" r="0.9" fill="currentColor" />
    <circle cx="12.5" cy="8" r="0.9" fill="currentColor" />
  </Svg>
);

export const IconUp = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 10L8 5.5L12.5 10" />
  </Svg>
);

export const IconDown = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 6L8 10.5L12.5 6" />
  </Svg>
);

export const IconClose = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 4L12 12M12 4L4 12" />
  </Svg>
);
