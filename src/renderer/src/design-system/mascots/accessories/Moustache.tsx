import { hair, hairLight, place, type AccessoryProps } from './materials';

const MOUSTACHE_HALF =
  'M0 -0.6C-2.6 -3.2 -7.4 -3.4 -10.2 -0.6C-11.6 0.8 -13.8 1.2 -15.6 -0.6C-15.2 3 -12 4.8 -8.6 3.6C-5.4 2.6 -2.4 1.8 0 1.6Z';

export function Moustache({ anchors, boost, simple }: AccessoryProps) {
  const y = anchors.eyes.y + (anchors.mouth.y - anchors.eyes.y) * boost;
  return (
    <g transform={place(50, y, Math.min(1.5, 1.05 * boost))}>
      <path d={MOUSTACHE_HALF} fill={hair} />
      <path d={MOUSTACHE_HALF} fill={hair} transform="scale(-1 1)" />
      {simple ? null : (
        <path
          d="M-2 -1.2C-4.4 -2.4 -7.4 -2.2 -9.4 -0.6M2 -1.2C4.4 -2.4 7.4 -2.2 9.4 -0.6"
          stroke={hairLight}
          strokeWidth={0.8}
          strokeLinecap="round"
          fill="none"
        />
      )}
    </g>
  );
}
