/**
 * Shared monochrome UI icons using Material Symbols Outlined paths
 * (`viewBox="0 -960 960 960"`, `fill="currentColor"`), matching `EventIcon`.
 *
 * Keeps navigation, contact actions, and disclosure chevrons on a single
 * consistent stroke weight without platform-dependent color emojis or
 * mismatched Unicode geometric glyphs.
 */
import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'viewBox' | 'fill'> & {
  size?: number;
};

function Glyph({ d, size = 18, className = '', ...rest }: IconProps & { d: string }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 -960 960 960"
      fill="currentColor"
      className={`shrink-0 ${className}`.trim()}
      {...rest}
    >
      <path d={d} />
    </svg>
  );
}

export function CheckNavIcon(props: IconProps) {
  return <Glyph d="M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z" {...props} />;
}

export function InsightsNavIcon(props: IconProps) {
  return (
    <Glyph
      d="M120-160v-80h720v80H120Zm40-160 180-180 120 120 220-220 56 56-276 276-120-120-124 124-56-56Z"
      {...props}
    />
  );
}

export function EventsNavIcon(props: IconProps) {
  return (
    <Glyph
      d="M200-80q-33 0-56.5-23.5T120-160v-560q0-33 23.5-56.5T200-800h40v-80h80v80h320v-80h80v80h40q33 0 56.5 23.5T840-720v560q0 33-23.5 56.5T760-80H200Zm0-80h560v-400H200v400Zm0-480h560v-80H200v80Zm0 0v-80 80Z"
      {...props}
    />
  );
}

export function StudentsNavIcon(props: IconProps) {
  return (
    <Glyph
      d="M40-160v-112q0-34 17.5-62.5T104-378q62-31 126-46.5T360-440q66 0 130 15.5T616-378q29 15 46.5 43.5T680-272v112H40Zm720 0v-120q0-44-24.5-84.5T666-434q51 6 96 20.5t84 35.5q36 20 55 44.5t19 53.5v120H760ZM360-480q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 66-47 113t-113 47Zm400-160q0 66-47 113t-113 47q-11 0-28-2.5t-28-5.5q27-32 41.5-71t14.5-81q0-42-14.5-81T544-792q14-5 28-6.5t28-1.5q66 0 113 47t47 113ZM120-240h480v-32q0-11-5.5-20T580-306q-54-27-109-40.5T360-360q-56 0-111 13.5T140-306q-9 5-14.5 14t-5.5 20v32Zm240-320q33 0 56.5-23.5T440-640q0-33-23.5-56.5T360-720q-33 0-56.5 23.5T280-640q0 33 23.5 56.5T360-560Zm0 320Zm0-400Z"
      {...props}
    />
  );
}

export function ReviewNavIcon(props: IconProps) {
  return (
    <Glyph
      d="M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-120H640q-30 38-71.5 59T480-240q-47 0-88.5-21T320-320H200v120Zm280-120q38 0 69-22t43-58h168v-360H200v360h168q12 36 43 58t69 22ZM200-200h560-560Z"
      {...props}
    />
  );
}

export function CallIcon(props: IconProps) {
  return (
    <Glyph
      size={16}
      d="M798-120q-125 0-247-54.5T329-329Q229-429 174.5-551T120-798q0-18 12-30t30-12h162q14 0 25 9.5t13 22.5l26 140q2 16-1 27t-11 19l-97 98q20 37 47.5 71.5T387-386q31 31 65 57.5t72 48.5l94-94q9-9 23.5-13.5T670-390l138 28q14 4 23 14.5t9 23.5v162q0 18-12 30t-30 12ZM241-600l66-66-17-94h-89q5 41 14 81t26 79Zm358 358q39 17 79.5 27t81.5 13v-88l-94-19-67 67ZM241-600Zm358 358Z"
      {...props}
    />
  );
}

export function ChatIcon(props: IconProps) {
  return (
    <Glyph
      size={16}
      d="M240-400h480v-80H240v80Zm0-120h480v-80H240v80Zm0-120h480v-80H240v80ZM880-80 720-240H160q-33 0-56.5-23.5T80-320v-480q0-33 23.5-56.5T160-880h640q33 0 56.5 23.5T880-800v720ZM160-320h594l46 45v-525H160v480Zm0 0v-480 480Z"
      {...props}
    />
  );
}

export function MailIcon(props: IconProps) {
  return (
    <Glyph
      size={16}
      d="M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h640q33 0 56.5 23.5T880-720v480q0 33-23.5 56.5T800-160H160Zm320-280L160-640v400h640v-400L480-440Zm0-80 320-200H160l320 200ZM160-640v-80 480-400Z"
      {...props}
    />
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return <Glyph size={16} d="M560-240 320-480l240-240 56 56-184 184 184 184-56 56Z" {...props} />;
}

export function ChevronRightIcon(props: IconProps) {
  return <Glyph size={16} d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z" {...props} />;
}
