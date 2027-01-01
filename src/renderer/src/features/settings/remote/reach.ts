import { Globe, Laptop, Network, RadioTower, Wifi, type LucideIcon } from 'lucide-react';
import type { RemoteReach } from '@/services';

/** The ways in, from the closest to the widest. */
export const REACHES: readonly RemoteReach[] = ['local', 'lan', 'tailscale', 'tunnel', 'relay'];

export const reachIcons: Record<RemoteReach, LucideIcon> = {
  local: Laptop,
  lan: Wifi,
  tailscale: Network,
  tunnel: Globe,
  relay: RadioTower,
};
